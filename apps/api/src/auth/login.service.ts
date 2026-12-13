import { Inject, Injectable } from '@nestjs/common';
import { type AuditActor, Database, ssoEnforced, type TenantTx, type User } from '@sfdh/db';
import type { Role } from '@sfdh/types';
import { AuditService } from '../audit/audit.service.js';
import { AppError } from '../errors/app-error.js';
import { AUTH_CONFIG, type AuthConfig } from './auth.config.js';
import { dummyPasswordHash, hashPassword, SecretBox, sha256, verifyPassword } from './crypto.js';
import type {
  AcceptInvitationInput,
  LoginInput,
  MfaVerifyInput,
  RegenerateRecoveryCodesInput,
} from './auth.schemas.js';
import type { Principal } from './principal.js';
import {
  countRecoveryCodes,
  RECOVERY_CODE_COUNT,
  recoveryCodeHash,
  replaceRecoveryCodes,
} from './recovery-codes.js';
import { type NewSession, type SessionContext, SessionService } from './session.service.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp.js';

/** Failed password, TOTP or recovery code attempts before the account locks. */
export const MAX_FAILED_LOGINS = 10;
export const LOCKOUT_MS = 15 * 60_000;
const TOTP_ISSUER = 'Salesforce Deployment Helper';

export type SignInResult =
  | {
      status: 'signed_in';
      /** Only when MFA setup was just confirmed: shown once, never again. */
      recoveryCodes?: string[];
      /** Only when the user signed in with a recovery code: unused codes left. */
      recoveryCodesRemaining?: number;
    }
  | { status: 'mfa_required' }
  | {
      status: 'mfa_setup_required';
      /** Render as a QR code for the authenticator app. */
      otpauthUrl: string;
      /** The same secret, for typing in by hand. */
      secret: string;
    };

export type InvitationResult =
  SignInResult | { status: 'accepted'; ssoStartUrl: string; workspace: string };

export interface SignIn<R = SignInResult> {
  result: R;
  /** Set the cookie for this session on the reply. Absent when nobody is signed in yet. */
  session?: NewSession;
}

const invalidCredentials = () =>
  new AppError(
    401,
    'invalid_credentials',
    'The email or password is not correct.',
    'Check them and try again. If your workspace uses single sign-on, choose "Sign in with SSO".',
  );

const accountLocked = () =>
  new AppError(
    429,
    'account_locked',
    'Too many failed sign-in attempts, so the account is locked for 15 minutes.',
    'Wait 15 minutes and try again. If you forgot your password, ask an admin in your workspace for a password reset link; if you lost your phone, ask them to reset your MFA.',
  );

export function mfaSecretContext(userId: string): string {
  return `user:${userId}:mfa_secret`;
}

/** Why a sign-in failed, as stored in the audit event's metadata. */
export type LoginFailureReason =
  | 'invalid_password'
  | 'invalid_mfa_code'
  | 'invalid_recovery_code'
  | 'account_locked'
  | 'sso_required'
  | 'sso_user_not_found'
  | 'account_disabled'
  | 'sso_response_invalid'
  | 'sso_email_missing';

export function userActor(user: { id: string; email: string }): AuditActor {
  return { type: 'user', id: user.id, email: user.email };
}

@Injectable()
export class LoginService {
  readonly #box: SecretBox;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {
    this.#box = new SecretBox(config.encryptionKey);
  }

  /** Step 1 of email sign-in: check the password and open a session that still needs TOTP. */
  async login(input: LoginInput, context: SessionContext): Promise<SignIn> {
    let candidates = await this.db.findAuthUsersByEmail(input.email);
    if (input.workspace) {
      const tenantId = await this.db.findTenantIdBySlug(input.workspace);
      candidates = candidates.filter((c) => c.tenantId === tenantId);
    }
    const users = (
      await Promise.all(
        candidates
          .filter((c) => c.status === 'active')
          .map((c) =>
            this.db.withTenant(c.tenantId, (tx) => tx.user.findUnique({ where: { id: c.id } })),
          ),
      )
    ).filter((u): u is User & { passwordHash: string } => !!u?.passwordHash);

    if (users.length === 0) {
      // Same work as a real check, so response time does not reveal whether the email exists.
      await verifyPassword(input.password, await dummyPasswordHash());
      throw invalidCredentials();
    }

    const now = Date.now();
    const matches: User[] = [];
    let locked = false;
    for (const user of users) {
      if (user.lockedUntil && user.lockedUntil.getTime() > now) {
        locked = true;
        await this.loginFailed(user, 'account_locked', context);
        continue;
      }
      if (await verifyPassword(input.password, user.passwordHash)) {
        matches.push(user);
        continue;
      }
      await this.loginFailed(user, 'invalid_password', context);
      if (await this.recordFailure(user.tenantId, user.id)) {
        locked = true;
        await this.accountLocked(user, context);
      }
    }
    const [user, ...others] = matches;
    if (!user) throw locked ? accountLocked() : invalidCredentials();
    if (others.length > 0) {
      throw new AppError(
        409,
        'workspace_required',
        'This email and password belong to more than one workspace.',
        'Enter your workspace name as well, then sign in again.',
      );
    }

    try {
      return await this.db.withTenant(user.tenantId, async (tx) => {
        await this.assertPasswordAllowed(tx, user.role);
        return this.openMfaSession(tx, user, context);
      });
    } catch (err) {
      if (err instanceof AppError && err.code === 'sso_required') {
        await this.loginFailed(user, 'sso_required', context);
      }
      throw err;
    }
  }

  /**
   * Step 2 of email sign-in: an authenticator code or a recovery code; swaps the pending session
   * for a full one. Confirming enrolment issues the first set of recovery codes.
   */
  async verifyMfa(
    principal: Principal,
    input: MfaVerifyInput,
    context: SessionContext,
  ): Promise<SignIn> {
    const { sessionId, tenantId, userId, email } = principal;
    if (!sessionId) {
      throw AppError.conflict(
        'This sign-in does not need a code.',
        'Continue to the app; you are already signed in.',
      );
    }
    const usingRecoveryCode = input.recoveryCode !== undefined;

    const outcome = await this.db.withTenant(tenantId, async (tx) => {
      const [user, session] = await Promise.all([
        tx.user.findUnique({ where: { id: userId } }),
        tx.session.findUnique({ where: { id: sessionId } }),
      ]);
      if (!user || !session) throw AppError.unauthenticated();
      if (!session.mfaPending) {
        throw AppError.conflict(
          'You have already entered your code for this sign-in.',
          'Continue to the app.',
        );
      }
      if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
        return { ok: false as const, locked: true };
      }
      if (!user.mfaSecret) {
        throw AppError.conflict(
          'Two-factor authentication is not set up for this account.',
          'Sign in again to set it up.',
        );
      }

      const now = new Date();
      let result: SignInResult & { status: 'signed_in' } = { status: 'signed_in' };
      if (input.recoveryCode !== undefined) {
        // Codes exist only once enrolment is confirmed; until then the user has none to spend.
        if (!user.mfaEnabledAt) return { ok: false as const, locked: false };
        // Conditional on used_at, so two requests with the same code cannot both succeed.
        const spent = await tx.mfaRecoveryCode.updateMany({
          where: {
            userId: user.id,
            codeHash: recoveryCodeHash(user.id, input.recoveryCode),
            usedAt: null,
          },
          data: { usedAt: now },
        });
        if (spent.count !== 1) return { ok: false as const, locked: false };
        await tx.user.update({
          where: { id: user.id },
          data: { failedLogins: 0, lockedUntil: null, lastLoginAt: now },
        });
        result = { ...result, recoveryCodesRemaining: await countRecoveryCodes(tx, user.id) };
      } else {
        const secret = this.#box.decrypt(user.mfaSecret, mfaSecretContext(user.id));
        const step = verifyTotp(secret, input.code ?? '', {
          lastUsedStep: user.mfaLastStep === null ? null : Number(user.mfaLastStep),
        });
        if (step === null) return { ok: false as const, locked: false };

        // Conditional on the last step, so two requests with the same code cannot both succeed.
        const claimed = await tx.user.updateMany({
          where: {
            id: user.id,
            OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: BigInt(step) } }],
          },
          data: {
            mfaLastStep: BigInt(step),
            mfaEnabledAt: user.mfaEnabledAt ?? now,
            failedLogins: 0,
            lockedUntil: null,
            lastLoginAt: now,
          },
        });
        if (claimed.count !== 1) return { ok: false as const, locked: false };
        if (!user.mfaEnabledAt) {
          result = { ...result, recoveryCodes: await replaceRecoveryCodes(tx, user) };
        }
      }

      // A fresh token after MFA, so a token seen before the second factor is worthless.
      await tx.session.update({ where: { id: session.id }, data: { revokedAt: now } });
      const full = await this.sessions.create(
        tx,
        { tenantId, userId, method: 'password', mfaPending: false },
        context,
      );
      const actor = userActor(user);
      const target = { type: 'user', id: user.id, label: user.email };
      if (result.recoveryCodes) {
        await this.audit.record(tx, {
          tenantId,
          action: 'auth.mfa.enrolled',
          actor,
          target,
          metadata: { recoveryCodesIssued: result.recoveryCodes.length },
          request: context,
        });
      }
      if (usingRecoveryCode) {
        await this.audit.record(tx, {
          tenantId,
          action: 'auth.mfa.recovery_code.used',
          actor,
          target,
          metadata: { recoveryCodesRemaining: result.recoveryCodesRemaining },
          request: context,
        });
      }
      await this.audit.record(tx, {
        tenantId,
        action: 'auth.login.succeeded',
        actor,
        metadata: {
          method: 'password',
          mfa: true,
          mfaMethod: usingRecoveryCode ? 'recovery_code' : 'totp',
          sessionId: full.sessionId,
        },
        request: context,
      });
      return { ok: true as const, result, session: full };
    });

    if (outcome.ok) return { result: outcome.result, session: outcome.session };

    const who = { id: userId, tenantId, email };
    const reason = usingRecoveryCode ? 'invalid_recovery_code' : 'invalid_mfa_code';
    await this.loginFailed(who, outcome.locked ? 'account_locked' : reason, context);
    const lockedNow = outcome.locked || (await this.recordFailure(tenantId, userId));
    if (lockedNow && !outcome.locked) await this.accountLocked(who, context);
    if (lockedNow) {
      await this.sessions.revoke(tenantId, sessionId);
      throw accountLocked();
    }
    if (usingRecoveryCode) {
      throw new AppError(
        401,
        'invalid_recovery_code',
        'The recovery code is not correct or has already been used.',
        'Check it against the codes you saved; each one works only once. If you have none left, ask an admin in your workspace to reset your MFA.',
      );
    }
    throw new AppError(
      401,
      'invalid_mfa_code',
      'The code is not correct or has already been used.',
      'Enter the current 6-digit code from your authenticator app. Check that your phone’s clock is set automatically.',
    );
  }

  /**
   * Replaces the user's recovery codes with a new set, after checking their password and a
   * current authenticator code. Every earlier code stops working. Wrong attempts count toward
   * the sign-in lockout.
   */
  async regenerateRecoveryCodes(
    principal: Principal,
    input: RegenerateRecoveryCodesInput,
    context: SessionContext,
  ): Promise<{ recoveryCodes: string[] }> {
    const { tenantId, userId, email } = principal;
    const user = await this.db.withTenant(tenantId, (tx) =>
      tx.user.findUnique({ where: { id: userId } }),
    );
    if (!user) throw AppError.unauthenticated();
    if (!user.passwordHash || !user.mfaSecret || !user.mfaEnabledAt) {
      throw AppError.conflict(
        'Recovery codes are only for email and password sign-in with an authenticator app, which this account does not use.',
        'Sign in with SSO; your identity provider handles two-factor authentication.',
      );
    }
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) throw accountLocked();

    // Checked outside the transaction: scrypt is slow, and nothing here needs a lock.
    const passwordOk = await verifyPassword(input.password, user.passwordHash);
    const outcome = await this.db.withTenant(tenantId, async (tx) => {
      if (!passwordOk) return null;
      const secret = this.#box.decrypt(user.mfaSecret ?? '', mfaSecretContext(user.id));
      const step = verifyTotp(secret, input.code, {
        lastUsedStep: user.mfaLastStep === null ? null : Number(user.mfaLastStep),
      });
      if (step === null) return null;
      const claimed = await tx.user.updateMany({
        where: {
          id: user.id,
          OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: BigInt(step) } }],
          AND: [{ OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }] }],
        },
        data: { mfaLastStep: BigInt(step), failedLogins: 0, lockedUntil: null },
      });
      if (claimed.count !== 1) return null;

      const unusedBefore = await countRecoveryCodes(tx, user.id);
      const recoveryCodes = await replaceRecoveryCodes(tx, user);
      await this.audit.record(tx, {
        tenantId,
        action: 'auth.mfa.recovery_codes.regenerated',
        actor: userActor(user),
        target: { type: 'user', id: user.id, label: user.email },
        metadata: { recoveryCodesIssued: RECOVERY_CODE_COUNT, unusedCodesReplaced: unusedBefore },
        request: context,
      });
      return recoveryCodes;
    });
    if (outcome) return { recoveryCodes: outcome };

    if (await this.recordFailure(tenantId, userId)) {
      await this.accountLocked({ id: userId, tenantId, email }, context);
      throw accountLocked();
    }
    throw new AppError(
      403,
      'reauthentication_failed',
      'The password or authenticator code is not correct, so no new recovery codes were made.',
      'Enter your current password and the current 6-digit code from your authenticator app. After 10 wrong attempts the account locks for 15 minutes.',
    );
  }

  /** Activates an invited user. With a password, starts MFA enrolment; without, they use SSO. */
  async acceptInvitation(
    input: AcceptInvitationInput,
    context: SessionContext,
  ): Promise<SignIn<InvitationResult>> {
    const invalid = () =>
      new AppError(
        404,
        'invitation_invalid',
        'This invitation link is not valid. It may have expired, been cancelled, or already been used.',
        'Ask an admin in your workspace to send you a new invitation.',
      );
    const tokenHash = sha256(input.token);
    const tenantId = await this.db.findInvitationTenantId(tokenHash);
    if (!tenantId) throw invalid();
    const passwordHash = input.password ? await hashPassword(input.password) : null;

    return this.db.withTenant(tenantId, async (tx) => {
      const invited = await tx.user.findUnique({ where: { inviteTokenHash: tokenHash } });
      if (
        !invited ||
        invited.status !== 'invited' ||
        !invited.inviteExpiresAt ||
        invited.inviteExpiresAt.getTime() <= Date.now()
      ) {
        throw invalid();
      }
      const policy = await this.ssoPolicy(tx);
      if (passwordHash) {
        await this.assertPasswordAllowed(tx, invited.role, policy);
      } else if (!policy.available) {
        throw AppError.badRequest(
          'A password is required because your workspace does not use single sign-on.',
          'Choose a password of at least 12 characters.',
        );
      }

      const user = await tx.user.update({
        where: { id: invited.id },
        data: {
          status: 'active',
          ...(input.name !== undefined && { name: input.name }),
          ...(passwordHash && { passwordHash }),
          inviteTokenHash: null,
          inviteExpiresAt: null,
        },
      });
      await this.audit.record(tx, {
        tenantId,
        action: 'user.invitation.accepted',
        actor: userActor(user),
        target: { type: 'user', id: user.id, label: user.email },
        before: { status: invited.status },
        after: { status: user.status, ...(input.name !== undefined && { name: user.name }) },
        metadata: { signInWith: passwordHash ? 'password' : 'sso' },
        request: context,
      });
      if (passwordHash) return this.openMfaSession(tx, user, context);

      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      const params = new URLSearchParams({ workspace: tenant.slug });
      return {
        result: {
          status: 'accepted' as const,
          workspace: tenant.slug,
          ssoStartUrl: `${this.config.apiPublicUrl}/v1/auth/sso/start?${params.toString()}`,
        },
      };
    });
  }

  /** Ends the session behind a cookie token, if it is still live. */
  async logout(token: string, context: SessionContext): Promise<void> {
    const found = await this.db.findSessionByTokenHash(sha256(token));
    if (!found || found.revokedAt) return;
    const { tenantId } = found.user;
    await this.db.withTenant(tenantId, async (tx) => {
      const ended = await tx.session.updateMany({
        where: { id: found.sessionId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (ended.count === 0) return;
      await this.audit.record(tx, {
        tenantId,
        action: 'auth.logout',
        actor: userActor(found.user),
        metadata: { sessionId: found.sessionId },
        request: context,
      });
    });
  }

  /** Records a failed sign-in in the user's workspace (outside any transaction that rolls back). */
  loginFailed(
    user: { id: string | null; tenantId: string; email: string | null },
    reason: LoginFailureReason,
    context: SessionContext,
    method: 'password' | 'oidc' | 'saml' = 'password',
  ): Promise<void> {
    return this.audit.recordAlone({
      tenantId: user.tenantId,
      action: 'auth.login.failed',
      actor: { type: 'user', id: user.id, email: user.email },
      metadata: { method, reason },
      request: context,
    });
  }

  private accountLocked(
    user: { id: string; tenantId: string; email: string },
    context: SessionContext,
  ): Promise<void> {
    return this.audit.recordAlone({
      tenantId: user.tenantId,
      action: 'auth.account.locked',
      actor: userActor(user),
      target: { type: 'user', id: user.id, label: user.email },
      metadata: { failedAttempts: MAX_FAILED_LOGINS, lockedForMinutes: LOCKOUT_MS / 60_000 },
      request: context,
    });
  }

  /** Opens a session that only reaches MFA routes; enrols a new TOTP secret when needed. */
  private async openMfaSession(tx: TenantTx, user: User, context: SessionContext): Promise<SignIn> {
    let result: SignInResult = { status: 'mfa_required' };
    if (!user.mfaEnabledAt) {
      // Not confirmed yet: issue a new secret each time, so an abandoned QR code stops working.
      const secret = generateTotpSecret();
      await tx.user.update({
        where: { id: user.id },
        data: {
          mfaSecret: this.#box.encrypt(secret, mfaSecretContext(user.id)),
          mfaLastStep: null,
        },
      });
      result = {
        status: 'mfa_setup_required',
        otpauthUrl: otpauthUrl(secret, user.email, TOTP_ISSUER),
        secret,
      };
    }
    const session = await this.sessions.create(
      tx,
      { tenantId: user.tenantId, userId: user.id, method: 'password', mfaPending: true },
      context,
    );
    return { result, session };
  }

  /**
   * Whether the tenant has SSO, and whether it is required for everyone but admins. Only a
   * connection with a verified email domain enforces.
   */
  async ssoPolicy(tx: TenantTx): Promise<{ available: boolean; enforced: boolean }> {
    const available = await tx.ssoConnection.count({ where: { enabled: true } });
    return { available: available > 0, enforced: available > 0 && (await ssoEnforced(tx)) };
  }

  /** Admins keep password + MFA sign-in as a break-glass route if the IdP is down or misconfigured. */
  private async assertPasswordAllowed(
    tx: TenantTx,
    role: Role,
    policy?: { enforced: boolean },
  ): Promise<void> {
    const { enforced } = policy ?? (await this.ssoPolicy(tx));
    if (enforced && role !== 'admin') {
      throw new AppError(
        403,
        'sso_required',
        'Your workspace requires single sign-on.',
        'Choose "Sign in with SSO" and use your company account.',
      );
    }
  }

  /** Counts a failed attempt; locks the account at the limit. Returns true if it is now locked. */
  private async recordFailure(tenantId: string, userId: string): Promise<boolean> {
    const rows = await this.db.withTenant(
      tenantId,
      (tx) => tx.$queryRaw<{ locked: boolean }[]>`
        UPDATE users SET
          failed_logins = CASE WHEN failed_logins + 1 >= ${MAX_FAILED_LOGINS} THEN 0 ELSE failed_logins + 1 END,
          locked_until = CASE WHEN failed_logins + 1 >= ${MAX_FAILED_LOGINS}
                              THEN now() + make_interval(secs => ${LOCKOUT_MS / 1000})
                              ELSE locked_until END
        WHERE id = ${userId}::uuid
        RETURNING locked_until IS NOT NULL AND locked_until > now() AS locked`,
    );
    return rows[0]?.locked ?? false;
  }
}
