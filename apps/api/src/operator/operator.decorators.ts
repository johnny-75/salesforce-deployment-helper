import {
  applyDecorators,
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import type { AuditRequest } from '@sfdh/db';
import { OperatorGuard } from './operator.guard.js';
import {
  IS_OPERATOR_ROUTE,
  OPERATOR_ALLOW_MFA_PENDING,
  OPERATOR_PUBLIC,
  type OperatorRequest,
} from './operator.metadata.js';

/**
 * An operator console controller: customer sessions are never accepted, and every route needs a
 * signed-in operator who has entered their authenticator code, unless marked otherwise below.
 */
export const OperatorController = (): ClassDecorator =>
  applyDecorators(SetMetadata(IS_OPERATOR_ROUTE, true), UseGuards(OperatorGuard));

/** An operator sign-in route that needs no operator session yet. */
export const OperatorPublic = (): MethodDecorator => SetMetadata(OPERATOR_PUBLIC, true);

/** Also accepts an operator session that has passed the password step but not the TOTP step. */
export const OperatorAllowMfaPending = (): MethodDecorator =>
  SetMetadata(OPERATOR_ALLOW_MFA_PENDING, true);

/** The signed-in operator a request acts as. */
export interface OperatorPrincipal {
  operatorId: string;
  email: string;
  name: string | null;
  sessionId: string;
  sessionExpiresAt: Date;
  request: AuditRequest;
}

export const CurrentOperator = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): OperatorPrincipal => {
    const operator = ctx.switchToHttp().getRequest<OperatorRequest>().operator;
    if (!operator) throw new Error('CurrentOperator used on a route without operator sign-in');
    return operator;
  },
);
