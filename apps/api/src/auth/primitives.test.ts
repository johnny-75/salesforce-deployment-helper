import { describe, expect, it } from 'vitest';
import { loadAuthConfig } from './auth.config.js';
import { safeReturnTo } from './auth.schemas.js';
import { parseCookies, serializeCookie } from './cookies.js';
import { hashPassword, SecretBox, verifyPassword } from './crypto.js';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  otpauthUrl,
  totpCode,
  totpStep,
  verifyTotp,
} from './totp.js';

describe('TOTP (RFC 6238)', () => {
  // RFC 6238 Appendix B, SHA-1 secret "12345678901234567890".
  const rfcSecret = Buffer.from('12345678901234567890');
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1234567890, '89005924'],
    [20000000000, '65353130'],
  ])('matches the RFC test vector at T=%i', (seconds, expected) => {
    expect(totpCode(rfcSecret, totpStep(seconds * 1000), 8)).toBe(expected);
  });

  it('round-trips base32', () => {
    const bytes = Buffer.from('12345678901234567890');
    expect(base32Encode(bytes)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
  });

  const secret = generateTotpSecret();
  const now = Date.UTC(2026, 11, 12, 12, 0, 15);
  const code = (offsetSteps: number) => totpCode(base32Decode(secret), totpStep(now) + offsetSteps);

  it('accepts the current code and one step either side', () => {
    expect(verifyTotp(secret, code(0), { nowMs: now })).toBe(totpStep(now));
    expect(verifyTotp(secret, code(-1), { nowMs: now })).toBe(totpStep(now) - 1);
    expect(verifyTotp(secret, code(1), { nowMs: now })).toBe(totpStep(now) + 1);
  });

  it('rejects codes outside the window, malformed codes and replays', () => {
    expect(verifyTotp(secret, code(2), { nowMs: now })).toBeNull();
    expect(verifyTotp(secret, code(-2), { nowMs: now })).toBeNull();
    expect(verifyTotp(secret, 'abcdef', { nowMs: now })).toBeNull();
    expect(verifyTotp(secret, code(0), { nowMs: now, lastUsedStep: totpStep(now) })).toBeNull();
  });

  it('accepts a code typed with a space', () => {
    const c = code(0);
    expect(verifyTotp(secret, `${c.slice(0, 3)} ${c.slice(3)}`, { nowMs: now })).not.toBeNull();
  });

  it('builds an otpauth URL authenticator apps understand', () => {
    const url = new URL(otpauthUrl('ABC', 'ada@acme.test', 'Salesforce Deployment Helper'));
    expect(url.protocol).toBe('otpauth:');
    expect(url.searchParams.get('secret')).toBe('ABC');
    expect(url.searchParams.get('issuer')).toBe('Salesforce Deployment Helper');
  });
});

describe('SecretBox', () => {
  const box = new SecretBox(Buffer.alloc(32, 7));

  it('round-trips and never stores plaintext', () => {
    const sealed = box.encrypt('client-secret', 'ctx');
    expect(sealed).not.toContain('client-secret');
    expect(box.decrypt(sealed, 'ctx')).toBe('client-secret');
  });

  it('refuses a value moved to another context or tampered with', () => {
    const sealed = box.encrypt('client-secret', 'ctx-a');
    expect(() => box.decrypt(sealed, 'ctx-b')).toThrow();
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => box.decrypt(parts.join('.'), 'ctx-a')).toThrow();
  });
});

describe('passwords', () => {
  it('verifies the right password only', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('wrong horse battery', hash)).toBe(false);
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
  });
});

describe('cookies', () => {
  it('serialises session cookies as HttpOnly, Secure, SameSite=Lax', () => {
    expect(serializeCookie('s', 'v', { secure: true, sameSite: 'Lax', maxAgeSeconds: 60 })).toBe(
      's=v; Path=/; HttpOnly; Max-Age=60; Secure; SameSite=Lax',
    );
  });

  it('parses a Cookie header, keeping the first of duplicate names', () => {
    expect(parseCookies('a=1; b=two%20words; a=3')).toEqual({ a: '1', b: 'two words' });
    expect(parseCookies(undefined)).toEqual({});
  });
});

describe('safeReturnTo', () => {
  it.each([
    ['/releases/1', '/releases/1'],
    ['https://evil.test', '/'],
    ['//evil.test', '/'],
    ['/\\evil.test', '/'],
    [undefined, '/'],
  ])('%s → %s', (input, expected) => {
    expect(safeReturnTo(input)).toBe(expected);
  });
});

describe('auth config', () => {
  it('requires an encryption key and public URL in production', () => {
    expect(() => loadAuthConfig({ NODE_ENV: 'production', API_PUBLIC_URL: 'https://x' })).toThrow(
      /AUTH_ENCRYPTION_KEY/,
    );
    expect(() =>
      loadAuthConfig({
        NODE_ENV: 'production',
        AUTH_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
      }),
    ).toThrow(/API_PUBLIC_URL/);
  });

  it('defaults to a 12-hour idle timeout and allows the app and API origins', () => {
    const config = loadAuthConfig({
      NODE_ENV: 'test',
      APP_URL: 'https://app.test/',
      API_PUBLIC_URL: 'https://app.test/api',
      CORS_ORIGINS: 'http://localhost:5173',
    });
    expect(config.idleTimeoutMs).toBe(12 * 3_600_000);
    expect(config.allowedOrigins.sort()).toEqual(['http://localhost:5173', 'https://app.test']);
    expect(config.secureCookies).toBe(true);
  });
});
