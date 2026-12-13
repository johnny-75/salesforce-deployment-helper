import { Inject, Injectable } from '@nestjs/common';
import {
  type AuditRequest,
  type AuthMethod,
  type AuthUser,
  Database,
  type TenantTx,
} from '@sfdh/db';
import { AUTH_CONFIG, type AuthConfig } from './auth.config.js';
import { clearCookie, SESSION_COOKIE, serializeCookie } from './cookies.js';
import { randomToken, sha256 } from './crypto.js';

/** A session waiting for its TOTP code lives this long. */
export const MFA_PENDING_TTL_MS = 10 * 60_000;
/** last_seen_at is written at most this often, so every request is not a database write. */
const TOUCH_INTERVAL_MS = 60_000;

export interface NewSession {
  sessionId: string;
  token: string;
  expiresAt: Date;
}

/** Where a sign-in came from: kept on the session and on its audit events. */
export type SessionContext = AuditRequest;

export interface ActiveSession {
  sessionId: string;
  mfaPending: boolean;
  user: AuthUser;
}

export type SessionCheck =
  | { ok: true; session: ActiveSession }
  | { ok: false; reason: 'unknown' | 'revoked' | 'expired' | 'idle' };

@Injectable()
export class SessionService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  async create(
    tx: TenantTx,
    input: { tenantId: string; userId: string; method: AuthMethod; mfaPending: boolean },
    context: SessionContext,
  ): Promise<NewSession> {
    const token = randomToken();
    const now = Date.now();
    const expiresAt = new Date(
      now + (input.mfaPending ? MFA_PENDING_TTL_MS : this.config.absoluteTimeoutMs),
    );
    const session = await tx.session.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        tokenHash: sha256(token),
        method: input.method,
        mfaPending: input.mfaPending,
        ip: context.ip?.slice(0, 64) ?? null,
        userAgent: context.userAgent?.slice(0, 512) ?? null,
        expiresAt,
      },
    });
    return { sessionId: session.id, token, expiresAt };
  }

  /** Resolves a cookie token to a live session, enforcing revocation, expiry and the idle timeout. */
  async check(token: string): Promise<SessionCheck> {
    const found = await this.db.findSessionByTokenHash(sha256(token));
    if (!found) return { ok: false, reason: 'unknown' };
    if (found.revokedAt) return { ok: false, reason: 'revoked' };
    const now = Date.now();
    if (found.expiresAt.getTime() <= now) return { ok: false, reason: 'expired' };

    const tenantId = found.user.tenantId;
    if (now - found.lastSeenAt.getTime() > this.config.idleTimeoutMs) {
      await this.db.withTenant(tenantId, (tx) =>
        tx.session.updateMany({
          where: { id: found.sessionId, revokedAt: null },
          data: { revokedAt: new Date(now) },
        }),
      );
      return { ok: false, reason: 'idle' };
    }
    if (now - found.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.db.withTenant(tenantId, (tx) =>
        tx.session.update({
          where: { id: found.sessionId },
          data: { lastSeenAt: new Date(now) },
        }),
      );
    }
    return {
      ok: true,
      session: { sessionId: found.sessionId, mfaPending: found.mfaPending, user: found.user },
    };
  }

  async revoke(tenantId: string, sessionId: string): Promise<void> {
    await this.db.withTenant(tenantId, (tx) =>
      tx.session.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    );
  }

  /** Ends every live session of a user (forced sign-out). Returns how many were ended. */
  async revokeAllForUser(tx: TenantTx, userId: string): Promise<number> {
    const result = await tx.session.updateMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  cookie(session: NewSession): string {
    const maxAgeSeconds = Math.max(
      0,
      Math.floor((session.expiresAt.getTime() - Date.now()) / 1000),
    );
    return serializeCookie(SESSION_COOKIE, session.token, {
      maxAgeSeconds,
      secure: this.config.secureCookies,
      sameSite: 'Lax',
    });
  }

  clearedCookie(): string {
    return clearCookie(SESSION_COOKIE, { secure: this.config.secureCookies, sameSite: 'Lax' });
  }
}
