import { Inject, Injectable, Logger } from '@nestjs/common';
import { Database, type GitInstallation, SYSTEM_ACTOR, type TenantTx } from '@sfdh/db';
import { AuditService } from '../audit/audit.service.js';
import {
  GITHUB_APP_CONFIG,
  type GitHubAppConfig,
  validWebhookSignature,
} from '../auth/github-app.js';
import { AppError } from '../errors/app-error.js';
import { installationTarget } from './git-connections.service.js';
import { GIT_SYNC_QUEUE, type GitSyncQueue } from './sync-queue.js';

/** A delivery as the controller hands it over. */
export interface GitHubDelivery {
  event: string | undefined;
  deliveryId: string | undefined;
  signature: string | undefined;
  rawBody: Buffer | undefined;
  payload: unknown;
}

export type WebhookResult =
  /** Applied to an installation of a workspace. */
  | 'applied'
  /** Valid, but nothing to do (another event type, or an installation no workspace has). */
  | 'ignored'
  /** GitHub's test delivery when the webhook is set up. */
  | 'pong';

interface WebhookRepo {
  id: string;
  fullName: string;
  private: boolean;
}

function repoOf(value: unknown): WebhookRepo | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  if (typeof r.id !== 'number' || typeof r.full_name !== 'string') return null;
  return { id: String(r.id), fullName: r.full_name, private: r.private !== false };
}

/** JSON deliveries arrive parsed; form-encoded ones (`payload=<json>`) are unwrapped here. */
function payloadOf(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object') return {};
  const form = (body as Record<string, unknown>).payload;
  if (typeof form !== 'string') return body as Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(form);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function reposOf(value: unknown): WebhookRepo[] {
  return Array.isArray(value) ? value.map(repoOf).filter((r): r is WebhookRepo => r !== null) : [];
}

/**
 * GitHub App webhooks. Only signed deliveries are read. Removals take effect at once (a repository
 * taken out of the installation stops being selectable when the webhook arrives); every change
 * also queues a sync, which reconciles with what GitHub reports and fills in details the webhook
 * lacks (default branch).
 */
@Injectable()
export class GitHubWebhooksService {
  readonly #logger = new Logger('GitHubWebhooks');

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(GIT_SYNC_QUEUE) private readonly syncs: GitSyncQueue,
    @Inject(GITHUB_APP_CONFIG) private readonly github: GitHubAppConfig,
  ) {}

  async handle(delivery: GitHubDelivery): Promise<WebhookResult> {
    if (!this.github.webhookSecret) {
      throw new AppError(
        503,
        'github_webhooks_not_configured',
        'This server does not accept GitHub webhooks yet.',
        'Whoever runs this deployment should set GITHUB_WEBHOOK_SECRET to the GitHub App’s webhook secret.',
      );
    }
    if (
      !delivery.rawBody ||
      !validWebhookSignature(this.github.webhookSecret, delivery.rawBody, delivery.signature)
    ) {
      throw new AppError(
        401,
        'webhook_signature_invalid',
        'The webhook signature does not match.',
        'Check that the GitHub App’s webhook secret equals GITHUB_WEBHOOK_SECRET.',
      );
    }
    if (delivery.event === 'ping') return 'pong';
    if (delivery.event !== 'installation' && delivery.event !== 'installation_repositories') {
      return 'ignored';
    }
    const payload = payloadOf(delivery.payload);
    const installation = (payload.installation ?? {}) as Record<string, unknown>;
    if (typeof installation.id !== 'number') return 'ignored';
    const found = await this.db.findGitInstallationForWebhook('github', String(installation.id));
    // Installed on GitHub but not (yet) connected to a workspace: the callback will do that.
    if (!found) return 'ignored';

    const sender = (payload.sender ?? {}) as Record<string, unknown>;
    const context = {
      action: typeof payload.action === 'string' ? payload.action : '',
      metadata: {
        provider: 'github',
        githubEvent: delivery.event,
        githubAction: payload.action,
        githubSender: typeof sender.login === 'string' ? sender.login : null,
        deliveryId: delivery.deliveryId ?? null,
      },
    };

    const { tenantId, gitInstallationId } = found;
    const sync = await this.db.withTenant(tenantId, async (tx) => {
      const row = await tx.gitInstallation.findUnique({ where: { id: gitInstallationId } });
      // Uninstalled is final; late deliveries for it change nothing.
      if (!row || row.status === 'removed') return false;
      if (delivery.event === 'installation') return this.#installation(tx, row, context);
      return this.#repositories(tx, row, payload, context);
    });
    if (sync) {
      try {
        await this.syncs.enqueue({ tenantId, gitInstallationId, requestedBy: null });
      } catch (err) {
        // The change itself is applied; the next sync (or "Sync") reconciles.
        this.#logger.warn(
          `Webhook applied to ${gitInstallationId}, but no sync was queued: ${err}`,
        );
      }
    }
    return 'applied';
  }

  /** `installation` events: uninstalled, suspended, unsuspended, permissions accepted. */
  async #installation(
    tx: TenantTx,
    row: GitInstallation,
    context: { action: string; metadata: Record<string, unknown> },
  ): Promise<boolean> {
    const now = new Date();
    const base = {
      tenantId: row.tenantId,
      actor: SYSTEM_ACTOR,
      target: installationTarget(row),
      metadata: context.metadata,
    };
    switch (context.action) {
      case 'deleted': {
        await tx.gitInstallation.update({
          where: { id: row.id },
          data: { status: 'removed', updatedAt: now },
        });
        const disabled = await tx.repoConnection.updateMany({
          where: { installationId: row.id, status: 'active' },
          data: { status: 'disabled', disabledReason: 'installation_removed', disabledAt: now },
        });
        await this.audit.record(tx, {
          ...base,
          action: 'git_installation.removed',
          before: { status: row.status },
          after: { status: 'removed' },
          metadata: { ...context.metadata, repositoriesDisabled: disabled.count },
        });
        return false;
      }
      case 'suspend':
        if (row.status === 'suspended') return false;
        await tx.gitInstallation.update({
          where: { id: row.id },
          data: { status: 'suspended', updatedAt: now },
        });
        await this.audit.record(tx, {
          ...base,
          action: 'git_installation.suspended',
          before: { status: row.status },
          after: { status: 'suspended' },
        });
        return false;
      case 'unsuspend':
        if (row.status !== 'suspended') return true;
        await tx.gitInstallation.update({
          where: { id: row.id },
          data: { status: 'active', updatedAt: now },
        });
        await this.audit.record(tx, {
          ...base,
          action: 'git_installation.unsuspended',
          before: { status: 'suspended' },
          after: { status: 'active' },
        });
        return true;
      case 'new_permissions_accepted':
        return true;
      default:
        return false;
    }
  }

  /** `installation_repositories`: repositories added to or removed from the installation. */
  async #repositories(
    tx: TenantTx,
    row: GitInstallation,
    payload: Record<string, unknown>,
    context: { action: string; metadata: Record<string, unknown> },
  ): Promise<boolean> {
    const now = new Date();
    const added = reposOf(payload.repositories_added);
    const removed = reposOf(payload.repositories_removed);
    const selection = payload.repository_selection;

    if (removed.length > 0) {
      await tx.repoConnection.updateMany({
        where: {
          installationId: row.id,
          externalId: { in: removed.map((r) => r.id) },
          status: 'active',
        },
        data: { status: 'disabled', disabledReason: 'removed_from_installation', disabledAt: now },
      });
    }
    for (const repo of added) {
      await tx.repoConnection.upsert({
        where: { installationId_externalId: { installationId: row.id, externalId: repo.id } },
        create: {
          tenantId: row.tenantId,
          installationId: row.id,
          externalId: repo.id,
          fullName: repo.fullName,
          private: repo.private,
        },
        update: {
          fullName: repo.fullName,
          private: repo.private,
          status: 'active',
          disabledReason: null,
          disabledAt: null,
        },
      });
    }
    // Always moves updated_at: a sync running now sees the change and reads GitHub again.
    await tx.gitInstallation.update({
      where: { id: row.id },
      data: {
        ...((selection === 'all' || selection === 'selected') && {
          repositorySelection: selection,
        }),
        updatedAt: now,
      },
    });
    const target = installationTarget(row);
    const list = (repos: WebhookRepo[]) => repos.map((r) => ({ id: r.id, fullName: r.fullName }));
    if (added.length > 0) {
      await this.audit.record(tx, {
        tenantId: row.tenantId,
        action: 'repo_connection.added',
        actor: SYSTEM_ACTOR,
        target,
        metadata: { ...context.metadata, repositories: list(added) },
      });
    }
    if (removed.length > 0) {
      await this.audit.record(tx, {
        tenantId: row.tenantId,
        action: 'repo_connection.disabled',
        actor: SYSTEM_ACTOR,
        target,
        metadata: {
          ...context.metadata,
          reason: 'removed_from_installation',
          repositories: list(removed),
        },
      });
    }
    return true;
  }
}
