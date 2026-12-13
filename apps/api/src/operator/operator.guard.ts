import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { parseCookies } from '../auth/cookies.js';
import { type AuthRequest, requestContext } from '../auth/principal.js';
import { AppError } from '../errors/app-error.js';
import {
  OPERATOR_ALLOW_MFA_PENDING,
  OPERATOR_PUBLIC,
  type OperatorRequest,
} from './operator.metadata.js';
import { OPERATOR_SESSION_COOKIE, OperatorSessionService } from './operator-session.service.js';

const CAUSES = {
  none: 'You are not signed in to the operator console.',
  unknown: 'You are not signed in to the operator console.',
  revoked: 'You signed out of the operator console.',
  expired: 'Your operator session has ended (sessions last at most 12 hours).',
  idle: 'You were signed out of the operator console after 1 hour without activity.',
  disabled: 'Your operator account has been disabled.',
} as const;

/**
 * Guards every operator console route. Only the `sfdh_operator_session` cookie counts: a customer
 * session (any role, including admin) or the development user header is never accepted here.
 * The customer AuthGuard has already checked the request's Origin.
 */
@Injectable()
export class OperatorGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(OperatorSessionService) private readonly sessions: OperatorSessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const flag = (key: string) => this.reflector.getAllAndOverride<boolean>(key, targets);
    if (flag(OPERATOR_PUBLIC)) return true;

    const request = context.switchToHttp().getRequest<AuthRequest & OperatorRequest>();
    const token = parseCookies(request.headers.cookie)[OPERATOR_SESSION_COOKIE];
    const result = token
      ? await this.sessions.check(token)
      : ({ ok: false, reason: 'none' } as const);
    if (!result.ok) {
      throw new AppError(
        401,
        'operator_unauthenticated',
        CAUSES[result.reason],
        result.reason === 'disabled'
          ? 'Ask another operator to re-enable you with sfdh-db create-operator --reset.'
          : 'Sign in to the operator console at /operator and try again.',
      );
    }
    const { session } = result;
    if (session.mfaPending && !flag(OPERATOR_ALLOW_MFA_PENDING)) {
      throw new AppError(
        401,
        'mfa_required',
        'You have not finished signing in to the operator console.',
        'Enter the 6-digit code from your authenticator app.',
      );
    }
    request.operator = {
      operatorId: session.operatorId,
      email: session.email,
      name: session.name,
      sessionId: session.sessionId,
      sessionExpiresAt: session.expiresAt,
      request: requestContext(request),
    };
    return true;
  }
}
