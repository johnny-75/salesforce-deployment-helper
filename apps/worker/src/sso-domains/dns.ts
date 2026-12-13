import { Resolver } from 'node:dns/promises';

/**
 * What DNS said about a TXT record name. `none` means the name or its TXT records do not exist;
 * `failed` means DNS did not answer, which says nothing either way about the record.
 */
export type TxtLookup =
  { kind: 'records'; values: string[] } | { kind: 'none' } | { kind: 'failed'; reason: string };

export type TxtResolver = (name: string) => Promise<TxtLookup>;

/** Answers that mean "there is no such record". Anything else is a failed lookup. */
const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA', 'NOTFOUND', 'NODATA']);

export const DNS_TIMEOUT_MS = 5_000;

export interface DnsOptions {
  /** Resolver IPs (e.g. 1.1.1.1, 8.8.8.8). Default: the system's resolvers. */
  servers?: string[] | undefined;
  /** Per attempt; two attempts are made. */
  timeoutMs?: number | undefined;
}

/** Reads SSO_DNS_SERVERS (comma-separated resolver IPs). Empty = system resolvers. */
export function dnsOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): DnsOptions {
  const servers = (env.SSO_DNS_SERVERS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return servers.length > 0 ? { servers } : {};
}

/**
 * Looks up TXT records with a fresh resolver every time, so a failed or empty answer is never
 * reused: an admin who has just published the record is not told it is missing from a cache of
 * ours. A record split into several strings is joined back together.
 */
export function dnsTxtResolver(options: DnsOptions = {}): TxtResolver {
  const timeoutMs = options.timeoutMs ?? DNS_TIMEOUT_MS;
  return async (name) => {
    const resolver = new Resolver({ timeout: timeoutMs, tries: 2 });
    if (options.servers) resolver.setServers(options.servers);
    let timer: NodeJS.Timeout | undefined;
    // c-ares honours the timeout per attempt; this caps the whole lookup as a safety net.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        resolver.cancel();
        reject(Object.assign(new Error('DNS lookup timed out'), { code: 'ETIMEOUT' }));
      }, timeoutMs * 3);
    });
    try {
      const chunks = await Promise.race([resolver.resolveTxt(name), deadline]);
      return { kind: 'records', values: chunks.map((parts) => parts.join('')) };
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (typeof code === 'string' && NO_RECORD.has(code)) return { kind: 'none' };
      return { kind: 'failed', reason: typeof code === 'string' ? code : String(err) };
    } finally {
      clearTimeout(timer);
    }
  };
}
