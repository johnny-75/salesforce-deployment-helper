import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { keyProviderFromEnv, TokenVault } from '@sfdh/token-vault';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config.js';
import { loadSalesforceOAuthConfig, SALESFORCE_OAUTH_CONFIG } from '../auth/salesforce-oauth.js';
import { createOrgCheckQueue, ORG_CHECK_QUEUE, type OrgCheckQueue } from './check-queue.js';
import { OrgConnectionsController } from './org-connections.controller.js';
import { OrgConnectionsService } from './org-connections.service.js';

@Module({
  controllers: [OrgConnectionsController],
  providers: [
    OrgConnectionsService,
    { provide: ORG_CHECK_QUEUE, useFactory: () => createOrgCheckQueue() },
    // Write side only: the API stores the refresh token it receives but cannot read stored ones.
    { provide: TokenVault, useFactory: () => new TokenVault(keyProviderFromEnv()) },
    {
      provide: SALESFORCE_OAUTH_CONFIG,
      inject: [AUTH_CONFIG],
      useFactory: (auth: AuthConfig) => loadSalesforceOAuthConfig(auth.apiPublicUrl),
    },
  ],
})
export class OrgConnectionsModule implements OnApplicationShutdown {
  constructor(@Inject(ORG_CHECK_QUEUE) private readonly checks: OrgCheckQueue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.checks.close();
  }
}
