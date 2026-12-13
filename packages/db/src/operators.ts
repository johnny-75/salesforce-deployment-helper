/** A setup link printed by `sfdh-db create-operator` works for 24 hours. */
export const OPERATOR_SETUP_TTL_MS = 24 * 60 * 60_000;

/** Path of the web app page that opens an operator setup link. */
export function operatorSetupPath(token: string): string {
  return `/operator/setup/${token}`;
}

/**
 * Workspace slugs: 3–40 lowercase letters, digits and dashes, starting and ending with a letter
 * or digit. The `operator_create_tenant` database function applies the same rule.
 */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/**
 * Slugs no workspace may take: they appear in URLs and emails next to our own pages, so a
 * customer named "admin" or "operator" could look like part of the product.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'administrator',
  'api',
  'app',
  'apps',
  'assets',
  'auth',
  'billing',
  'docs',
  'help',
  'internal',
  'login',
  'logout',
  'mail',
  'me',
  'new',
  'operator',
  'operators',
  'root',
  'settings',
  'sfdh',
  'signin',
  'signup',
  'sso',
  'staff',
  'staging',
  'static',
  'status',
  'support',
  'system',
  'www',
]);

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug);
}
