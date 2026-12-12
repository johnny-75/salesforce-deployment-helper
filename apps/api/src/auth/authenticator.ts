import { Inject, Injectable, Logger } from '@nestjs/common';
import { type AuthUser, Database } from '@sfdh/db';
import type { AuthRequest } from './principal.js';

/** Resolves the user behind a request. SSO and session cookies (SFDH-104) plug in here. */
export abstract class Authenticator {
  abstract authenticate(request: AuthRequest): Promise<AuthUser | null>;
}

export const DEV_USER_HEADER = 'x-sfdh-user-id';

/** True only outside production and only when explicitly switched on. */
export function devHeaderAuthEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTH_DEV_HEADER === 'true' && env.NODE_ENV !== 'production';
}

/**
 * Local development until SFDH-104: trusts the `x-sfdh-user-id` header as the signed-in user.
 * Never active in production; with it off, every protected request is rejected.
 */
@Injectable()
export class DevHeaderAuthenticator extends Authenticator {
  readonly #enabled: boolean;

  constructor(@Inject(Database) private readonly db: Database) {
    super();
    this.#enabled = devHeaderAuthEnabled();
    if (this.#enabled) {
      new Logger('Auth').warn(
        `Development sign-in is on: the ${DEV_USER_HEADER} header is trusted.`,
      );
    }
  }

  async authenticate(request: AuthRequest): Promise<AuthUser | null> {
    if (!this.#enabled) return null;
    const userId = request.headers[DEV_USER_HEADER];
    if (typeof userId !== 'string' || !userId) return null;
    return this.db.findAuthUserById(userId);
  }
}
