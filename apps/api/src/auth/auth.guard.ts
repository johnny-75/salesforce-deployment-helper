import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { can, type Permission } from '@sfdh/types';
import { AppError } from '../errors/app-error.js';
import { Authenticator } from './authenticator.js';
import { IS_PUBLIC, REQUIRED_PERMISSION } from './decorators.js';
import type { AuthRequest } from './principal.js';

const PERMISSION_LABELS: Record<Permission, string> = {
  'connections.manage': 'manage org and repo connections',
  'releases.create': 'create releases',
  'checks.run': 'run checks',
  'blockers.override': 'override blockers',
  'deploys.approve': 'approve prod deploys',
  'api_tokens.manage': 'create API tokens',
  'reports.view': 'view reports',
  'audit.view': 'view the audit log',
  'users.view': 'view users',
  'users.manage': 'invite users or change roles',
};

/**
 * Global guard: every route requires a signed-in, active user unless marked @Public(),
 * and the user's role must grant the route's @RequirePermission().
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(Authenticator) private readonly authenticator: Authenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const request = context.switchToHttp().getRequest<AuthRequest>();
    const user = await this.authenticator.authenticate(request);
    if (!user) throw AppError.unauthenticated();
    if (user.status !== 'active') {
      throw AppError.unauthenticated(
        user.status === 'disabled'
          ? 'Your account is disabled.'
          : 'Your invitation has not been accepted yet.',
        user.status === 'disabled'
          ? 'Ask an admin in your workspace to re-enable your account.'
          : 'Open the invitation link from your email to finish setting up your account.',
      );
    }
    request.principal = {
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      role: user.role,
    };

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(
      REQUIRED_PERMISSION,
      targets,
    );
    if (permission && !can(user.role, permission)) {
      throw AppError.forbidden(
        `Your role (${user.role.replace('_', ' ')}) cannot ${PERMISSION_LABELS[permission]}.`,
        'Ask an admin in your workspace to do this, or to change your role.',
      );
    }
    return true;
  }
}
