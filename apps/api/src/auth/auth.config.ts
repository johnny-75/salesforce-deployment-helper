import { Logger } from '@nestjs/common';
import { parseCorsOrigins } from '../cors.js';

/** Settings for sign-in, sessions and SSO, read once from the environment at startup. */
export interface AuthConfig {
  /** Web app base URL: where users land after SSO and where sign-in errors are shown. */
  appUrl: string;
  /** Public base URL of this API as browsers and IdPs reach it (e.g. https://host/api). */
  apiPublicUrl: string;
  /** Mark cookies Secure. Off only for plain-http local setups that are not on localhost. */
  secureCookies: boolean;
  /** A session with no request for this long must sign in again (default 12 hours). */
  idleTimeoutMs: number;
  /** A session ends this long after sign-in, however active (default 7 days). */
  absoluteTimeoutMs: number;
  /** Origins allowed to make state-changing requests with a session cookie. */
  allowedOrigins: string[];
  /** 32-byte key for AES-256-GCM encryption of TOTP and OIDC client secrets. */
  encryptionKey: Buffer;
  /** Tests only: allow OIDC issuers on plain http. */
  oidcAllowHttp: boolean;
}

export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

// Local development only; production refuses to start without a real key.
const DEV_ENCRYPTION_KEY = Buffer.alloc(32, 'sfdh-local-dev-only-key');

function trimUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

function positiveNumber(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive number, got "${value}".`);
  }
  return n;
}

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const production = env.NODE_ENV === 'production';
  const appUrl = trimUrl(env.APP_URL ?? 'http://localhost:8080');
  const port = env.API_PORT ?? '3000';
  const apiPublicUrl = trimUrl(env.API_PUBLIC_URL ?? `http://localhost:${port}`);
  if (production && !env.API_PUBLIC_URL) {
    throw new Error('API_PUBLIC_URL is not set. SSO callback URLs are built from it.');
  }

  let encryptionKey: Buffer;
  if (env.AUTH_ENCRYPTION_KEY) {
    encryptionKey = Buffer.from(env.AUTH_ENCRYPTION_KEY, 'base64');
    if (encryptionKey.length !== 32) {
      throw new Error(
        'AUTH_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32).',
      );
    }
  } else if (production) {
    throw new Error('AUTH_ENCRYPTION_KEY is not set. Generate one with: openssl rand -base64 32');
  } else {
    encryptionKey = DEV_ENCRYPTION_KEY;
    if (env.NODE_ENV !== 'test') {
      new Logger('Auth').warn('AUTH_ENCRYPTION_KEY is not set; using the local development key.');
    }
  }

  const origins = new Set<string>([new URL(appUrl).origin, new URL(apiPublicUrl).origin]);
  for (const origin of parseCorsOrigins(env.CORS_ORIGINS)) origins.add(origin);

  return {
    appUrl,
    apiPublicUrl,
    secureCookies: env.SESSION_COOKIE_SECURE !== 'false',
    idleTimeoutMs:
      positiveNumber('SESSION_IDLE_TIMEOUT_MINUTES', env.SESSION_IDLE_TIMEOUT_MINUTES, 720) *
      60_000,
    absoluteTimeoutMs:
      positiveNumber('SESSION_MAX_AGE_HOURS', env.SESSION_MAX_AGE_HOURS, 168) * 3_600_000,
    allowedOrigins: [...origins],
    encryptionKey,
    oidcAllowHttp: env.NODE_ENV === 'test' && env.AUTH_OIDC_ALLOW_HTTP === 'true',
  };
}
