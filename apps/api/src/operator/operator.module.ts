import { Module } from '@nestjs/common';
import { OperatorAuthController, OperatorConsoleController } from './operator.controller.js';
import { OperatorGuard } from './operator.guard.js';
import { OperatorAuditService } from './operator-audit.service.js';
import { OperatorAuthService } from './operator-auth.service.js';
import { OperatorSessionService } from './operator-session.service.js';
import { WorkspacesService } from './workspaces.service.js';

/**
 * The operator console's API (`/v1/operator/...`): platform staff create workspaces and, in an
 * emergency, recover a workspace's admin access. Separate sign-in, cookie and audit log.
 */
@Module({
  controllers: [OperatorAuthController, OperatorConsoleController],
  providers: [
    OperatorSessionService,
    OperatorGuard,
    OperatorAuthService,
    WorkspacesService,
    OperatorAuditService,
  ],
})
export class OperatorModule {}
