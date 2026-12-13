import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import {
  createDomainCheckQueue,
  DOMAIN_CHECK_QUEUE,
  type DomainCheckQueue,
} from './domain-checks.js';
import { SsoConnectionsController } from './sso-connections.controller.js';
import { SsoConnectionsService } from './sso-connections.service.js';

@Module({
  controllers: [SsoConnectionsController],
  providers: [
    SsoConnectionsService,
    { provide: DOMAIN_CHECK_QUEUE, useFactory: () => createDomainCheckQueue() },
  ],
})
export class SsoConnectionsModule implements OnApplicationShutdown {
  constructor(@Inject(DOMAIN_CHECK_QUEUE) private readonly checks: DomainCheckQueue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.checks.close();
  }
}
