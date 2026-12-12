import { Module } from '@nestjs/common';
import { SsoConnectionsController } from './sso-connections.controller.js';
import { SsoConnectionsService } from './sso-connections.service.js';

@Module({
  controllers: [SsoConnectionsController],
  providers: [SsoConnectionsService],
})
export class SsoConnectionsModule {}
