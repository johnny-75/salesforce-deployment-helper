import { Inject, Injectable, Logger } from '@nestjs/common';
import { type AuthUser, Database } from '@sfdh/db';
import { parseCookies, SESSION_COOKIE } from './cookies.js';
import type { AuthRequest } from './principal.js';
import { SessionService } from './session.service.js';

export interface Authentication {
  user: AuthUser;
  sessionId: string | null;
  mfaPending: boolean;
}

/** Why a request carrying credentials was not authenticated, so the user can be told. */
export type AuthFailure = 'none' | 'revoked' | 'expired' | 'idle' | 'unknown';

/** Resolves the user behind a request. */
export abstract class Authenticator {
  abstract authenticate(request: AuthRequest): Promise<Authentication | { failure: AuthFailure }>;
}

export const DEV_USER_HEADER = 'x-sfdh-user-id';

/** True only outside production and only when explicitly switched on. */
export function devHeaderAuthEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTH_DEV_HEADER === 'true' && env.NODE_ENV !== 'production';
}

/**
 * Browser sessions: the `sfdh_session` cookie, checked for revocation, expiry and the idle
 * timeout on every request. Outside production, the `x-sfdh-user-id` header can also be
 * switched on (AUTH_DEV_HEADER=true) for local development and tests.
 */
@Injectable()
export class SessionAuthenticator extends Authenticator {
  readonly #devHeader: boolean;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {
    super();
    this.#devHeader = devHeaderAuthEnabled();
    if (this.#devHeader && process.env.NODE_ENV !== 'test') {
      new Logger('Auth').warn(
        `Development sign-in is on: the ${DEV_USER_HEADER} header is trusted.`,
      );
    }
  }

  async authenticate(request: AuthRequest): Promise<Authentication | { failure: AuthFailure }> {
    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    if (token) {
      const result = await this.sessions.check(token);
      if (result.ok) {
        return {
          user: result.session.user,
          sessionId: result.session.sessionId,
          mfaPending: result.session.mfaPending,
        };
      }
      return { failure: result.reason };
    }

    if (this.#devHeader) {
      const userId = request.headers[DEV_USER_HEADER];
      if (typeof userId === 'string' && userId) {
        const user = await this.db.findAuthUserById(userId);
        if (user) return { user, sessionId: null, mfaPending: false };
        return { failure: 'unknown' };
      }
    }
    return { failure: 'none' };
  }
}
