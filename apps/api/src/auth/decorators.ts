import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '@sfdh/types';
import type { AuthRequest, Principal } from './principal.js';

export const IS_PUBLIC = 'sfdh:public';
export const REQUIRED_PERMISSION = 'sfdh:permission';
export const ALLOW_MFA_PENDING = 'sfdh:allow-mfa-pending';
export const SKIP_ORIGIN_CHECK = 'sfdh:skip-origin-check';
export const PROJECT_ROUTE = 'sfdh:project-route';

/** The route needs no sign-in (health checks and the sign-in endpoints themselves). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

/** The route also accepts a session that has passed the password step but not the TOTP step. */
export const AllowMfaPending = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_MFA_PENDING, true);

/**
 * The route is posted to by another site by design (the SAML assertion consumer), so the
 * Origin allow-list does not apply. It must not rely on cookies for anything but a binding check.
 */
export const SkipOriginCheck = (): MethodDecorator & ClassDecorator =>
  SetMetadata(SKIP_ORIGIN_CHECK, true);

/** The signed-in user's role must grant this permission (RBAC matrix in @sfdh/types). */
export const RequirePermission = (permission: Permission): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_PERMISSION, permission);

/**
 * The route acts on one project, whose ID is the `param` route parameter. The auth guard resolves
 * the user's access to it: a user limited to other projects gets 404 (so names stay private), and
 * `@RequirePermission()` is checked against their role in this project.
 */
export const ProjectRoute = (param = 'id'): MethodDecorator & ClassDecorator =>
  SetMetadata(PROJECT_ROUTE, param);

/** Injects the signed-in user. Only valid on routes behind the auth guard. */
export const CurrentPrincipal = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Principal => {
    const principal = ctx.switchToHttp().getRequest<AuthRequest>().principal;
    if (!principal) {
      throw new Error('CurrentPrincipal used on a route without authentication');
    }
    return principal;
  },
);
