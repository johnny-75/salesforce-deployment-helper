import { Module } from '@nestjs/common';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { DbModule } from './db/db.module.js';
import { EmailModule } from './email/email.module.js';
import { GitConnectionsModule } from './git-connections/git-connections.module.js';
import { HealthController } from './health.controller.js';
import { OperatorModule } from './operator/operator.module.js';
import { OrgConnectionsModule } from './org-connections/org-connections.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { ReleasesModule } from './releases/releases.module.js';
import { SsoConnectionsModule } from './sso-connections/sso-connections.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    DbModule,
    AuditModule,
    EmailModule,
    AuthModule,
    UsersModule,
    SsoConnectionsModule,
    OrgConnectionsModule,
    GitConnectionsModule,
    ProjectsModule,
    ReleasesModule,
    OperatorModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
