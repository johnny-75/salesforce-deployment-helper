import type { Database } from '@sfdh/db';
import {
  type OrgSession,
  type OrgSessionInput,
  openOrgSession,
  type SalesforceAppCredentials,
} from '@sfdh/sf-client';
import type { TokenVault } from '@sfdh/token-vault';
import type { SecretReader } from '@sfdh/token-vault/reveal';

/** Opens a Salesforce session; replaced in tests. */
export type SessionOpener = (
  app: SalesforceAppCredentials,
  input: OrgSessionInput,
) => Promise<OrgSession>;

/** The org connection columns a session needs. */
export interface SessionOrg {
  id: string;
  tenantId: string;
  loginUrl: string;
  instanceUrl: string;
  refreshTokenSecretId: string;
}

/**
 * Runs one job's work in a Salesforce session: decrypts the org's refresh token for the length of
 * `fn` only, signs in (a fresh access token every job), and stores a refresh token Salesforce
 * rotates straight away, before `fn`'s result is returned. Every worker job that calls Salesforce
 * goes through here.
 */
export class OrgSessions {
  constructor(
    private readonly db: Database,
    private readonly reader: SecretReader,
    private readonly vault: TokenVault,
    private readonly log: (message: string) => void = () => {},
    private readonly open: SessionOpener = openOrgSession,
  ) {}

  async run<T>(
    app: SalesforceAppCredentials,
    org: SessionOrg,
    fn: (session: OrgSession) => Promise<T>,
    options: { apiVersion?: string } = {},
  ): Promise<T> {
    return this.reader.withSecret(org.tenantId, org.refreshTokenSecretId, async (token) => {
      const session = await this.open(app, {
        loginUrl: org.loginUrl,
        instanceUrl: org.instanceUrl,
        refreshToken: token,
        ...(options.apiVersion && { apiVersion: options.apiVersion }),
        onRefreshTokenRotated: (rotated) => this.#storeRotated(org, rotated),
      });
      try {
        return await fn(session);
      } finally {
        await session.rotationsSettled();
      }
    });
  }

  async #storeRotated(org: SessionOrg, refreshToken: string): Promise<void> {
    await this.db.withTenant(org.tenantId, (tx) =>
      this.vault.replace(tx, org.tenantId, org.refreshTokenSecretId, refreshToken),
    );
    this.log(`org ${org.id} (${org.tenantId}): Salesforce rotated the refresh token; stored`);
  }
}
