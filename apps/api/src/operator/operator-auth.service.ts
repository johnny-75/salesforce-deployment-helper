import { Inject, Injectable } from '@nestjs/common';
import {
  type AuditRequest,
  Database,
  type Operator,
  type OperatorTx,
  recordOperatorAuditEvent,
} from '@sfdh/db';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config.js';
import {
  dummyPasswordHash,
  hashPassword,
  SecretBox,
  sha256,
  verifyPassword,
} from '../auth/crypto.js';
import { LOCKOUT_MS, MAX_FAILED_LOGINS } from '../auth/login.service.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../auth/totp.js';
import { AppError } from '../errors/app-error.js';
import type { OperatorPrincipal } from './operator.decorators.js';
import type { OperatorLoginInput, OperatorSetupInput } from './operator.schemas.js';
import { type NewOperatorSession, OperatorSessionService } from './operator-session.service.js';

const TOTP_ISSUER = 'SFDH Operator Console';

export type OperatorSignInResult =
  | { status: 'signed_in' }
  | { status: 'mfa_required' }
  | { status: 'mfa_setup_required'; otpauthUrl: string; secret: string };

export interface OperatorSignIn {
  result: OperatorSignInResult;
  session?: NewOperatorSession;
}

export interface OperatorSetupLink {
  email: string;
  name: string | null;
  expiresAt: string;
}

export interface OperatorMe {
  operator: { id: string; email: string; name: string | null };
  sessionExpiresAt: string;
  idleTimeoutMinutes: number;
}

function operatorMfaContext(operatorId: string): string {
  return `operator:${operatorId}:mfa_secret`;
}

const invalidCredentials = () =>
  new AppError(
    401,
    'invalid_credentials',
    'The email or password is not correct.',
    'Check them and try again. If you lost your password, ask another operator to run sfdh-db create-operator --reset for you.',
  );

const accountLocked = () =>
  new AppError(
    429,
    'account_locked',
    'Too many failed sign-in attempts, so the operator account is locked for 15 minutes.',
    'Wait 15 minutes and try again. If you lost your password or phone, ask another operator to run sfdh-db create-operator --reset for you.',
  );

const setupLinkInvalid = () =>
  new AppError(
    404,
    'setup_link_invalid',
    'This operator setup link is not valid. It may have expired, been replaced, or already been used.',
    'Ask another operator to run sfdh-db create-operator <your email> for a new link.',
  );

/**
 * Operator sign-in: always a password and then an authenticator code. A password alone never
 * opens a full session, and there is no SSO, no recovery code and no signup.
 */
@Injectable()
export class OperatorAuthService {
  readonly #box: SecretBox;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(OperatorSessionService) private readonly sessions: OperatorSessionService,
    @Inject(AUTH_CONFIG) config: AuthConfig,
  ) {
    this.#box = new SecretBox(config.encryptionKey);
  }

  /** Opens a setup link: whose it is. Does not use it up. */
  async checkSetup(token: string): Promise<OperatorSetupLink> {
    const operator = await this.db.withOperators((tx) => this.findBySetupToken(tx, token));
    if (!operator?.setupExpiresAt) throw setupLinkInvalid();
    return {
      email: operator.email,
      name: operator.name,
      expiresAt: operator.setupExpiresAt.toISOString(),
    };
  }

  /** Sets the first password from a setup link, then starts authenticator enrolment. */
  async completeSetup(input: OperatorSetupInput, context: AuditRequest): Promise<OperatorSignIn> {
    const passwordHash = await hashPassword(input.password);
    return this.db.withOperators(async (tx) => {
      const operator = await this.findBySetupToken(tx, input.token);
      if (!operator) throw setupLinkInvalid();
      // Conditional on the token, so a link cannot be used twice by two requests at once.
      const { count } = await tx.operator.updateMany({
        where: { id: operator.id, setupTokenHash: sha256(input.token) },
        data: {
          passwordHash,
          setupTokenHash: null,
          setupExpiresAt: null,
          mfaSecret: null,
          mfaEnabledAt: null,
          mfaLastStep: null,
          failedLogins: 0,
          lockedUntil: null,
        },
      });
      if (count !== 1) throw setupLinkInvalid();
      await recordOperatorAuditEvent(tx, {
        action: 'operator.setup_completed',
        operator: { id: operator.id, email: operator.email },
        request: context,
      });
      return this.openMfaSession(tx, { ...operator, mfaEnabledAt: null }, context);
    });
  }

  /** Step 1: the password. Always followed by {@link verifyMfa}. */
  async login(input: OperatorLoginInput, context: AuditRequest): Promise<OperatorSignIn> {
    const operator = await this.db.withOperators((tx) =>
      tx.operator.findUnique({ where: { email: input.email } }),
    );
    if (!operator?.passwordHash || operator.disabledAt) {
      // Same work as a real check, so response time does not reveal whether the email exists.
      await verifyPassword(input.password, await dummyPasswordHash());
      await this.loginFailed(
        operator,
        input.email,
        operator ? 'account_disabled_or_not_set_up' : 'unknown_email',
        context,
      );
      throw invalidCredentials();
    }
    if (operator.lockedUntil && operator.lockedUntil.getTime() > Date.now()) {
      await this.loginFailed(operator, input.email, 'account_locked', context);
      throw accountLocked();
    }
    if (!(await verifyPassword(input.password, operator.passwordHash))) {
      await this.loginFailed(operator, input.email, 'invalid_password', context);
      if (await this.recordFailure(operator, context)) throw accountLocked();
      throw invalidCredentials();
    }
    return this.db.withOperators((tx) => this.openMfaSession(tx, operator, context));
  }

  /** Step 2: the authenticator code. Swaps the pending session for a full one. */
  async verifyMfa(
    principal: OperatorPrincipal,
    code: string,
    context: AuditRequest,
  ): Promise<OperatorSignIn> {
    const outcome = await this.db.withOperators(async (tx) => {
      const [operator, session] = await Promise.all([
        tx.operator.findUnique({ where: { id: principal.operatorId } }),
        tx.operatorSession.findUnique({ where: { id: principal.sessionId } }),
      ]);
      if (!operator || !session || session.revokedAt) throw this.unauthenticated();
      if (!session.mfaPending) {
        throw AppError.conflict(
          'You have already entered your code for this sign-in.',
          'Continue to the operator console.',
        );
      }
      if (operator.lockedUntil && operator.lockedUntil.getTime() > Date.now()) {
        return { ok: false as const, operator, locked: true };
      }
      if (!operator.mfaSecret) {
        throw AppError.conflict(
          'Two-factor authentication is not set up for this operator.',
          'Sign in again to set it up.',
        );
      }
      const secret = this.#box.decrypt(operator.mfaSecret, operatorMfaContext(operator.id));
      const step = verifyTotp(secret, code, {
        lastUsedStep: operator.mfaLastStep === null ? null : Number(operator.mfaLastStep),
      });
      if (step === null) return { ok: false as const, operator, locked: false };

      const now = new Date();
      // Conditional on the last step, so two requests with the same code cannot both succeed.
      const claimed = await tx.operator.updateMany({
        where: {
          id: operator.id,
          OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: BigInt(step) } }],
        },
        data: {
          mfaLastStep: BigInt(step),
          mfaEnabledAt: operator.mfaEnabledAt ?? now,
          failedLogins: 0,
          lockedUntil: null,
          lastLoginAt: now,
        },
      });
      if (claimed.count !== 1) return { ok: false as const, operator, locked: false };

      // A fresh token after MFA, so a token seen before the second factor is worthless.
      await this.sessions.revoke(tx, session.id);
      const full = await this.sessions.create(
        tx,
        { operatorId: operator.id, mfaPending: false },
        context,
      );
      const actor = { id: operator.id, email: operator.email };
      if (!operator.mfaEnabledAt) {
        await recordOperatorAuditEvent(tx, {
          action: 'operator.mfa.enrolled',
          operator: actor,
          request: context,
        });
      }
      await recordOperatorAuditEvent(tx, {
        action: 'operator.login.succeeded',
        operator: actor,
        metadata: { sessionId: full.sessionId },
        request: context,
      });
      return { ok: true as const, session: full };
    });

    if (outcome.ok) return { result: { status: 'signed_in' }, session: outcome.session };

    const { operator } = outcome;
    await this.loginFailed(
      operator,
      operator.email,
      outcome.locked ? 'account_locked' : 'invalid_mfa_code',
      context,
    );
    const lockedNow = outcome.locked || (await this.recordFailure(operator, context));
    if (lockedNow) {
      await this.db.withOperators((tx) => this.sessions.revoke(tx, principal.sessionId));
      throw accountLocked();
    }
    throw new AppError(
      401,
      'invalid_mfa_code',
      'The code is not correct or has already been used.',
      'Enter the current 6-digit code from your authenticator app. Check that your phone’s clock is set automatically.',
    );
  }

  async logout(principal: OperatorPrincipal): Promise<void> {
    await this.db.withOperators(async (tx) => {
      if (!(await this.sessions.revoke(tx, principal.sessionId))) return;
      await recordOperatorAuditEvent(tx, {
        action: 'operator.logout',
        operator: { id: principal.operatorId, email: principal.email },
        metadata: { sessionId: principal.sessionId },
        request: principal.request,
      });
    });
  }

  me(principal: OperatorPrincipal): OperatorMe {
    return {
      operator: { id: principal.operatorId, email: principal.email, name: principal.name },
      sessionExpiresAt: principal.sessionExpiresAt.toISOString(),
      idleTimeoutMinutes: 60,
    };
  }

  private unauthenticated(): AppError {
    return new AppError(
      401,
      'operator_unauthenticated',
      'You are not signed in to the operator console.',
      'Sign in to the operator console at /operator and try again.',
    );
  }

  private async findBySetupToken(tx: OperatorTx, token: string): Promise<Operator | null> {
    const operator = await tx.operator.findUnique({ where: { setupTokenHash: sha256(token) } });
    if (
      !operator ||
      operator.disabledAt ||
      !operator.setupExpiresAt ||
      operator.setupExpiresAt.getTime() <= Date.now()
    ) {
      return null;
    }
    return operator;
  }

  /** A pending session; enrols a new TOTP secret until enrolment is confirmed. */
  private async openMfaSession(
    tx: OperatorTx,
    operator: Pick<Operator, 'id' | 'email' | 'mfaEnabledAt'>,
    context: AuditRequest,
  ): Promise<OperatorSignIn> {
    let result: OperatorSignInResult = { status: 'mfa_required' };
    if (!operator.mfaEnabledAt) {
      const secret = generateTotpSecret();
      await tx.operator.update({
        where: { id: operator.id },
        data: {
          mfaSecret: this.#box.encrypt(secret, operatorMfaContext(operator.id)),
          mfaLastStep: null,
        },
      });
      result = {
        status: 'mfa_setup_required',
        otpauthUrl: otpauthUrl(secret, operator.email, TOTP_ISSUER),
        secret,
      };
    }
    const session = await this.sessions.create(
      tx,
      { operatorId: operator.id, mfaPending: true },
      context,
    );
    return { result, session };
  }

  private async loginFailed(
    operator: Pick<Operator, 'id'> | null,
    email: string,
    reason: string,
    context: AuditRequest,
  ): Promise<void> {
    await this.db.withOperators((tx) =>
      recordOperatorAuditEvent(tx, {
        action: 'operator.login.failed',
        operator: { id: operator?.id ?? null, email },
        metadata: { reason },
        request: context,
      }),
    );
  }

  /** Counts a failed attempt; locks the account at the limit. Returns true if it is now locked. */
  private async recordFailure(
    operator: Pick<Operator, 'id' | 'email'>,
    context: AuditRequest,
  ): Promise<boolean> {
    return this.db.withOperators(async (tx) => {
      const rows = await tx.$queryRaw<{ locked: boolean }[]>`
        UPDATE operators SET
          failed_logins = CASE WHEN failed_logins + 1 >= ${MAX_FAILED_LOGINS} THEN 0 ELSE failed_logins + 1 END,
          locked_until = CASE WHEN failed_logins + 1 >= ${MAX_FAILED_LOGINS}
                              THEN now() + make_interval(secs => ${LOCKOUT_MS / 1000})
                              ELSE locked_until END
        WHERE id = ${operator.id}::uuid
        RETURNING locked_until IS NOT NULL AND locked_until > now() AS locked`;
      const locked = rows[0]?.locked ?? false;
      if (locked) {
        await recordOperatorAuditEvent(tx, {
          action: 'operator.account.locked',
          operator: { id: operator.id, email: operator.email },
          metadata: { failedAttempts: MAX_FAILED_LOGINS, lockedForMinutes: LOCKOUT_MS / 60_000 },
          request: context,
        });
      }
      return locked;
    });
  }
}
