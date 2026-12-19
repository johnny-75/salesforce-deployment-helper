/**
 * Turns what Salesforce (or the network) threw into a problem a user can act on: a cause, a next
 * step, and whether trying again later might help.
 */
export interface SalesforceProblem {
  code: string;
  cause: string;
  fix: string;
  /** A temporary problem (network, Salesforce busy or down): retry before reporting it. */
  retryable: boolean;
}

/** An error with a known Salesforce problem attached. */
export class SalesforceError extends Error {
  constructor(readonly problem: SalesforceProblem) {
    super(problem.cause);
    this.name = 'SalesforceError';
  }
}

const NETWORK =
  /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network|timed? ?out/i;

function nameOf(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const e = err as { errorCode?: unknown; name?: unknown };
  if (typeof e.errorCode === 'string') return e.errorCode;
  return typeof e.name === 'string' ? e.name : '';
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * `again` names the button that tries again where the problem is shown (the org page has Check
 * again; a retrieval has Retrieve again).
 */
export function describeSalesforceError(err: unknown, again = 'Check again'): SalesforceProblem {
  if (err instanceof SalesforceError) return err.problem;
  const name = nameOf(err);
  const message = messageOf(err);

  if (name === 'invalid_grant' || /expired access\/refresh token|invalid_grant/i.test(message)) {
    return {
      code: 'refresh_token_invalid',
      cause:
        'Salesforce no longer accepts this connection: its token was revoked, expired under the connected app’s refresh token policy, or the user’s login is blocked (IP ranges, login hours or a frozen user).',
      fix: 'Connect the org again with Connect org. To stop it expiring, a Salesforce admin can set the connected app’s refresh token policy to “Refresh token is valid until revoked”.',
      retryable: false,
    };
  }
  if (['invalid_client_id', 'invalid_client', 'invalid_client_credentials'].includes(name)) {
    return {
      code: 'connected_app_invalid',
      cause: 'Salesforce did not recognise this app’s connected app credentials.',
      fix: 'Whoever runs this deployment should check SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET on the worker against the connected app.',
      retryable: false,
    };
  }
  if (name === 'inactive_user') {
    return {
      code: 'user_inactive',
      cause: 'The connected Salesforce user has been deactivated.',
      fix: 'Reactivate the user in Salesforce, or connect the org again with another (integration) user.',
      retryable: false,
    };
  }
  if (name === 'inactive_org' || name === 'ORG_LOCKED' || name === 'ORGANIZATION_LOCKED') {
    return {
      code: 'org_inactive',
      cause: 'The Salesforce org is inactive or locked.',
      fix: `Check the org’s status with your Salesforce admin or account executive, then choose ${again}.`,
      retryable: false,
    };
  }
  if (name === 'API_DISABLED_FOR_ORG') {
    return {
      code: 'api_disabled_for_org',
      cause:
        'API access is not enabled for this Salesforce org (its edition does not include the API).',
      fix: 'The app needs an edition with API access (Enterprise, Unlimited, Performance or Developer), or the API add-on.',
      retryable: false,
    };
  }
  if (name === 'API_CURRENTLY_DISABLED') {
    return {
      code: 'api_disabled_for_user',
      cause: 'The connected user is not allowed to use the Salesforce API.',
      fix: `Give the user the “API Enabled” permission (a permission set is easiest), then choose ${again}.`,
      retryable: false,
    };
  }
  if (name === 'REQUEST_LIMIT_EXCEEDED') {
    return {
      code: 'api_limit_reached',
      cause: 'The org has used up its Salesforce API requests for the last 24 hours.',
      fix: `Wait for the limit to free up (it is a rolling 24 hours), then choose ${again}. Setup → Company Information shows the usage.`,
      retryable: true,
    };
  }
  if (
    name === 'SERVER_UNAVAILABLE' ||
    /^ERROR_HTTP_5\d\d$/.test(name) ||
    NETWORK.test(message) ||
    NETWORK.test(name)
  ) {
    return {
      code: 'salesforce_unreachable',
      cause: 'Salesforce could not be reached, or did not answer in time.',
      fix: `Choose ${again} in a few minutes. Check status.salesforce.com if it keeps happening.`,
      retryable: true,
    };
  }
  return {
    code: 'salesforce_error',
    cause: `Salesforce answered with an error${name ? ` (${name})` : ''}: ${message}`,
    fix: `Choose ${again}. If it keeps happening, connect the org again or contact support with this message.`,
    retryable: false,
  };
}
