import { Inject, Injectable, Logger } from '@nestjs/common';
import { type CacheProvider, SAML, ValidateInResponseTo } from '@node-saml/node-saml';
import { type AuthFlow, Database, type SsoConnection } from '@sfdh/db';
import * as oidc from 'openid-client';
import { AuditService } from '../audit/audit.service.js';
import { AUTH_CONFIG, type AuthConfig } from './auth.config.js';
import { clearCookie, SSO_FLOW_COOKIE, serializeCookie } from './cookies.js';
import { randomToken, SecretBox, sha256 } from './crypto.js';
import { type NewSession, type SessionContext, SessionService } from './session.service.js';

const FLOW_TTL_MS = 10 * 60_000;
const OIDC_CONFIG_TTL_MS = 10 * 60_000;

/** A sign-in problem shown on the web app's login page (as `?error=&cause=&fix=`). */
export class SsoError extends Error {
  /** Who tried to sign in, when the IdP told us; kept on the failed sign-in's audit event. */
  subject: { id: string | null; email: string } | undefined;

  constructor(
    readonly code: string,
    override readonly cause: string,
    readonly fix: string,
  ) {
    super(cause);
    this.name = 'SsoError';
  }
}

/** SSO failures worth an audit event: the IdP answered, so the workspace is known. */
const AUDITED_FAILURES = new Set([
  'sso_response_invalid',
  'sso_email_missing',
  'sso_user_not_found',
  'account_disabled',
]);

const notConfigured = () =>
  new SsoError(
    'sso_not_configured',
    'Single sign-on is not set up for this email domain or workspace.',
    'Sign in with your email and password, or ask an admin in your workspace to set up SSO.',
  );

const flowInvalid = () =>
  new SsoError(
    'sso_flow_invalid',
    'This sign-in attempt has expired or was started in another browser.',
    'Start signing in again from the login page, in the same browser.',
  );

export function oidcSecretContext(connectionId: string): string {
  return `sso_connection:${connectionId}:oidc_client_secret`;
}

export interface SsoDiscovery {
  sso: boolean;
  /** Password sign-in is turned off for non-admins in this workspace. */
  enforced: boolean;
  /** Send the browser here (a full page navigation) to start SSO. */
  startUrl: string | null;
}

export interface SsoStart {
  redirectUrl: string;
  flowCookie: string;
}

export interface SsoComplete {
  session: NewSession;
  redirectUrl: string;
}

/** The URLs an IdP admin needs, derived from the API's public URL. */
export function ssoUrls(apiPublicUrl: string, connectionId: string) {
  const base = `${apiPublicUrl}/v1/auth/sso`;
  return {
    oidcRedirectUri: `${base}/oidc/callback`,
    samlAcsUrl: `${base}/saml/${connectionId}/acs`,
    samlEntityId: `${base}/saml/${connectionId}/metadata`,
    samlMetadataUrl: `${base}/saml/${connectionId}/metadata`,
  };
}

@Injectable()
export class SsoService {
  readonly #box: SecretBox;
  readonly #logger = new Logger('SSO');
  readonly #oidcConfigs = new Map<string, { at: number; config: Promise<oidc.Configuration> }>();

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {
    this.#box = new SecretBox(config.encryptionKey);
  }

  async discover(email: string): Promise<SsoDiscovery> {
    const found = await this.findConnectionByEmail(email);
    if (!found) return { sso: false, enforced: false, startUrl: null };
    const params = new URLSearchParams({ email });
    return {
      sso: true,
      enforced: found.connection.enforced,
      startUrl: `${this.config.apiPublicUrl}/v1/auth/sso/start?${params.toString()}`,
    };
  }

  /** Creates a sign-in flow bound to this browser and returns the IdP URL to redirect to. */
  async start(input: { email?: string; workspace?: string; returnTo: string }): Promise<SsoStart> {
    const found = input.email
      ? await this.findConnectionByEmail(input.email)
      : await this.findConnectionByWorkspace(input.workspace ?? '');
    if (!found) throw notConfigured();
    const { tenantId, connection } = found;

    const binding = randomToken();
    const flowId = crypto.randomUUID();
    const urls = ssoUrls(this.config.apiPublicUrl, connection.id);
    let redirectUrl: string;
    let flowData: Partial<AuthFlow>;

    if (connection.protocol === 'oidc') {
      const config = await this.oidcConfig(connection);
      const nonce = oidc.randomNonce();
      const codeVerifier = oidc.randomPKCECodeVerifier();
      redirectUrl = oidc
        .buildAuthorizationUrl(config, {
          redirect_uri: urls.oidcRedirectUri,
          scope: 'openid email profile',
          response_type: 'code',
          state: flowId,
          nonce,
          code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
          code_challenge_method: 'S256',
          ...(input.email && { login_hint: input.email }),
        })
        .toString();
      flowData = { oidcNonce: nonce, oidcCodeVerifier: codeVerifier };
    } else {
      const requestId = `_${randomToken(20)}`;
      redirectUrl = await this.saml(connection, requestId).getAuthorizeUrlAsync(flowId, {});
      flowData = { samlRequestId: requestId };
    }

    await this.db.withTenant(tenantId, (tx) =>
      tx.authFlow.create({
        data: {
          ...flowData,
          id: flowId,
          tenantId,
          connectionId: connection.id,
          bindingHash: sha256(binding),
          returnTo: input.returnTo,
          expiresAt: new Date(Date.now() + FLOW_TTL_MS),
        },
      }),
    );
    // SameSite=None so the cookie also comes back on the IdP's cross-site POST to the SAML ACS.
    const flowCookie = serializeCookie(SSO_FLOW_COOKIE, binding, {
      maxAgeSeconds: FLOW_TTL_MS / 1000,
      secure: this.config.secureCookies,
      sameSite: this.config.secureCookies ? 'None' : 'Lax',
    });
    return { redirectUrl, flowCookie };
  }

  async oidcCallback(
    query: Record<string, string>,
    binding: string | undefined,
    context: SessionContext,
  ): Promise<SsoComplete> {
    if (query.error) {
      throw new SsoError(
        'sso_idp_error',
        `Your identity provider refused the sign-in (${query.error_description ?? query.error}).`,
        'Check that your company account is assigned to this app in your identity provider, then try again.',
      );
    }
    const { tenantId, flow, connection } = await this.consumeFlow(query.state, binding, 'oidc');
    return this.auditingFailures(tenantId, connection, 'oidc', context, () =>
      this.finishOidc(tenantId, flow, connection, query, context),
    );
  }

  private async finishOidc(
    tenantId: string,
    flow: AuthFlow,
    connection: SsoConnection,
    query: Record<string, string>,
    context: SessionContext,
  ): Promise<SsoComplete> {
    const config = await this.oidcConfig(connection);
    const redirectUri = ssoUrls(this.config.apiPublicUrl, connection.id).oidcRedirectUri;
    const currentUrl = new URL(redirectUri);
    for (const [key, value] of Object.entries(query)) currentUrl.searchParams.set(key, value);

    let claims: oidc.IDToken | undefined;
    try {
      const tokens = await oidc.authorizationCodeGrant(
        config,
        currentUrl,
        {
          expectedState: flow.id,
          expectedNonce: flow.oidcNonce ?? '',
          pkceCodeVerifier: flow.oidcCodeVerifier ?? '',
          idTokenExpected: true,
        },
        { redirect_uri: redirectUri },
      );
      claims = tokens.claims();
    } catch (err) {
      this.#logger.warn(`OIDC sign-in failed for connection ${connection.id}: ${String(err)}`);
      throw new SsoError(
        'sso_response_invalid',
        'The response from your identity provider could not be verified.',
        'Try again. If it keeps happening, ask an admin to check the SSO issuer, client ID and client secret.',
      );
    }
    const email = typeof claims?.email === 'string' ? claims.email : null;
    if (!email || claims?.email_verified === false) {
      throw new SsoError(
        'sso_email_missing',
        'Your identity provider did not send a verified email address.',
        'Ask an admin to include the "email" claim for this app in your identity provider.',
      );
    }
    return this.completeSignIn(tenantId, connection, email, flow.returnTo, 'oidc', context);
  }

  async samlAcs(
    connectionId: string,
    body: Record<string, string>,
    binding: string | undefined,
    context: SessionContext,
  ): Promise<SsoComplete> {
    if (!body.SAMLResponse) {
      throw new SsoError(
        'sso_response_invalid',
        'Your identity provider did not send a SAML response.',
        'Start signing in again from the login page.',
      );
    }
    // IdP-initiated sign-in (no RelayState) is refused: it cannot be tied to a browser or request.
    const { tenantId, flow, connection } = await this.consumeFlow(body.RelayState, binding, 'saml');
    if (connection.id !== connectionId) throw flowInvalid();
    return this.auditingFailures(tenantId, connection, 'saml', context, () =>
      this.finishSaml(tenantId, flow, connection, body.SAMLResponse ?? '', context),
    );
  }

  private async finishSaml(
    tenantId: string,
    flow: AuthFlow,
    connection: SsoConnection,
    samlResponse: string,
    context: SessionContext,
  ): Promise<SsoComplete> {
    let profile: Record<string, unknown> | null;
    try {
      ({ profile } = await this.saml(
        connection,
        flow.samlRequestId ?? '',
        flow.createdAt,
      ).validatePostResponseAsync({ SAMLResponse: samlResponse }));
    } catch (err) {
      this.#logger.warn(`SAML sign-in failed for connection ${connection.id}: ${String(err)}`);
      throw new SsoError(
        'sso_response_invalid',
        'The response from your identity provider could not be verified.',
        'Try again. If it keeps happening, ask an admin to check the SSO certificate and entity IDs.',
      );
    }
    const email = samlEmail(profile);
    if (!email) {
      throw new SsoError(
        'sso_email_missing',
        'Your identity provider did not send an email address.',
        'Ask an admin to send the user’s email as the NameID or as an "email" attribute.',
      );
    }
    return this.completeSignIn(tenantId, connection, email, flow.returnTo, 'saml', context);
  }

  async samlMetadata(connectionId: string): Promise<string | null> {
    const tenantId = await this.db.findSsoConnectionTenantId(connectionId);
    if (!tenantId) return null;
    const connection = await this.db.withTenant(tenantId, (tx) =>
      tx.ssoConnection.findUnique({ where: { id: connectionId } }),
    );
    if (connection?.protocol !== 'saml') return null;
    // The metadata document needs its own valid XML ID.
    return this.saml(connection, `_${randomToken(20)}`).generateServiceProviderMetadata(null);
  }

  flowCookieCleared(): string {
    return clearCookie(SSO_FLOW_COOKIE, {
      secure: this.config.secureCookies,
      sameSite: this.config.secureCookies ? 'None' : 'Lax',
    });
  }

  errorRedirect(error: SsoError): string {
    const params = new URLSearchParams({ error: error.code, cause: error.cause, fix: error.fix });
    return `${this.config.appUrl}/login?${params.toString()}`;
  }

  /** Records a failed SSO sign-in in the workspace whose IdP answered, then rethrows. */
  private async auditingFailures(
    tenantId: string,
    connection: SsoConnection,
    method: 'oidc' | 'saml',
    context: SessionContext,
    finish: () => Promise<SsoComplete>,
  ): Promise<SsoComplete> {
    try {
      return await finish();
    } catch (err) {
      if (err instanceof SsoError && AUDITED_FAILURES.has(err.code)) {
        await this.audit.recordAlone({
          tenantId,
          action: 'auth.login.failed',
          actor: { type: 'user', id: err.subject?.id ?? null, email: err.subject?.email ?? null },
          metadata: { method, reason: err.code, connectionId: connection.id },
          request: context,
        });
      }
      throw err;
    }
  }

  /** Forgets cached OIDC discovery for a connection after an admin edits it. */
  forget(connectionId: string): void {
    this.#oidcConfigs.delete(connectionId);
  }

  private async findConnectionByEmail(email: string) {
    const domain = email.split('@')[1]?.toLowerCase();
    if (!domain) return null;
    const found = await this.db.findSsoDomain(domain);
    if (!found) return null;
    const connection = await this.db.withTenant(found.tenantId, (tx) =>
      tx.ssoConnection.findFirst({ where: { id: found.connectionId, enabled: true } }),
    );
    return connection ? { tenantId: found.tenantId, connection } : null;
  }

  private async findConnectionByWorkspace(slug: string) {
    const tenantId = slug ? await this.db.findTenantIdBySlug(slug) : null;
    if (!tenantId) return null;
    const connection = await this.db.withTenant(tenantId, (tx) =>
      tx.ssoConnection.findFirst({ where: { enabled: true }, orderBy: { createdAt: 'asc' } }),
    );
    return connection ? { tenantId, connection } : null;
  }

  /** Deletes the flow (so it can be used once) and checks it belongs to this browser. */
  private async consumeFlow(
    flowId: string | undefined,
    binding: string | undefined,
    protocol: 'oidc' | 'saml',
  ): Promise<{ tenantId: string; flow: AuthFlow; connection: SsoConnection }> {
    if (!flowId || !binding) throw flowInvalid();
    const tenantId = await this.db.findAuthFlowTenantId(flowId);
    if (!tenantId) throw flowInvalid();
    // DELETE … RETURNING: of two concurrent callbacks for one flow, only one gets the row.
    const taken = await this.db
      .withTenant(tenantId, async (tx) => {
        const flow = await tx.authFlow.delete({ where: { id: flowId } });
        const connection = await tx.ssoConnection.findUnique({ where: { id: flow.connectionId } });
        return { flow, connection };
      })
      .catch(() => null);
    if (!taken?.connection || !taken.connection.enabled) throw flowInvalid();
    const { flow, connection } = taken;
    if (
      flow.expiresAt.getTime() <= Date.now() ||
      flow.bindingHash !== sha256(binding) ||
      connection.protocol !== protocol
    ) {
      throw flowInvalid();
    }
    return { tenantId, flow, connection };
  }

  private async completeSignIn(
    tenantId: string,
    connection: SsoConnection,
    email: string,
    returnTo: string,
    method: 'oidc' | 'saml',
    context: SessionContext,
  ): Promise<SsoComplete> {
    const session = await this.db.withTenant(tenantId, async (tx) => {
      const user = await tx.user.findUnique({
        where: { tenantId_email: { tenantId, email: email.trim().toLowerCase() } },
      });
      if (!user) {
        const error = new SsoError(
          'sso_user_not_found',
          `${email} is not a member of this workspace.`,
          'Ask an admin in your workspace to invite you, then sign in again.',
        );
        error.subject = { id: null, email: email.trim().toLowerCase() };
        throw error;
      }
      if (user.status === 'disabled') {
        const error = new SsoError(
          'account_disabled',
          'Your account has been deactivated.',
          'Ask an admin in your workspace to reactivate your account.',
        );
        error.subject = { id: user.id, email: user.email };
        throw error;
      }
      // Signing in through the workspace's own IdP is proof enough to accept an invitation.
      await tx.user.update({
        where: { id: user.id },
        data: {
          status: 'active',
          inviteTokenHash: null,
          inviteExpiresAt: null,
          lastLoginAt: new Date(),
        },
      });
      const session = await this.sessions.create(
        tx,
        { tenantId, userId: user.id, method, mfaPending: false },
        context,
      );
      const actor = { type: 'user' as const, id: user.id, email: user.email };
      if (user.status === 'invited') {
        await this.audit.record(tx, {
          tenantId,
          action: 'user.invitation.accepted',
          actor,
          target: { type: 'user', id: user.id, label: user.email },
          before: { status: 'invited' },
          after: { status: 'active' },
          metadata: { signInWith: method },
          request: context,
        });
      }
      await this.audit.record(tx, {
        tenantId,
        action: 'auth.login.succeeded',
        actor,
        metadata: {
          method,
          connectionId: connection.id,
          connectionName: connection.name,
          sessionId: session.sessionId,
        },
        request: context,
      });
      return session;
    });
    this.#logger.log(`User signed in through ${method} connection ${connection.id}`);
    return { session, redirectUrl: `${this.config.appUrl}${returnTo}` };
  }

  private oidcConfig(connection: SsoConnection): Promise<oidc.Configuration> {
    const cached = this.#oidcConfigs.get(connection.id);
    if (cached && Date.now() - cached.at < OIDC_CONFIG_TTL_MS) return cached.config;
    if (!connection.oidcIssuer || !connection.oidcClientId || !connection.oidcClientSecret) {
      return Promise.reject(notConfigured());
    }
    const secret = this.#box.decrypt(connection.oidcClientSecret, oidcSecretContext(connection.id));
    const config = oidc
      .discovery(new URL(connection.oidcIssuer), connection.oidcClientId, secret, undefined, {
        timeout: 10,
        ...(this.config.oidcAllowHttp && { execute: [oidc.allowInsecureRequests] }),
      })
      .catch((err: unknown) => {
        this.#oidcConfigs.delete(connection.id);
        this.#logger.warn(`OIDC discovery failed for connection ${connection.id}: ${String(err)}`);
        throw new SsoError(
          'sso_idp_unreachable',
          'Your identity provider could not be reached.',
          'Try again in a few minutes. If it keeps happening, ask an admin to check the SSO issuer URL.',
        );
      });
    this.#oidcConfigs.set(connection.id, { at: Date.now(), config });
    return config;
  }

  /**
   * One SAML instance per request. Its cache only knows this flow's request ID, so the response
   * must answer exactly the request this browser started (InResponseTo is always checked).
   */
  private saml(connection: SsoConnection, requestId: string, requestedAt?: Date): SAML {
    const urls = ssoUrls(this.config.apiPublicUrl, connection.id);
    // node-saml reads the cached value as the request's creation time.
    const lookup = (key: string | null) =>
      Promise.resolve(
        requestId && requestedAt && key === requestId ? requestedAt.toISOString() : null,
      );
    const cacheProvider: CacheProvider = {
      saveAsync: () => Promise.resolve(null),
      getAsync: lookup,
      removeAsync: lookup,
      consumeAsync: lookup,
    };
    return new SAML({
      entryPoint: connection.samlEntryPoint ?? '',
      issuer: urls.samlEntityId,
      callbackUrl: urls.samlAcsUrl,
      audience: urls.samlEntityId,
      idpCert: connection.samlIdpCert ?? '',
      ...(connection.samlIdpIssuer && { idpIssuer: connection.samlIdpIssuer }),
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: false,
      validateInResponseTo: ValidateInResponseTo.always,
      requestIdExpirationPeriodMs: FLOW_TTL_MS,
      rejectReplayedAssertions: false,
      cacheProvider,
      generateUniqueId: () => requestId,
      identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      disableRequestedAuthnContext: true,
      acceptedClockSkewMs: 60_000,
    });
  }
}

const EMAIL_ATTRIBUTES = [
  'email',
  'mail',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
];

function samlEmail(profile: Record<string, unknown> | null): string | null {
  if (!profile) return null;
  for (const key of EMAIL_ATTRIBUTES) {
    const value = profile[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'string' && first.includes('@')) return first;
  }
  const nameId = profile.nameID;
  return typeof nameId === 'string' && nameId.includes('@') ? nameId : null;
}
