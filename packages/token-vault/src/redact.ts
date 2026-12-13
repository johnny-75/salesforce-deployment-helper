/**
 * Log redaction for tokens. Two layers:
 *
 * 1. Token-shaped values (Salesforce session IDs and refresh tokens, GitHub/GitLab/Bitbucket tokens,
 *    JWTs, AWS key IDs, bearer headers, `access_token=` style fields, private keys) are replaced by
 *    pattern, whether or not the vault ever saw them.
 * 2. Every secret the vault decrypts is registered for the length of the job that uses it, and any
 *    exact occurrence is replaced too, whatever its shape.
 *
 * {@link installLogRedaction} applies both to everything the process writes to stdout and stderr
 * (console, Nest's logger, Fastify), and {@link redactDeep} does the same for structured payloads
 * such as error-tracker events.
 */

export const REDACTED = '[redacted]';

type Rule = [pattern: RegExp, replacement: string];

const RULES: Rule[] = [
  // PEM private keys (GitHub App key, JWT signing keys).
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    `-----BEGIN PRIVATE KEY-----${REDACTED}-----END PRIVATE KEY-----`,
  ],
  // Authorization headers: keep the scheme, drop the credential.
  [/\b((?:Bearer|Basic|OAuth|token)\s+)[A-Za-z0-9._~+/!=-]{8,}/gi, `$1${REDACTED}`],
  // key=value, key: value and "key":"value" for secret-named fields.
  [
    /((?:access_token|refresh_token|id_token|client_secret|code_verifier|session_?id|api[_-]?key|private[_-]?key|password|passwd|secret)["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi,
    `$1${REDACTED}`,
  ],
  // Salesforce session ID / access token: 15-character org ID, "!", then the token.
  [/\b00D[A-Za-z0-9]{12,15}![A-Za-z0-9._]{16,}/g, REDACTED],
  // Salesforce refresh token.
  [/\b5Aep[A-Za-z0-9._]{40,}/g, REDACTED],
  // GitHub tokens: classic and fine-grained PATs, OAuth, app installation and refresh tokens.
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g, REDACTED],
  // GitLab personal, OAuth, runner and deploy tokens.
  [/\b(?:glpat|gloas|glrt|gldt|glptt)-[A-Za-z0-9_-]{20,}/g, REDACTED],
  // Bitbucket / Atlassian app passwords and access tokens.
  [/\b(?:ATBB|ATCTT3x|ATATT3x)[A-Za-z0-9_=+/-]{20,}/g, REDACTED],
  // JWTs (OIDC ID tokens, GitHub Actions OIDC tokens).
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  // AWS access key IDs.
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, REDACTED],
  // Passwords in URLs: scheme://user:password@host.
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${REDACTED}@`],
];

/** Secrets the vault has decrypted and a job is still using, with a use count each. */
const active = new Map<string, number>();

/** Shorter values would redact ordinary words; the patterns above still cover real tokens. */
const MIN_REGISTERED_LENGTH = 8;

/**
 * Redacts exact occurrences of `secret` until the returned function is called. Used by the vault
 * while a job holds a decrypted token.
 */
export function registerSecret(secret: string): () => void {
  if (secret.length < MIN_REGISTERED_LENGTH) return () => undefined;
  active.set(secret, (active.get(secret) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (active.get(secret) ?? 1) - 1;
    if (left <= 0) active.delete(secret);
    else active.set(secret, left);
  };
}

/** Replaces every token-shaped value and every registered secret in `text`. */
export function redact(text: string): string {
  let out = text;
  for (const secret of active.keys()) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED);
  }
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}

const SECRET_KEY =
  /^(?:authorization|cookie|set-cookie|password|passwd|secret|client_?secret|(?:access|refresh|id)_?token|token|api_?key|private_?key|session_?id|code_?verifier)$/i;

/**
 * Deep copy of `value` with secret-named fields replaced and every string redacted. For
 * structured log payloads and error-tracker events (e.g. a Sentry `beforeSend` hook).
 */
export function redactDeep<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (typeof value === 'string') return redact(value) as T;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value) as T;
  if (value instanceof Error) {
    const copy = new Error(redact(value.message));
    copy.name = value.name;
    if (value.stack !== undefined) copy.stack = redact(value.stack);
    seen.set(value, copy);
    return copy as T;
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) copy.push(redactDeep(item, seen));
    return copy as T;
  }
  if (value instanceof Date || Buffer.isBuffer(value)) return value;
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, inner] of Object.entries(value)) {
    copy[key] =
      SECRET_KEY.test(key) && inner !== null && inner !== undefined && inner !== ''
        ? REDACTED
        : redactDeep(inner, seen);
  }
  return copy as T;
}

interface Writable {
  write: NodeJS.WriteStream['write'];
}

const patched = new WeakSet<Writable>();

/**
 * Redacts everything the process writes to stdout and stderr: console, Nest's logger and Fastify
 * all end up here. Call once at start-up, before anything logs. Safe to call twice.
 */
export function installLogRedaction(streams: Writable[] = [process.stdout, process.stderr]): void {
  for (const stream of streams) {
    if (patched.has(stream)) continue;
    const original = stream.write.bind(stream) as (...args: unknown[]) => boolean;
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (typeof chunk === 'string') return original(redact(chunk), ...rest);
      if (chunk instanceof Uint8Array) {
        // Log output is text. A Buffer's encoding argument (if any) is ignored by Node anyway.
        const callback = rest.find((arg) => typeof arg === 'function');
        return original(redact(Buffer.from(chunk).toString('utf8')), 'utf8', callback);
      }
      return original(chunk, ...rest);
    }) as NodeJS.WriteStream['write'];
    patched.add(stream);
  }
}
