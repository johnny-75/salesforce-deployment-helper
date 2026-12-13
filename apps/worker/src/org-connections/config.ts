import type { SalesforceAppCredentials } from '@sfdh/sf-client';

/**
 * The connected app the worker refreshes tokens with: the same SALESFORCE_CLIENT_ID (and secret)
 * the API used to connect the orgs. Null when not set: org checks then record a clear error.
 */
export function salesforceAppFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SalesforceAppCredentials | null {
  const clientId = env.SALESFORCE_CLIENT_ID?.trim();
  if (!clientId) return null;
  return { clientId, clientSecret: env.SALESFORCE_CLIENT_SECRET?.trim() || null };
}
