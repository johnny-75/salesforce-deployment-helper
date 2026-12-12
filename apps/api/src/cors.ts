/**
 * Parse CORS_ORIGINS (comma-separated) into an allow-list.
 * Empty means same-origin only: the web app is served from the same domain and needs no CORS.
 */
export function parseCorsOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
}
