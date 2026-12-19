/**
 * The string fields of a query string or form body, ignoring arrays and anything else. Callback
 * handlers (OAuth, SAML, GitHub) read their parameters through this before validating them.
 */
export function stringFields(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      if (typeof value === 'string') out[key] = value;
    }
  }
  return out;
}
