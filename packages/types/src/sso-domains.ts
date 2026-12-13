/**
 * SSO email domain verification, shared by the API (which shows the record to publish and queues
 * checks) and the worker (which looks the record up in DNS).
 */

/** Queue the API adds "verify now" jobs to and the worker's hourly re-check runs on. */
export const SSO_DOMAIN_QUEUE = 'sso-domain-verification';

/** A verified domain whose record has been missing this long goes back to pending. */
export const SSO_DOMAIN_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const RECORD_PREFIX = '_sfdh-verification';
const VALUE_PREFIX = 'sfdh-verification=';

/** The DNS TXT record a workspace publishes to prove it owns `domain`. */
export function ssoDomainTxtRecord(domain: string, token: string): { name: string; value: string } {
  return { name: `${RECORD_PREFIX}.${domain}`, value: `${VALUE_PREFIX}${token}` };
}

/** "Verify now", asked for by an admin. The actor is who asked, for the audit log. */
export interface SsoDomainVerifyJob {
  tenantId: string;
  domainId: string;
  requestedBy: { id: string; email: string };
  requestId?: string | undefined;
}
