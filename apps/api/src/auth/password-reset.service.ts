import { Inject, Injectable } from '@nestjs/common';
import {
  Database,
  MAX_PASSWORD_RESET_FAILURES,
  passwordResetTokenHash,
  type TenantTx,
  type User,
} from '@sfdh/db';
import { AuditService } from '../audit/audit.service.js';
import { AppError } from '../errors/app-error.js';
import { AUTH_CONFIG, type AuthConfig } from './auth.config.js';
import type { PasswordResetCompleteInput } from './auth.schemas.js';
import { hashPassword, SecretBox } from './crypto.js';
import { mfaSecretContext, userActor } from './login.service.js';
import { countRecoveryCodes, recoveryCodeHash } from './recovery-codes.js';
import { type SessionContext, SessionService } from './session.service.js';
import { verifyTotp } from './totp.js';

/** What the reset page shows before the user chooses a new password. */
export interface PasswordResetLink {
  email: string;
  workspace: { name: string; slug: string };
  /** Ask for a code from the authenticator app (or a recovery code) as well. */
  mfaRequired: boolean;
  /** The user has unused recovery codes, so offer "Use a recovery code" instead. */
  recoveryCodesAvailable: boolean;
  expiresAt: string;
}

export interface PasswordResetDone {
  status: 'password_changed';
  email: string;
  /** Workspace slug, to prefill the sign-in form. */
  workspace: string;
}

/** Why a reset link was refused, as stored in the audit event's metadata. */
type ResetFailureReason =
  | 'link_expired'
  | 'account_not_active'
  | 'sso_required'
  | 'invalid_mfa_code'
  | 'invalid_recovery_code'
  | 'link_cancelled';

const linkInvalid = () =>
  new AppError(
    404,
    'password_reset_invalid',
    'This password reset link is not valid. It has expired, has already been used, or was replaced by a newer link.',
    'Ask an admin in your workspace for a new link.',
  );

const ssoRequired = () =>
  new AppError(
    403,
    'sso_required',
    'Your workspace requires single sign-on, so you sign in through your identity provider and have no password here.',
    'Choose "Sign in with SSO" and use your company account.',
  );

type Loaded = { ok: true; user: User } | { ok: false; reason: ResetFailureReason; user?: User };

/**
 * The user's side of a password reset: open an admin-issued link, choose a new password and
 * confirm with an authenticator code or a recovery code. Success clears the lockout and ends every session.
 */
@Injectable()
export class PasswordResetService {
  readonly #box: SecretBox;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AUTH_CONFIG) config: AuthConfig,
  ) {
    this.#box = new SecretBox(config.encryptionKey);
  }

  /** Whether a link still works, and what the reset page needs to show. Changes nothing. */
  async check(token: string): Promise<PasswordResetLink> {
    const hash = passwordResetTokenHash(token);
    const tenantId = await this.db.findPasswordResetTenantId(hash);
    if (!tenantId) throw linkInvalid();
    return this.db.withTenant(tenantId, async (tx) => {
      const loaded = await this.load(tx, hash);
      if (!loaded.ok) throw loaded.reason === 'sso_required' ? ssoRequired() : linkInvalid();
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      return {
        email: loaded.user.email,
        workspace: { name: tenant.name, slug: tenant.slug },
        mfaRequired: loaded.user.mfaEnabledAt !== null,
        recoveryCodesAvailable:
          loaded.user.mfaEnabledAt !== null && (await countRecoveryCodes(tx, loaded.user.id)) > 0,
        expiresAt: (loaded.user.passwordResetExpiresAt ?? new Date()).toISOString(),
      };
    });
  }

  async complete(
    input: PasswordResetCompleteInput,
    context: SessionContext,
  ): Promise<PasswordResetDone> {
    const hash = passwordResetTokenHash(input.token);
    const tenantId = await this.db.findPasswordResetTenantId(hash);
    if (!tenantId) throw linkInvalid();
    // Hashed before the transaction: scrypt is slow on purpose.
    const passwordHash = await hashPassword(input.password);

    const outcome = await this.db.withTenant(tenantId, async (tx) => {
      const loaded = await this.load(tx, hash);
      if (!loaded.ok) return loaded;
      const { user } = loaded;

      let step: number | null = null;
      let recoveryCodesRemaining: number | null = null;
      if (user.mfaEnabledAt && input.recoveryCode !== undefined) {
        // Spent in this transaction: if the link turns out to be gone, the rollback keeps it.
        const spent = await tx.mfaRecoveryCode.updateMany({
          where: {
            userId: user.id,
            codeHash: recoveryCodeHash(user.id, input.recoveryCode),
            usedAt: null,
          },
          data: { usedAt: new Date() },
        });
        if (spent.count !== 1) {
          return { ok: false as const, reason: 'invalid_recovery_code' as const, user };
        }
        recoveryCodesRemaining = await countRecoveryCodes(tx, user.id);
      } else if (user.mfaEnabledAt) {
        if (!input.code) {
          throw new AppError(
            400,
            'mfa_code_required',
            'A code from your authenticator app, or one of your recovery codes, is needed to confirm it is you.',
            'Enter the current 6-digit code from your authenticator app, or a recovery code you saved. If you have neither, ask an admin to reset your MFA and send you a new link.',
          );
        }
        if (!user.mfaSecret) throw linkInvalid();
        const secret = this.#box.decrypt(user.mfaSecret, mfaSecretContext(user.id));
        step = verifyTotp(secret, input.code, {
          lastUsedStep: user.mfaLastStep === null ? null : Number(user.mfaLastStep),
        });
        if (step === null) return { ok: false as const, reason: 'invalid_mfa_code' as const, user };
      }

      // Conditional on the token (and the TOTP step), so two requests cannot both use the link.
      const claimed = await tx.user.updateMany({
        where: {
          id: user.id,
          passwordResetTokenHash: hash,
          ...(step !== null && {
            OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: BigInt(step) } }],
          }),
        },
        data: {
          passwordHash,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          passwordResetFailures: 0,
          failedLogins: 0,
          lockedUntil: null,
          ...(step !== null && { mfaLastStep: BigInt(step) }),
        },
      });
      if (claimed.count !== 1) {
        if (step !== null) return { ok: false as const, reason: 'invalid_mfa_code' as const, user };
        throw linkInvalid();
      }

      const revokedSessions = await this.sessions.revokeAllForUser(tx, user.id);
      const wasLocked = user.lockedUntil !== null && user.lockedUntil.getTime() > Date.now();
      const usedRecoveryCode = recoveryCodesRemaining !== null;
      const target = { type: 'user', id: user.id, label: user.email };
      if (usedRecoveryCode) {
        await this.audit.record(tx, {
          tenantId,
          action: 'auth.mfa.recovery_code.used',
          actor: userActor(user),
          target,
          metadata: { recoveryCodesRemaining, via: 'password_reset' },
          request: context,
        });
      }
      await this.audit.record(tx, {
        tenantId,
        action: 'auth.password_reset.completed',
        actor: userActor(user),
        target,
        metadata: {
          mfa: step !== null || usedRecoveryCode,
          ...((step !== null || usedRecoveryCode) && {
            mfaMethod: usedRecoveryCode ? 'recovery_code' : 'totp',
          }),
          revokedSessions,
          lockoutCleared: wasLocked,
        },
        request: context,
      });
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      return { ok: true as const, done: { email: user.email, workspace: tenant.slug } };
    });

    if (outcome.ok) return { status: 'password_changed', ...outcome.done };
    const { user } = outcome;
    if (!user) throw linkInvalid();

    const wrongCode =
      outcome.reason === 'invalid_mfa_code' || outcome.reason === 'invalid_recovery_code';
    if (!wrongCode) {
      await this.failed(user, outcome.reason, context);
      throw outcome.reason === 'sso_required' ? ssoRequired() : linkInvalid();
    }

    const counted = await this.countWrongCode(tenantId, user.id, hash);
    // The link was used or replaced while this request ran, so it no longer works either way.
    if (counted === 'gone') throw linkInvalid();
    await this.failed(user, counted === 'cancelled' ? 'link_cancelled' : outcome.reason, context);
    if (counted === 'cancelled') {
      throw new AppError(
        410,
        'password_reset_cancelled',
        `A wrong code was entered ${MAX_PASSWORD_RESET_FAILURES} times, so this password reset link no longer works.`,
        'Ask an admin in your workspace for a new link. If you no longer have your authenticator app, ask them to reset your MFA too.',
      );
    }
    if (outcome.reason === 'invalid_recovery_code') {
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

  /** The user behind a token hash, if the link can still be used. */
  private async load(tx: TenantTx, hash: string): Promise<Loaded> {
    const user = await tx.user.findUnique({ where: { passwordResetTokenHash: hash } });
    if (!user) return { ok: false, reason: 'link_expired' };
    if (!user.passwordResetExpiresAt || user.passwordResetExpiresAt.getTime() <= Date.now()) {
      return { ok: false, reason: 'link_expired', user };
    }
    if (user.status !== 'active') return { ok: false, reason: 'account_not_active', user };
    if (user.role !== 'admin') {
      // The workspace may have started enforcing SSO after the link was issued.
      const enforced = await tx.ssoConnection.count({ where: { enabled: true, enforced: true } });
      if (enforced > 0) return { ok: false, reason: 'sso_required', user };
    }
    return { ok: true, user };
  }

  /** Counts a wrong code on this link and cancels the link at the limit. */
  private async countWrongCode(
    tenantId: string,
    userId: string,
    hash: string,
  ): Promise<'counted' | 'cancelled' | 'gone'> {
    const rows = await this.db.withTenant(
      tenantId,
      (tx) => tx.$queryRaw<{ cancelled: boolean }[]>`
        UPDATE users SET
          password_reset_failures = password_reset_failures + 1,
          password_reset_token_hash = CASE
            WHEN password_reset_failures + 1 >= ${MAX_PASSWORD_RESET_FAILURES} THEN NULL
            ELSE password_reset_token_hash END,
          password_reset_expires_at = CASE
            WHEN password_reset_failures + 1 >= ${MAX_PASSWORD_RESET_FAILURES} THEN NULL
            ELSE password_reset_expires_at END
        WHERE id = ${userId}::uuid AND password_reset_token_hash = ${hash}
        RETURNING password_reset_token_hash IS NULL AS cancelled`,
    );
    const row = rows[0];
    if (!row) return 'gone';
    return row.cancelled ? 'cancelled' : 'counted';
  }

  private failed(
    user: { id: string; tenantId: string; email: string },
    reason: ResetFailureReason,
    context: SessionContext,
  ): Promise<void> {
    return this.audit.recordAlone({
      tenantId: user.tenantId,
      action: 'auth.password_reset.failed',
      actor: userActor(user),
      target: { type: 'user', id: user.id, label: user.email },
      metadata: { reason },
      request: context,
    });
  }
}
