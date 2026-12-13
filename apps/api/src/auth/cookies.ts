/** Minimal cookie handling, so the API needs no cookie plugin. */

export const SESSION_COOKIE = 'sfdh_session';
export const SSO_FLOW_COOKIE = 'sfdh_sso_flow';
/** Binds a Salesforce org approval to the browser that started it. */
export const ORG_CONNECT_FLOW_COOKIE = 'sfdh_org_connect_flow';
/** Binds a GitHub App installation to the browser that started it. */
export const GIT_INSTALL_FLOW_COOKIE = 'sfdh_git_install_flow';

export function parseCookies(header: string | string[] | undefined): Record<string, string> {
  const raw = Array.isArray(header) ? header.join('; ') : (header ?? '');
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || name in out) continue;
    const value = part.slice(eq + 1).trim();
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export interface CookieOptions {
  maxAgeSeconds?: number;
  secure: boolean;
  sameSite: 'Lax' | 'None' | 'Strict';
}

/** Always HttpOnly and Path=/; Secure and SameSite as given. */
export function serializeCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly'];
  if (options.maxAgeSeconds !== undefined) parts.push(`Max-Age=${options.maxAgeSeconds}`);
  if (options.secure) parts.push('Secure');
  parts.push(`SameSite=${options.sameSite}`);
  return parts.join('; ');
}

export function clearCookie(name: string, options: Omit<CookieOptions, 'maxAgeSeconds'>): string {
  return serializeCookie(name, '', { ...options, maxAgeSeconds: 0 });
}
