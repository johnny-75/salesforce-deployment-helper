import type { GitHubAppCredentials } from '@sfdh/git-client';

/**
 * The GitHub App the worker signs in as. In staging and production the private key is injected
 * from AWS Secrets Manager into GITHUB_APP_PRIVATE_KEY. Null when not set: syncs then record a
 * clear error on each installation.
 */
export function githubAppFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GitHubAppCredentials | null {
  const appId = env.GITHUB_APP_ID?.trim();
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim();
  if (!appId || !privateKey) return null;
  return { appId, privateKey, apiUrl: env.GITHUB_API_URL?.trim() || undefined };
}
