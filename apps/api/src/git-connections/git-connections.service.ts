import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type AuditRequest,
  auditDiff,
  Database,
  type GitInstallation,
  Prisma,
  type RepoConnection,
} from '@sfdh/db';
import {
  can,
  type GitConnectionProblem,
  type GitInstallationStatus,
  isRepoDisabledReason,
  REPO_DISABLED_REASONS,
  type RepoConnectionStatus,
  type RepoDisabledReason,
} from '@sfdh/types';
import { AuditService } from '../audit/audit.service.js';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config.js';
import { safeReturnTo } from '../auth/auth.schemas.js';
import { clearCookie, GIT_INSTALL_FLOW_COOKIE, serializeCookie } from '../auth/cookies.js';
import { randomToken, sha256 } from '../auth/crypto.js';
import {
  exchangeUserCode,
  findUserInstallation,
  GITHUB_APP_CONFIG,
  GitConnectError,
  type GitHubAppConfig,
  installConfigured,
  installUrl,
  notConfigured,
  revokeUserToken,
  type VerifiedInstallation,
} from '../auth/github-app.js';
import type { Principal } from '../auth/principal.js';
import { AppError } from '../errors/app-error.js';
import {
  awaitInstallation,
  projectWizardPath,
  recordDraftFailure,
  requireOpenDraft,
} from '../projects/wizard-link.js';
import type { ListRepoConnectionsInput, StartGitInstallInput } from './git-connections.schemas.js';
import { GIT_SYNC_QUEUE, type GitSyncQueue } from './sync-queue.js';

/** How long the user has to finish installing on GitHub. */
export const GIT_INSTALL_FLOW_TTL_MS = 10 * 60_000;

/** Where the web app lists repositories; the default page to come back to. */
export const DEFAULT_GIT_RETURN_TO = '/settings/repositories';

/** Fetch used for the installer check; replaced in tests. */
export const GITHUB_FETCH = Symbol('GITHUB_FETCH');

/** A GitHub App installation as the API returns it. */
export interface GitInstallationDto {
  id: string;
  provider: 'github';
  /** GitHub's installation ID. */
  installationId: string;
  accountLogin: string;
  accountType: 'Organization' | 'User';
  repositorySelection: 'all' | 'selected';
  status: GitInstallationStatus;
  /** Required app permissions the installation has not granted, e.g. `contents:read`. */
  missingPermissions: string[];
  /** Something to act on while the installation works (missing permissions, all repositories). */
  warning: GitConnectionProblem | null;
  /** Why the last sync failed. */
  lastError: GitConnectionProblem | null;
  lastSyncedAt: string | null;
  /** Repositories a project can use now. */
  activeRepositoryCount: number;
  /** The installation's settings page on GitHub, where repositories are chosen. */
  manageUrl: string;
  installedById: string | null;
  installedAt: string;
  createdAt: string;
  updatedAt: string;
}

/** A repository the app can read (or could, before it was removed). */
export interface RepoConnectionDto {
  id: string;
  gitInstallationId: string;
  provider: 'github';
  /** GitHub's repository ID. */
  repositoryId: string;
  /** owner/name. */
  fullName: string;
  /** Null until the first sync after the repository was added. */
  defaultBranch: string | null;
  private: boolean;
  status: RepoConnectionStatus;
  /** True when a project can use it: the repository is active and its installation is active. */
  selectable: boolean;
  disabledReason: RepoDisabledReason | null;
  /** The reason in words. */
  disabledReasonText: string | null;
  disabledAt: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitInstallStart {
  installUrl: string;
  expiresAt: string;
  /** Set-Cookie value binding the installation to this browser. */
  cookie: string;
}

export function problemOf(value: unknown): GitConnectionProblem | null {
  if (!value || typeof value !== 'object') return null;
  const { code, cause, fix } = value as Record<string, unknown>;
  if (typeof code !== 'string' || typeof cause !== 'string' || typeof fix !== 'string') return null;
  return { code, cause, fix };
}

const flowInvalid = () =>
  new GitConnectError(
    'git_install_flow_invalid',
    'This GitHub App installation attempt has expired or was started in another browser.',
    'Click Install GitHub App again, in the same browser, and finish on GitHub within 10 minutes.',
  );

export function installationTarget(row: Pick<GitInstallation, 'id' | 'accountLogin'>) {
  return { type: 'git_installation', id: row.id, label: `GitHub: ${row.accountLogin}` };
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/**
 * GitHub App installations and the repositories they can read: the install flow (start,
 * callback), listing, and asking the worker to sync. The callback verifies with GitHub that the
 * installing user can see the installation before it is tied to the workspace.
 */
@Injectable()
export class GitConnectionsService {
  readonly #logger = new Logger('GitConnections');

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(GIT_SYNC_QUEUE) private readonly syncs: GitSyncQueue,
    @Inject(AUTH_CONFIG) private readonly authConfig: AuthConfig,
    @Inject(GITHUB_APP_CONFIG) private readonly github: GitHubAppConfig,
    @Inject(GITHUB_FETCH) private readonly fetchFn: typeof fetch,
  ) {}

  toInstallationDto(row: GitInstallation, activeRepositoryCount: number): GitInstallationDto {
    const warnings: string[] = [];
    if (row.status === 'active' && row.missingPermissions.length > 0) {
      warnings.push(
        `The installation has not granted ${row.missingPermissions.join(', ')}, so checks and commit statuses will fail.`,
      );
    }
    if (row.status === 'active' && row.repositorySelection === 'all') {
      warnings.push(`The app can read every repository of ${row.accountLogin}.`);
    }
    const manageUrl =
      row.accountType === 'Organization'
        ? `${this.github.webUrl}/organizations/${row.accountLogin}/settings/installations/${row.externalId}`
        : `${this.github.webUrl}/settings/installations/${row.externalId}`;
    return {
      id: row.id,
      provider: row.provider,
      installationId: row.externalId,
      accountLogin: row.accountLogin,
      accountType: row.accountType === 'User' ? 'User' : 'Organization',
      repositorySelection: row.repositorySelection === 'all' ? 'all' : 'selected',
      status: row.status,
      missingPermissions: row.missingPermissions,
      warning:
        warnings.length > 0
          ? {
              code: row.missingPermissions.length > 0 ? 'permissions_missing' : 'all_repositories',
              cause: warnings.join(' '),
              fix:
                row.missingPermissions.length > 0
                  ? 'On GitHub, open the installation’s settings and accept the requested permissions, then click Sync.'
                  : 'On GitHub, open the installation’s settings and choose "Only select repositories", so the app cannot read the rest of your code.',
            }
          : null,
      lastError: problemOf(row.lastError),
      lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
      activeRepositoryCount,
      manageUrl,
      installedById: row.installedById,
      installedAt: row.installedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  toRepoDto(row: RepoConnection, installationStatus: GitInstallationStatus): RepoConnectionDto {
    const reason = isRepoDisabledReason(row.disabledReason) ? row.disabledReason : null;
    return {
      id: row.id,
      gitInstallationId: row.installationId,
      provider: row.provider,
      repositoryId: row.externalId,
      fullName: row.fullName,
      defaultBranch: row.defaultBranch,
      private: row.private,
      status: row.status,
      selectable: row.status === 'active' && installationStatus === 'active',
      disabledReason: reason,
      disabledReasonText: reason ? REPO_DISABLED_REASONS[reason] : null,
      disabledAt: row.disabledAt?.toISOString() ?? null,
      url: `${this.github.webUrl}/${row.fullName}`,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listInstallations(principal: Principal): Promise<GitInstallationDto[]> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const rows = await tx.gitInstallation.findMany({ orderBy: { createdAt: 'asc' } });
      const counts = await tx.repoConnection.groupBy({
        by: ['installationId'],
        where: { status: 'active' },
        _count: { _all: true },
      });
      const count = new Map(counts.map((c) => [c.installationId, c._count._all]));
      return rows.map((row) => this.toInstallationDto(row, count.get(row.id) ?? 0));
    });
  }

  async getInstallation(principal: Principal, id: string): Promise<GitInstallationDto> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const row = await tx.gitInstallation.findUnique({ where: { id } });
      if (!row) throw AppError.notFound('The GitHub App installation');
      const active = await tx.repoConnection.count({
        where: { installationId: id, status: 'active' },
      });
      return this.toInstallationDto(row, active);
    });
  }

  async listRepositories(
    principal: Principal,
    filter: ListRepoConnectionsInput,
  ): Promise<RepoConnectionDto[]> {
    const rows = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.repoConnection.findMany({
        where: {
          ...(filter.gitInstallationId && { installationId: filter.gitInstallationId }),
          ...(filter.status && { status: filter.status }),
          ...(filter.selectable === true && {
            status: 'active',
            installation: { status: 'active' },
          }),
          ...(filter.selectable === false && {
            OR: [{ status: 'disabled' }, { installation: { status: { not: 'active' } } }],
          }),
        },
        include: { installation: { select: { status: true } } },
        orderBy: { fullName: 'asc' },
      }),
    );
    return rows.map((row) => this.toRepoDto(row, row.installation.status));
  }

  /** Starts an installation: returns the GitHub URL to send the browser to, and its binding cookie. */
  async start(principal: Principal, input: StartGitInstallInput): Promise<GitInstallStart> {
    if (!installConfigured(this.github)) throw asAppError(notConfigured(), 503);
    const binding = randomToken();
    const now = Date.now();
    const expiresAt = new Date(now + GIT_INSTALL_FLOW_TTL_MS);
    const draftId = input.projectDraftId;
    const returnTo = safeReturnTo(
      draftId ? projectWizardPath(draftId) : (input.returnTo ?? DEFAULT_GIT_RETURN_TO),
    );
    const flowId = await this.db.withTenant(principal.tenantId, async (tx) => {
      if (draftId) await requireOpenDraft(tx, principal.userId, draftId);
      // Housekeeping: installations nobody finished.
      await tx.gitInstallFlow.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
      const flow = await tx.gitInstallFlow.create({
        data: {
          tenantId: principal.tenantId,
          userId: principal.userId,
          bindingHash: sha256(binding),
          returnTo: returnTo === '/' ? DEFAULT_GIT_RETURN_TO : returnTo,
          projectDraftId: draftId ?? null,
          expiresAt,
        },
      });
      return flow.id;
    });
    // Lax: GitHub sends the browser back with a top-level GET, which carries Lax cookies.
    const cookie = serializeCookie(GIT_INSTALL_FLOW_COOKIE, binding, {
      maxAgeSeconds: GIT_INSTALL_FLOW_TTL_MS / 1000,
      secure: this.authConfig.secureCookies,
      sameSite: 'Lax',
    });
    return {
      installUrl: installUrl(this.github, flowId),
      expiresAt: expiresAt.toISOString(),
      cookie,
    };
  }

  /**
   * GitHub's redirect back after installing. Always answers with a web app URL to redirect to:
   * the page the user started from, with `gitInstallationId` on success or `error`, `cause` and
   * `fix` on failure.
   */
  async callback(
    query: Record<string, string>,
    binding: string | undefined,
    request: AuditRequest,
  ): Promise<string> {
    const taken = await this.consumeFlow(query.state, binding);
    if (!taken) {
      // Repositories changed from GitHub's own settings page come back without our state; the
      // webhook already applied the change.
      if (query.setup_action === 'update' && !query.state) {
        return this.appUrl(DEFAULT_GIT_RETURN_TO, { updated: 'github' });
      }
      return this.errorRedirect(DEFAULT_GIT_RETURN_TO, flowInvalid());
    }
    const { tenantId, flow } = taken;
    if (taken.expired) {
      // This browser's own installation, too late: back to where it started, saying so.
      await this.noteDraftFailure(tenantId, flow, flowInvalid());
      return this.errorRedirect(flow.returnTo, flowInvalid());
    }
    const user = await this.db.withTenant(tenantId, (tx) =>
      tx.user.findUnique({ where: { id: flow.userId } }),
    );
    const installationId = query.installation_id ?? '';
    try {
      if (query.error) {
        throw new GitConnectError(
          'access_denied',
          'The GitHub App was not authorized on GitHub.',
          'Click Install GitHub App again and choose Authorize on the GitHub page.',
        );
      }
      if (!/^[0-9]{1,15}$/.test(installationId)) {
        throw new GitConnectError(
          'installation_missing',
          'GitHub did not say which installation was made.',
          'Click Install GitHub App again and finish installing on GitHub.',
        );
      }
      if (!query.code) {
        throw new GitConnectError(
          'github_authorization_missing',
          'GitHub did not ask you to authorize the app, so the installation could not be verified.',
          'Whoever runs this deployment should turn on "Request user authorization (OAuth) during installation" in the GitHub App’s settings (see the runbook), then install again.',
        );
      }
      if (!user || user.status !== 'active' || !can(user.role, 'connections.manage')) {
        throw new GitConnectError(
          'not_allowed',
          'You can no longer manage connections in this workspace.',
          'Ask an admin in your workspace to install the GitHub App.',
        );
      }
      const verified = await this.verifyInstaller(query.code, installationId);
      const actor = { type: 'user' as const, id: user.id, email: user.email };
      const row = await this.saveInstallation(tenantId, verified, actor, request);
      await this.queueSync(tenantId, row.id, actor, request.requestId);
      if (flow.projectDraftId) {
        const draftId = flow.projectDraftId;
        const waiting = await this.db.withTenant(tenantId, (tx) =>
          awaitInstallation(tx, flow.userId, draftId, row.id),
        );
        // The wizard expired meanwhile: the app is installed; show it where repositories are listed.
        if (!waiting) return this.appUrl(DEFAULT_GIT_RETURN_TO, { gitInstallationId: row.id });
      }
      return this.appUrl(flow.returnTo, { gitInstallationId: row.id });
    } catch (err) {
      if (!(err instanceof GitConnectError)) throw err;
      await this.audit.recordAlone({
        tenantId,
        action: 'git_installation.connect_failed',
        actor: { type: 'user', id: flow.userId, email: user?.email ?? null },
        metadata: { reason: err.code, provider: 'github', installationId: installationId || null },
        request,
      });
      await this.noteDraftFailure(tenantId, flow, err);
      return this.errorRedirect(flow.returnTo, err);
    }
  }

  /** Asks the worker to list the installation's repositories again. */
  async sync(
    principal: Principal,
    id: string,
  ): Promise<{ installation: GitInstallationDto; sync: 'queued' }> {
    const installation = await this.getInstallation(principal, id);
    if (installation.status === 'removed') {
      throw AppError.conflict(
        'The GitHub App was uninstalled from this account, so there is nothing to sync.',
        'Install the GitHub App again.',
      );
    }
    await this.syncs.enqueue({
      tenantId: principal.tenantId,
      gitInstallationId: id,
      requestedBy: { id: principal.userId, email: principal.email },
      requestId: principal.request.requestId,
    });
    return { installation, sync: 'queued' };
  }

  cookieCleared(): string {
    return clearCookie(GIT_INSTALL_FLOW_COOKIE, {
      secure: this.authConfig.secureCookies,
      sameSite: 'Lax',
    });
  }

  /**
   * The installation ID in the callback URL is only a claim: anyone can type one. The OAuth code
   * proves who came back from GitHub, and GitHub then says whether that user can see the
   * installation. The user token is revoked straight after and never stored.
   */
  private async verifyInstaller(code: string, installationId: string) {
    const token = await exchangeUserCode(this.github, code, this.fetchFn);
    try {
      const found = await findUserInstallation(this.github, token, installationId, this.fetchFn);
      if (!found) {
        throw new GitConnectError(
          'installation_not_accessible',
          'Your GitHub account cannot see this installation of the app.',
          'Install the app from a GitHub account that owns or administers the organization, then try again.',
        );
      }
      return found;
    } finally {
      await revokeUserToken(this.github, token, this.fetchFn);
    }
  }

  /**
   * Deletes the flow (so it is used once) and checks it belongs to this browser. A flow of this
   * browser that has expired comes back marked, so the user returns to where they started.
   */
  private async consumeFlow(state: string | undefined, binding: string | undefined) {
    if (!state || !binding) return null;
    const tenantId = await this.db.findGitInstallFlowTenantId(state);
    if (!tenantId) return null;
    // DELETE … RETURNING: of two concurrent callbacks for one flow, only one gets the row.
    const flow = await this.db
      .withTenant(tenantId, (tx) => tx.gitInstallFlow.delete({ where: { id: state } }))
      .catch(() => null);
    if (!flow || flow.bindingHash !== sha256(binding)) return null;
    return { tenantId, flow, expired: flow.expiresAt.getTime() <= Date.now() };
  }

  /** Started from the New project wizard: it shows the failure when the user is back. */
  private async noteDraftFailure(
    tenantId: string,
    flow: { userId: string; projectDraftId: string | null },
    err: GitConnectError,
  ): Promise<void> {
    const draftId = flow.projectDraftId;
    if (!draftId) return;
    await this.db.withTenant(tenantId, (tx) => recordDraftFailure(tx, flow.userId, draftId, err));
  }

  /**
   * Creates the installation, or updates it when this workspace already has it. An installation
   * another workspace has is refused: the unique index spans workspaces.
   */
  private async saveInstallation(
    tenantId: string,
    verified: VerifiedInstallation,
    actor: { type: 'user'; id: string; email: string },
    request: AuditRequest,
  ): Promise<GitInstallation> {
    const fields = {
      accountLogin: verified.accountLogin,
      accountType: verified.accountType,
      repositorySelection: verified.repositorySelection,
    };
    const metadata = { provider: 'github', installationId: verified.id, ...fields };
    const now = new Date();
    try {
      return await this.db.withTenant(tenantId, async (tx) => {
        const existing = await tx.gitInstallation.findUnique({
          where: { provider_externalId: { provider: 'github', externalId: verified.id } },
        });
        if (!existing) {
          const row = await tx.gitInstallation.create({
            data: {
              ...fields,
              tenantId,
              provider: 'github',
              externalId: verified.id,
              installedById: actor.id,
              installedAt: now,
            },
          });
          await this.audit.record(tx, {
            tenantId,
            action: 'git_installation.connected',
            actor,
            target: installationTarget(row),
            after: fields,
            metadata,
            request,
          });
          return row;
        }
        const row = await tx.gitInstallation.update({
          where: { id: existing.id },
          data: { ...fields, status: 'active', installedById: actor.id, installedAt: now },
        });
        const diff = auditDiff(
          {
            accountLogin: existing.accountLogin,
            accountType: existing.accountType,
            repositorySelection: existing.repositorySelection,
            status: existing.status,
          },
          { ...fields, status: 'active' },
        );
        await this.audit.record(tx, {
          tenantId,
          action: 'git_installation.reconnected',
          actor,
          target: installationTarget(row),
          ...(diff && { before: diff.before, after: diff.after }),
          metadata,
          request,
        });
        return row;
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Invisible to this workspace (RLS), so it belongs to another one.
      throw new GitConnectError(
        'installation_in_use',
        `The GitHub App installation on ${verified.accountLogin} is already connected to another workspace.`,
        'Use that workspace, or ask its admin to uninstall the app on GitHub first.',
      );
    }
  }

  /** Best effort: the installation is saved either way, and "Sync" can queue it later. */
  private async queueSync(
    tenantId: string,
    gitInstallationId: string,
    actor: { id: string; email: string },
    requestId: string | undefined,
  ): Promise<void> {
    try {
      await this.syncs.enqueue({
        tenantId,
        gitInstallationId,
        requestedBy: { id: actor.id, email: actor.email },
        requestId,
      });
    } catch (err) {
      this.#logger.warn(
        `Installation ${gitInstallationId} saved, but its sync was not queued: ${err}`,
      );
    }
  }

  private errorRedirect(returnTo: string, error: GitConnectError): string {
    return this.appUrl(returnTo, { error: error.code, cause: error.cause, fix: error.fix });
  }

  private appUrl(returnTo: string, params: Record<string, string>): string {
    const url = new URL(`${this.authConfig.appUrl}${safeReturnTo(returnTo)}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.toString();
  }
}

export function asAppError(err: GitConnectError, status: number): AppError {
  return new AppError(status, err.code, err.cause, err.fix);
}
