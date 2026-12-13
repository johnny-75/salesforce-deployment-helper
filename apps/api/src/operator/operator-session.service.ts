import { Inject, Injectable } from '@nestjs/common';
import { type AuditRequest, Database, type OperatorTx } from '@sfdh/db';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config.js';
import { clearCookie, serializeCookie } from '../auth/cookies.js';
import { randomToken, sha256 } from '../auth/crypto.js';

/** Operator console cookie: never the customer `sfdh_session`, so neither works for the other. */
export const OPERATOR_SESSION_COOKIE = 'sfdh_operator_session';
/** An operator session ends after 1 hour without a request ... */
export const OPERATOR_IDLE_TIMEOUT_MS = 60 * 60_000;
/** ... and 12 hours after sign-in, however active. */
export const OPERATOR_MAX_AGE_MS = 12 * 60 * 60_000;
/** A session waiting for the authenticator code lives this long. */
export const OPERATOR_MFA_PENDING_TTL_MS = 10 * 60_000;
const TOUCH_INTERVAL_MS = 60_000;

export interface NewOperatorSession {
  sessionId: string;
  token: string;
  expiresAt: Date;
}

export interface SignedInOperator {
  operatorId: string;
  email: string;
  name: string | null;
  sessionId: string;
  mfaPending: boolean;
  expiresAt: Date;
}

export type OperatorSessionCheck =
  | { ok: true; session: SignedInOperator }
  | { ok: false; reason: 'unknown' | 'revoked' | 'expired' | 'idle' | 'disabled' };

@Injectable()
export class OperatorSessionService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  async create(
    tx: OperatorTx,
    input: { operatorId: string; mfaPending: boolean },
    context: AuditRequest,
  ): Promise<NewOperatorSession> {
    const token = randomToken();
    const expiresAt = new Date(
      Date.now() + (input.mfaPending ? OPERATOR_MFA_PENDING_TTL_MS : OPERATOR_MAX_AGE_MS),
    );
    const session = await tx.operatorSession.create({
      data: {
        operatorId: input.operatorId,
        tokenHash: sha256(token),
        mfaPending: input.mfaPending,
        ip: context.ip?.slice(0, 64) ?? null,
        userAgent: context.userAgent?.slice(0, 512) ?? null,
        expiresAt,
      },
    });
    return { sessionId: session.id, token, expiresAt };
  }

  /** Resolves a cookie token to a live session: revocation, expiry, the idle timeout, disabled. */
  async check(token: string): Promise<OperatorSessionCheck> {
    return this.db.withOperators(async (tx) => {
      const found = await tx.operatorSession.findUnique({
        where: { tokenHash: sha256(token) },
        include: { operator: true },
      });
      if (!found) return { ok: false, reason: 'unknown' };
      if (found.revokedAt) return { ok: false, reason: 'revoked' };
      const now = Date.now();
      if (found.expiresAt.getTime() <= now) return { ok: false, reason: 'expired' };
      if (found.operator.disabledAt) return { ok: false, reason: 'disabled' };
      if (now - found.lastSeenAt.getTime() > OPERATOR_IDLE_TIMEOUT_MS) {
        await tx.operatorSession.updateMany({
          where: { id: found.id, revokedAt: null },
          data: { revokedAt: new Date(now) },
        });
        return { ok: false, reason: 'idle' };
      }
      if (now - found.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
        await tx.operatorSession.update({
          where: { id: found.id },
          data: { lastSeenAt: new Date(now) },
        });
      }
      return {
        ok: true,
        session: {
          operatorId: found.operatorId,
          email: found.operator.email,
          name: found.operator.name,
          sessionId: found.id,
          mfaPending: found.mfaPending,
          expiresAt: found.expiresAt,
        },
      };
    });
  }

  /** Ends one session; returns false when it had already ended. */
  async revoke(tx: OperatorTx, sessionId: string): Promise<boolean> {
    const { count } = await tx.operatorSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count > 0;
  }

  /** SameSite=Strict: the console is only ever used from our own web app. */
  cookie(session: NewOperatorSession): string {
    const maxAgeSeconds = Math.max(
      0,
      Math.floor((session.expiresAt.getTime() - Date.now()) / 1000),
    );
    return serializeCookie(OPERATOR_SESSION_COOKIE, session.token, {
      maxAgeSeconds,
      secure: this.config.secureCookies,
      sameSite: 'Strict',
    });
  }

  clearedCookie(): string {
    return clearCookie(OPERATOR_SESSION_COOKIE, {
      secure: this.config.secureCookies,
      sameSite: 'Strict',
    });
  }
}
