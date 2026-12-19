import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type AuditRequest,
  auditDiff,
  Database,
  type OrgConnection,
  Prisma,
  type TenantTx,
} from '@sfdh/db';
import { TokenVault } from '@sfdh/token-vault';
import {
  can,
  isRequiredOrgPermission,
  LOW_API_REQUESTS_SHARE,
  type OrgConnectionProblem,
  type OrgConnectionStatus,
  type OrgType,
  REQUIRED_ORG_PERMISSIONS,
} from '@sfdh/types';
import { AuditService } from '../audit/audit.service.js';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config.js';
import { safeReturnTo } from '../auth/auth.schemas.js';
import { ORG_CONNECT_FLOW_COOKIE, clearCookie, serializeCookie } from '../auth/cookies.js';
import { randomToken, sha256 } from '../auth/crypto.js';
import type { Principal } from '../auth/principal.js';
import {
  authorizeUrl,
  callbackError,
  createPkce,
  exchangeCode,
  notConfigured,
  OrgConnectError,
  resolveLoginUrl,
  SALESFORCE_OAUTH_CONFIG,
  type SalesforceGrant,
  type SalesforceOAuthConfig,
} from '../auth/salesforce-oauth.js';
import { AppError } from '../errors/app-error.js';
import {
  projectWizardPath,
  recordDraftFailure,
  requireOpenDraft,
  selectConnectedOrg,
} from '../projects/wizard-link.js';
import {
  ORG_CHECK_QUEUE,
  ORG_REVOKE_QUEUE,
  type OrgCheckQueue,
  type OrgRevokeQueue,
} from './check-queue.js';
import type { StartOrgConnectionInput } from './org-connections.schemas.js';

/** How long the user has to approve in Salesforce. */
export const ORG_OAUTH_FLOW_TTL_MS = 10 * 60_000;

/** Where the web app lists connected orgs; the default page to come back to. */
export const DEFAULT_ORG_RETURN_TO = '/settings/orgs';

export const REFRESH_TOKEN_PURPOSE = 'salesforce.refresh_token';

export interface MissingPermissionDto {
  /** The PermissionSet field, e.g. `PermissionsModifyMetadata`. */
  permission: string;
  /** As Salesforce Setup names it, e.g. "Modify Metadata Through Metadata API Functions". */
  label: string;
}

/** A connected Salesforce org as the API returns it. The refresh token is never included. */
export interface OrgConnectionDto {
  id: string;
  /** 18-character Salesforce org ID. */
  orgId: string;
  orgType: OrgType;
  orgName: string | null;
  instanceUrl: string;
  loginUrl: string;
  /** The connected (integration) user. Null until the first check has read it. */
  username: string | null;
  salesforceUserId: string;
  status: OrgConnectionStatus;
  missingPermissions: MissingPermissionDto[];
  /** Something to act on while the connection works (missing permissions, few API requests left). */
  warning: OrgConnectionProblem | null;
  /** Why the connection can't be used: the last check's problem (`error`), or the disconnect. */
  lastError: OrgConnectionProblem | null;
  lastCheckedAt: string | null;
  /** Newest API version the org supports, e.g. "62.0". Null until a check has read it. */
  maxApiVersion: string | null;
  /** The org's daily API requests at the last check (a rolling 24 hours). Null until read. */
  apiRequests: { max: number; remaining: number } | null;
  /** Set when status is `disconnected`. */
  disconnectedAt: string | null;
  connectedById: string | null;
  connectedAt: string;
  createdAt: string;
  updatedAt: string;
}

/** What a disconnect did. */
export interface OrgDisconnectResult {
  /** The org, now `disconnected`, when projects still use it; null when it was removed. */
  connection: OrgConnectionDto | null;
  removed: boolean;
  /** Projects that use the org; they can't check or deploy until it is connected again. */
  projects: { id: string; name: string }[];
  /**
   * `queued`: the worker is revoking the token at Salesforce. `retrying`: it could not be queued
   * now; the 6-hourly sweep revokes it. `none`: it was disconnected already.
   */
  revocation: 'queued' | 'retrying' | 'none';
}

export interface OrgConnectStart {
  authorizeUrl: string;
  expiresAt: string;
  /** Set-Cookie value binding the approval to this browser. */
  cookie: string;
}

const INTEGRATION_USER_TIP =
  'We recommend a dedicated integration user, so the connection does not depend on one person’s account.';

function missingPermissionsOf(row: OrgConnection): MissingPermissionDto[] {
  return row.missingPermissions.filter(isRequiredOrgPermission).map((permission) => ({
    permission,
    label: REQUIRED_ORG_PERMISSIONS[permission],
  }));
}

function problemOf(value: unknown): OrgConnectionProblem | null {
  if (!value || typeof value !== 'object') return null;
  const { code, cause, fix } = value as Record<string, unknown>;
  if (typeof code !== 'string' || typeof cause !== 'string' || typeof fix !== 'string') return null;
  return { code, cause, fix };
}

const apiRequestsOf = (row: OrgConnection) =>
  row.apiRequestsMax !== null && row.apiRequestsRemaining !== null
    ? { max: row.apiRequestsMax, remaining: row.apiRequestsRemaining }
    : null;

function warningOf(
  row: OrgConnection,
  missing: MissingPermissionDto[],
): OrgConnectionProblem | null {
  if (row.status !== 'connected') return null;
  if (missing.length > 0) {
    const who = row.username ?? 'The connected user';
    return {
      code: 'permissions_missing',
      cause: `${who} is missing ${missing.map((m) => `"${m.label}"`).join(' and ')}, so checks and deploys to this org will fail.`,
      fix: `In Salesforce Setup, give the user these permissions (a permission set is easiest), then click Check again. ${INTEGRATION_USER_TIP}`,
    };
  }
  const api = apiRequestsOf(row);
  if (api && api.max > 0 && api.remaining < api.max * LOW_API_REQUESTS_SHARE) {
    const fmt = (n: number) => n.toLocaleString('en-US');
    return {
      code: 'api_requests_low',
      cause: `The org has ${fmt(api.remaining)} of its ${fmt(api.max)} daily API requests left, so checks and deploys may fail until usage drops.`,
      fix: 'The limit is a rolling 24 hours. Setup → Company Information shows the usage; ask whoever runs other integrations on this org to reduce theirs, or buy more API calls from Salesforce.',
    };
  }
  return null;
}

/** Why a disconnected org can't be used. */
const DISCONNECTED: OrgConnectionProblem = {
  code: 'org_disconnected',
  cause:
    'An admin disconnected this org, so the app has no access to it. Projects that use it can’t check or deploy.',
  fix: 'Click Reconnect to connect it again, or change those projects to another org.',
};

export function toOrgConnectionDto(row: OrgConnection): OrgConnectionDto {
  const missing = missingPermissionsOf(row);
  const warning = warningOf(row, missing);
  return {
    id: row.id,
    orgId: row.sfOrgId,
    orgType: row.orgType,
    orgName: row.orgName,
    instanceUrl: row.instanceUrl,
    loginUrl: row.loginUrl,
    username: row.username,
    salesforceUserId: row.sfUserId,
    status: row.status,
    missingPermissions: missing,
    warning,
    lastError:
      row.status === 'disconnected'
        ? DISCONNECTED
        : row.status === 'error'
          ? problemOf(row.lastError)
          : null,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    maxApiVersion: row.maxApiVersion,
    apiRequests: apiRequestsOf(row),
    disconnectedAt: row.disconnectedAt?.toISOString() ?? null,
    connectedById: row.connectedById,
    connectedAt: row.connectedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const flowInvalid = () =>
  new OrgConnectError(
    'org_connect_flow_invalid',
    'This org connection attempt has expired or was started in another browser.',
    'Click Connect org again, in the same browser, and approve within 10 minutes.',
  );

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

const orgTarget = (row: Pick<OrgConnection, 'id' | 'sfOrgId' | 'orgName' | 'orgType'>) => ({
  type: 'org_connection',
  id: row.id,
  label: `${row.orgName ?? row.sfOrgId} (${row.orgType})`,
});

/**
 * Salesforce org connections: the OAuth web server flow with PKCE (start, callback), and listing
 * and re-checking connected orgs. The callback stores the refresh token in the token vault and
 * hands the org to the worker, which signs in and checks the org, user and permissions.
 */
@Injectable()
export class OrgConnectionsService {
  readonly #logger = new Logger('OrgConnections');

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(TokenVault) private readonly vault: TokenVault,
    @Inject(ORG_CHECK_QUEUE) private readonly checks: OrgCheckQueue,
    @Inject(ORG_REVOKE_QUEUE) private readonly revocations: OrgRevokeQueue,
    @Inject(AUTH_CONFIG) private readonly authConfig: AuthConfig,
    @Inject(SALESFORCE_OAUTH_CONFIG) private readonly oauth: SalesforceOAuthConfig,
  ) {}

  async list(principal: Principal): Promise<OrgConnectionDto[]> {
    const rows = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.orgConnection.findMany({ orderBy: [{ orgType: 'asc' }, { createdAt: 'asc' }] }),
    );
    return rows.map(toOrgConnectionDto);
  }

  async get(principal: Principal, id: string): Promise<OrgConnectionDto> {
    const row = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.orgConnection.findUnique({ where: { id } }),
    );
    if (!row) throw AppError.notFound('The org connection');
    return toOrgConnectionDto(row);
  }

  /** Starts an approval: returns the Salesforce URL to send the browser to, and its binding cookie. */
  async start(principal: Principal, input: StartOrgConnectionInput): Promise<OrgConnectStart> {
    if (!this.oauth.clientId) throw asAppError(notConfigured(), 503);
    let loginUrl: string;
    try {
      loginUrl = resolveLoginUrl(this.oauth, input.orgType, input.myDomain || undefined);
    } catch (err) {
      throw err instanceof OrgConnectError ? asAppError(err, 400) : err;
    }
    const pkce = createPkce();
    const binding = randomToken();
    const now = Date.now();
    const expiresAt = new Date(now + ORG_OAUTH_FLOW_TTL_MS);
    const draftId = input.projectDraftId;
    const returnTo = safeReturnTo(
      draftId ? projectWizardPath(draftId) : (input.returnTo ?? DEFAULT_ORG_RETURN_TO),
    );
    const flowId = await this.db.withTenant(principal.tenantId, async (tx) => {
      if (draftId) await requireOpenDraft(tx, principal.userId, draftId);
      // Housekeeping: approvals nobody finished.
      await tx.orgOAuthFlow.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
      const flow = await tx.orgOAuthFlow.create({
        data: {
          tenantId: principal.tenantId,
          userId: principal.userId,
          bindingHash: sha256(binding),
          codeVerifier: pkce.verifier,
          orgType: input.orgType,
          loginUrl,
          returnTo: returnTo === '/' ? DEFAULT_ORG_RETURN_TO : returnTo,
          projectDraftId: draftId ?? null,
          expiresAt,
        },
      });
      return flow.id;
    });
    // Lax: Salesforce sends the browser back with a top-level GET, which carries Lax cookies.
    const cookie = serializeCookie(ORG_CONNECT_FLOW_COOKIE, binding, {
      maxAgeSeconds: ORG_OAUTH_FLOW_TTL_MS / 1000,
      secure: this.authConfig.secureCookies,
      sameSite: 'Lax',
    });
    return {
      authorizeUrl: authorizeUrl(this.oauth, loginUrl, flowId, pkce.challenge),
      expiresAt: expiresAt.toISOString(),
      cookie,
    };
  }

  /**
   * Salesforce's redirect back. Always answers with a web app URL to redirect to: the page the
   * user started from, with `orgConnectionId` on success or `error`, `cause` and `fix` on failure.
   */
  async callback(
    query: Record<string, string>,
    binding: string | undefined,
    request: AuditRequest,
  ): Promise<string> {
    const taken = await this.consumeFlow(query.state, binding);
    if (!taken) return this.errorRedirect(DEFAULT_ORG_RETURN_TO, flowInvalid());
    const { tenantId, flow } = taken;
    if (taken.expired) {
      // This browser's own approval, too late: back to where it started, saying so.
      await this.noteDraftFailure(tenantId, flow, flowInvalid());
      return this.errorRedirect(flow.returnTo, flowInvalid());
    }
    const user = await this.db.withTenant(tenantId, (tx) =>
      tx.user.findUnique({ where: { id: flow.userId } }),
    );
    try {
      if (query.error) throw callbackError(query.error, query.error_description);
      if (!query.code) throw flowInvalid();
      if (!user || user.status !== 'active' || !can(user.role, 'connections.manage')) {
        throw new OrgConnectError(
          'not_allowed',
          'You can no longer manage org connections in this workspace.',
          'Ask an admin in your workspace to connect the org.',
        );
      }
      const grant = await exchangeCode(this.oauth, flow.loginUrl, query.code, flow.codeVerifier);
      const actor = { type: 'user' as const, id: user.id, email: user.email };
      const row = await this.saveConnection(tenantId, flow, grant, actor, request);
      await this.queueCheck(tenantId, row.id, actor, request.requestId);
      if (flow.projectDraftId) {
        const draftId = flow.projectDraftId;
        const selected = await this.db.withTenant(tenantId, (tx) =>
          selectConnectedOrg(tx, flow.userId, draftId, { id: row.id, orgType: flow.orgType }),
        );
        // The wizard expired meanwhile: the org is connected; show it where orgs are listed.
        if (!selected) return this.successRedirect(DEFAULT_ORG_RETURN_TO, row.id);
      }
      return this.successRedirect(flow.returnTo, row.id);
    } catch (err) {
      if (!(err instanceof OrgConnectError)) throw err;
      await this.audit.recordAlone({
        tenantId,
        action: 'org_connection.connect_failed',
        actor: { type: 'user', id: flow.userId, email: user?.email ?? null },
        metadata: { reason: err.code, orgType: flow.orgType, loginUrl: flow.loginUrl },
        request,
      });
      await this.noteDraftFailure(tenantId, flow, err);
      return this.errorRedirect(flow.returnTo, err);
    }
  }

  /** Asks the worker to check the org again (sign-in, org details, user permissions). */
  async recheck(
    principal: Principal,
    id: string,
  ): Promise<{ connection: OrgConnectionDto; check: 'queued' }> {
    const row = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.orgConnection.findUnique({ where: { id } }),
    );
    if (!row) throw AppError.notFound('The org connection');
    if (!row.refreshTokenSecretId) {
      throw new AppError(
        409,
        'org_disconnected',
        `${row.orgName ?? row.sfOrgId} is disconnected, so there is nothing to check.`,
        'Click Reconnect to connect the org again.',
      );
    }
    await this.checks.enqueue({
      tenantId: principal.tenantId,
      orgConnectionId: row.id,
      requestedBy: { id: principal.userId, email: principal.email },
      requestId: principal.request.requestId,
    });
    return { connection: toOrgConnectionDto(row), check: 'queued' };
  }

  /**
   * Disconnects an org. In one transaction: the connection lets go of its refresh token, which
   * moves to the revocation outbox, and an audit event is written. An org no project uses is
   * removed; one that projects use stays as `disconnected`, so they keep their settings and
   * connecting the org again restores them. After commit, the worker is asked to revoke the token
   * at Salesforce and delete it (the 6-hourly sweep retries if that can't be queued now).
   */
  async disconnect(principal: Principal, id: string): Promise<OrgDisconnectResult> {
    const { tenantId } = principal;
    let outcome;
    try {
      outcome = await this.db.withTenant(tenantId, async (tx) => {
        const row = await tx.orgConnection.findUnique({ where: { id } });
        if (!row) throw AppError.notFound('The org connection');
        const secretId = row.refreshTokenSecretId;
        if (!secretId) return { row, removed: false, projects: [], revocationId: null };
        const projects = await tx.project.findMany({
          where: {
            OR: [
              { prodOrgConnectionId: id },
              { validationOrgs: { some: { orgConnectionId: id } } },
            ],
          },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        });
        const target = orgTarget(row);
        const revocation = await tx.orgTokenRevocation.create({
          data: {
            tenantId,
            secretId,
            orgConnectionId: row.id,
            sfOrgId: row.sfOrgId,
            orgLabel: target.label,
            loginUrl: row.loginUrl,
            requestedById: principal.userId,
          },
          select: { id: true },
        });
        const removed = projects.length === 0;
        const kept = removed
          ? null
          : await tx.orgConnection.update({
              where: { id },
              data: {
                status: 'disconnected',
                refreshTokenSecretId: null,
                missingPermissions: [],
                lastError: Prisma.DbNull,
                disconnectedAt: new Date(),
                disconnectedById: principal.userId,
              },
            });
        if (removed) await tx.orgConnection.delete({ where: { id } });
        await this.audit.record(tx, {
          tenantId,
          action: 'org_connection.disconnected',
          actor: { type: 'user', id: principal.userId, email: principal.email },
          target,
          before: { status: row.status },
          after: { status: removed ? 'removed' : 'disconnected' },
          metadata: {
            orgId: row.sfOrgId,
            orgType: row.orgType,
            username: row.username,
            projects: projects.map((p) => p.name),
            revocationId: revocation.id,
          },
          request: principal.request,
        });
        return { row: kept ?? row, removed, projects, revocationId: revocation.id };
      });
    } catch (err) {
      // Two disconnects at once: the other one moved the token first.
      if (isUniqueViolation(err)) {
        throw AppError.conflict(
          'This org is already being disconnected.',
          'Reload the page to see its current state.',
        );
      }
      throw err;
    }

    let revocation: OrgDisconnectResult['revocation'] = 'none';
    if (outcome.revocationId) {
      revocation = 'queued';
      try {
        await this.revocations.enqueue({
          tenantId,
          revocationId: outcome.revocationId,
          requestId: principal.request.requestId,
        });
      } catch (err) {
        revocation = 'retrying';
        this.#logger.warn(`Org ${id} disconnected, but its revocation was not queued: ${err}`);
      }
    }
    return {
      connection: outcome.removed ? null : toOrgConnectionDto(outcome.row),
      removed: outcome.removed,
      projects: outcome.projects,
      revocation,
    };
  }

  cookieCleared(): string {
    return clearCookie(ORG_CONNECT_FLOW_COOKIE, {
      secure: this.authConfig.secureCookies,
      sameSite: 'Lax',
    });
  }

  /**
   * Deletes the flow (so it is used once) and checks it belongs to this browser. A flow of this
   * browser that has expired comes back marked, so the user returns to where they started.
   */
  private async consumeFlow(state: string | undefined, binding: string | undefined) {
    if (!state || !binding) return null;
    const tenantId = await this.db.findOrgOAuthFlowTenantId(state);
    if (!tenantId) return null;
    // DELETE … RETURNING: of two concurrent callbacks for one flow, only one gets the row.
    const flow = await this.db
      .withTenant(tenantId, (tx) => tx.orgOAuthFlow.delete({ where: { id: state } }))
      .catch(() => null);
    if (!flow || flow.bindingHash !== sha256(binding)) return null;
    return { tenantId, flow, expired: flow.expiresAt.getTime() <= Date.now() };
  }

  /** Started from the New project wizard: it shows the failure when the user is back. */
  private async noteDraftFailure(
    tenantId: string,
    flow: { userId: string; projectDraftId: string | null },
    err: OrgConnectError,
  ): Promise<void> {
    const draftId = flow.projectDraftId;
    if (!draftId) return;
    await this.db.withTenant(tenantId, (tx) => recordDraftFailure(tx, flow.userId, draftId, err));
  }

  /**
   * Creates the connection, or updates it when this org is already connected (one row per org
   * per workspace). The new refresh token is stored in the vault in the same transaction, and the
   * old one deleted.
   */
  private async saveConnection(
    tenantId: string,
    flow: { orgType: OrgType; loginUrl: string },
    grant: SalesforceGrant,
    actor: { type: 'user'; id: string; email: string },
    request: AuditRequest,
  ): Promise<OrgConnection> {
    const attempt = () =>
      this.db.withTenant(tenantId, (tx) => this.upsert(tx, tenantId, flow, grant, actor, request));
    try {
      return await attempt();
    } catch (err) {
      // Two approvals of a new org at once: the loser updates the row the winner created.
      if (isUniqueViolation(err)) return attempt();
      throw err;
    }
  }

  private async upsert(
    tx: TenantTx,
    tenantId: string,
    flow: { orgType: OrgType; loginUrl: string },
    grant: SalesforceGrant,
    actor: { type: 'user'; id: string; email: string },
    request: AuditRequest,
  ): Promise<OrgConnection> {
    const existing = await tx.orgConnection.findUnique({
      where: { tenantId_sfOrgId: { tenantId, sfOrgId: grant.orgId } },
    });
    const secretId = await this.vault.store(tx, tenantId, {
      purpose: REFRESH_TOKEN_PURPOSE,
      plaintext: grant.refreshToken,
    });
    const fields = {
      orgType: flow.orgType,
      loginUrl: flow.loginUrl,
      instanceUrl: grant.instanceUrl,
      sfUserId: grant.userId,
    };
    const metadata = {
      orgId: grant.orgId,
      orgType: flow.orgType,
      instanceUrl: grant.instanceUrl,
      salesforceUserId: grant.userId,
      loginUrl: flow.loginUrl,
      scopes: grant.scopes,
    };
    const now = new Date();

    if (!existing) {
      const row = await tx.orgConnection.create({
        data: {
          ...fields,
          tenantId,
          sfOrgId: grant.orgId,
          refreshTokenSecretId: secretId,
          connectedById: actor.id,
          connectedAt: now,
        },
      });
      await this.audit.record(tx, {
        tenantId,
        action: 'org_connection.connected',
        actor,
        target: orgTarget(row),
        after: fields,
        metadata,
        request,
      });
      return row;
    }

    const sameUser = existing.sfUserId === grant.userId;
    const row = await tx.orgConnection.update({
      where: { id: existing.id },
      data: {
        ...fields,
        // A different Salesforce user: the next check reads its username and permissions.
        ...(!sameUser && { username: null }),
        refreshTokenSecretId: secretId,
        status: 'checking',
        missingPermissions: [],
        lastError: Prisma.DbNull,
        disconnectedAt: null,
        disconnectedById: null,
        connectedById: actor.id,
        connectedAt: now,
      },
    });
    // A disconnected org has no token left here (its old one is in the revocation outbox).
    if (existing.refreshTokenSecretId) {
      await this.vault.delete(tx, tenantId, existing.refreshTokenSecretId);
    }
    const diff = auditDiff(
      {
        orgType: existing.orgType,
        loginUrl: existing.loginUrl,
        instanceUrl: existing.instanceUrl,
        sfUserId: existing.sfUserId,
      },
      fields,
    );
    await this.audit.record(tx, {
      tenantId,
      action: 'org_connection.reconnected',
      actor,
      target: orgTarget(row),
      ...(diff && { before: diff.before, after: diff.after }),
      metadata: {
        ...metadata,
        previousUsername: existing.username,
        previousStatus: existing.status,
      },
      request,
    });
    return row;
  }

  /** Best effort: the connection is saved either way, and "Check again" can queue it later. */
  private async queueCheck(
    tenantId: string,
    orgConnectionId: string,
    actor: { id: string; email: string },
    requestId: string | undefined,
  ): Promise<void> {
    try {
      await this.checks.enqueue({
        tenantId,
        orgConnectionId,
        requestedBy: { id: actor.id, email: actor.email },
        requestId,
      });
    } catch (err) {
      this.#logger.warn(`Org ${orgConnectionId} connected, but its check was not queued: ${err}`);
    }
  }

  private successRedirect(returnTo: string, orgConnectionId: string): string {
    return this.appUrl(returnTo, { orgConnectionId });
  }

  private errorRedirect(returnTo: string, error: OrgConnectError): string {
    return this.appUrl(returnTo, { error: error.code, cause: error.cause, fix: error.fix });
  }

  private appUrl(returnTo: string, params: Record<string, string>): string {
    const url = new URL(`${this.authConfig.appUrl}${safeReturnTo(returnTo)}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.toString();
  }
}

function asAppError(err: OrgConnectError, status: number): AppError {
  return new AppError(status, err.code, err.cause, err.fix);
}
