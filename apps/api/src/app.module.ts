import { Module } from '@nestjs/common';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { DbModule } from './db/db.module.js';
import { HealthController } from './health.controller.js';
import { SsoConnectionsModule } from './sso-connections/sso-connections.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [DbModule, AuditModule, AuthModule, UsersModule, SsoConnectionsModule],
  controllers: [HealthController],
})
export class AppModule {}
