import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { isProjectScoped, type Permission, workspacePermissions } from '@sfdh/types';
import { AppError } from '../errors/app-error.js';
import { AUTH_CONFIG, type AuthConfig } from './auth.config.js';
import { type AuthFailure, Authenticator } from './authenticator.js';
import {
  ALLOW_MFA_PENDING,
  IS_PUBLIC,
  PROJECT_ROUTE,
  REQUIRED_PERMISSION,
  SKIP_ORIGIN_CHECK,
} from './decorators.js';
import { leastProjectRoleWith, ProjectAccessService } from './project-access.service.js';
import { IS_OPERATOR_ROUTE } from '../operator/operator.metadata.js';
import { type AuthRequest, requestContext } from './principal.js';

const PERMISSION_LABELS: Record<Permission, string> = {
  'connections.manage': 'manage org and repo connections',
  'projects.manage': 'create projects and change their settings',
  'releases.create': 'create releases',
  'checks.run': 'run checks',
  'blockers.override': 'override blockers',
  'deploys.approve': 'approve prod deploys',
  'api_tokens.manage': 'create API tokens',
  'reports.view': 'view reports',
  'audit.view': 'view the audit log',
  'users.view': 'view users',
  'users.manage': 'invite, change or deactivate users',
};

function failureCause(failure: AuthFailure, idleTimeoutMs: number): string {
  switch (failure) {
    case 'revoked':
      return 'You were signed out, either by you or by an admin in your workspace.';
    case 'expired':
      return 'Your session has ended.';
    case 'idle': {
      const minutes = Math.round(idleTimeoutMs / 60_000);
      const span = minutes % 60 === 0 ? `${minutes / 60} hours` : `${minutes} minutes`;
      return `You were signed out after ${span} without activity.`;
    }
    default:
      return 'You are not signed in.';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const roleLabel = (role: string) => role.replaceAll('_', ' ');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard:
 * - state-changing requests from a browser must come from an allowed origin (CSRF defence);
 * - every route requires a signed-in, active user unless marked @Public() or it is an operator
 *   console route (those have their own guard and cookie);
 * - a session still waiting for its TOTP code only reaches @AllowMfaPending() routes;
 * - the user's role must grant the route's @RequirePermission(); on a @ProjectRoute() that is the
 *   role in that project (ProjectAccessService), and a project the user is not in is "not found".
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(Authenticator) private readonly authenticator: Authenticator,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const flag = (key: string) => this.reflector.getAllAndOverride<boolean>(key, targets);

    if (!flag(SKIP_ORIGIN_CHECK)) this.checkOrigin(request);
    if (flag(IS_PUBLIC)) return true;
    // Operator console routes take only an operator session, checked by OperatorGuard. A customer
    // session is not looked at, so no workspace user (admin or not) can get through.
    if (flag(IS_OPERATOR_ROUTE)) return true;

    const result = await this.authenticator.authenticate(request);
    if ('failure' in result) {
      throw AppError.unauthenticated(
        failureCause(result.failure, this.config.idleTimeoutMs),
        'Sign in and try again.',
      );
    }
    const { user } = result;
    if (user.status !== 'active') {
      throw AppError.unauthenticated(
        user.status === 'disabled'
          ? 'Your account has been deactivated.'
          : 'Your invitation has not been accepted yet.',
        user.status === 'disabled'
          ? 'Ask an admin in your workspace to reactivate your account.'
          : 'Open the invitation link from your email to finish setting up your account.',
      );
    }
    if (result.mfaPending && !flag(ALLOW_MFA_PENDING)) {
      throw new AppError(
        401,
        'mfa_required',
        'You have not finished signing in.',
        'Enter the 6-digit code from your authenticator app.',
      );
    }
    request.mfaPending = result.mfaPending;
    const principal = {
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      role: user.role,
      projectScoped: user.projectScoped,
      sessionId: result.sessionId,
      request: requestContext(request),
    };
    request.principal = principal;

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(
      REQUIRED_PERMISSION,
      targets,
    );
    const projectParam = this.reflector.getAllAndOverride<string | undefined>(
      PROJECT_ROUTE,
      targets,
    );
    if (projectParam) {
      // A malformed ID is left to the controller's validation, which refuses it (400).
      const projectId = request.params?.[projectParam];
      if (!projectId || !UUID.test(projectId)) return true;
      const grant = await this.projectAccess.grant(principal, projectId);
      if (!grant) throw AppError.notFound('The project');
      if (permission && !grant.permissions.includes(permission)) {
        const least = leastProjectRoleWith(permission);
        throw AppError.forbidden(
          isProjectScoped(principal)
            ? `Your role in this project (${roleLabel(grant.role)}) cannot ${PERMISSION_LABELS[permission]}.`
            : `Your role (${roleLabel(grant.role)}) cannot ${PERMISSION_LABELS[permission]}.`,
          least
            ? `Ask an admin for the ${roleLabel(least)} role in this project.`
            : 'Ask an admin in your workspace to do this, or to change your role.',
        );
      }
      return true;
    }
    if (permission && !workspacePermissions(principal).includes(permission)) {
      throw AppError.forbidden(
        isProjectScoped(principal)
          ? `You have access to selected projects only, so you cannot ${PERMISSION_LABELS[permission]} outside them.`
          : `Your role (${roleLabel(user.role)}) cannot ${PERMISSION_LABELS[permission]}.`,
        isProjectScoped(principal)
          ? 'Ask an admin in your workspace to do this, or to give you access to all projects.'
          : 'Ask an admin in your workspace to do this, or to change your role.',
      );
    }
    return true;
  }

  /** Browsers always send Origin on cross-origin and on POST/PATCH/DELETE; CI clients send none. */
  private checkOrigin(request: AuthRequest): void {
    if (SAFE_METHODS.has((request.method ?? 'GET').toUpperCase())) return;
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || origin === '') return;
    if (this.config.allowedOrigins.includes(origin.replace(/\/+$/, ''))) return;
    throw AppError.forbidden(
      `Requests from ${origin} are not allowed.`,
      'Use the web app at its usual address. If this is your own deployment, add the origin to CORS_ORIGINS.',
    );
  }
}
