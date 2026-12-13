import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { type AuthReply, type AuthRequest, requestContext } from '../auth/principal.js';
import { parse } from '../errors/validation.js';
import {
  CurrentOperator,
  OperatorAllowMfaPending,
  OperatorController,
  type OperatorPrincipal,
  OperatorPublic,
} from './operator.decorators.js';
import {
  createWorkspaceSchema,
  operatorAuditQuerySchema,
  operatorLoginSchema,
  operatorMfaSchema,
  operatorSetupCheckSchema,
  operatorSetupSchema,
  recoveryInviteAdminSchema,
  recoveryPasswordResetSchema,
  workspaceIdSchema,
} from './operator.schemas.js';
import { type OperatorAuditPage, OperatorAuditService } from './operator-audit.service.js';
import {
  OperatorAuthService,
  type OperatorMe,
  type OperatorSetupLink,
  type OperatorSignIn,
  type OperatorSignInResult,
} from './operator-auth.service.js';
import { OperatorSessionService } from './operator-session.service.js';
import {
  type CreatedWorkspaceDto,
  type OperatorInvitationDto,
  type RecoveryAdminDto,
  type RecoveryInvitationDto,
  type RecoveryPasswordResetDto,
  type WorkspaceSummaryDto,
  WorkspacesService,
} from './workspaces.service.js';

/** Operator sign-in: password, then always an authenticator code. Own cookie, own sessions. */
@Controller('operator/auth')
@OperatorController()
export class OperatorAuthController {
  constructor(
    @Inject(OperatorAuthService) private readonly auth: OperatorAuthService,
    @Inject(OperatorSessionService) private readonly sessions: OperatorSessionService,
  ) {}

  /** Opens a setup link printed by `sfdh-db create-operator`. */
  @Post('setup/check')
  @HttpCode(200)
  @OperatorPublic()
  checkSetup(@Body() body: unknown): Promise<OperatorSetupLink> {
    return this.auth.checkSetup(parse(operatorSetupCheckSchema, body).token);
  }

  /** Chooses the first password; continues with authenticator enrolment. */
  @Post('setup')
  @HttpCode(200)
  @OperatorPublic()
  async setup(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<OperatorSignInResult> {
    const signIn = await this.auth.completeSetup(
      parse(operatorSetupSchema, body),
      requestContext(request),
    );
    return this.withSession(reply, signIn);
  }

  @Post('login')
  @HttpCode(200)
  @OperatorPublic()
  async login(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<OperatorSignInResult> {
    const signIn = await this.auth.login(parse(operatorLoginSchema, body), requestContext(request));
    return this.withSession(reply, signIn);
  }

  @Post('mfa/verify')
  @HttpCode(200)
  @OperatorAllowMfaPending()
  async verifyMfa(
    @CurrentOperator() operator: OperatorPrincipal,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<OperatorSignInResult> {
    const { code } = parse(operatorMfaSchema, body);
    const signIn = await this.auth.verifyMfa(operator, code, operator.request);
    return this.withSession(reply, signIn);
  }

  @Post('logout')
  @HttpCode(204)
  @OperatorAllowMfaPending()
  async logout(
    @CurrentOperator() operator: OperatorPrincipal,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<void> {
    await this.auth.logout(operator);
    reply.header('set-cookie', this.sessions.clearedCookie());
  }

  private withSession(reply: AuthReply, signIn: OperatorSignIn): OperatorSignInResult {
    if (signIn.session) reply.header('set-cookie', this.sessions.cookie(signIn.session));
    return signIn.result;
  }
}

@Controller('operator')
@OperatorController()
export class OperatorConsoleController {
  constructor(
    @Inject(OperatorAuthService) private readonly auth: OperatorAuthService,
    @Inject(WorkspacesService) private readonly workspaces: WorkspacesService,
    @Inject(OperatorAuditService) private readonly audit: OperatorAuditService,
  ) {}

  @Get('me')
  me(@CurrentOperator() operator: OperatorPrincipal): OperatorMe {
    return this.auth.me(operator);
  }

  @Get('workspaces')
  async list(): Promise<{ workspaces: WorkspaceSummaryDto[] }> {
    return { workspaces: await this.workspaces.list() };
  }

  /** Creates a workspace and invites its first admin. */
  @Post('workspaces')
  @HttpCode(201)
  create(
    @CurrentOperator() operator: OperatorPrincipal,
    @Body() body: unknown,
  ): Promise<CreatedWorkspaceDto> {
    return this.workspaces.create(operator, parse(createWorkspaceSchema, body));
  }

  /** A new invitation link for the first admin, until they accept. The old one stops working. */
  @Post('workspaces/:id/invitation')
  @HttpCode(201)
  resendInvitation(
    @CurrentOperator() operator: OperatorPrincipal,
    @Param('id') id: string,
  ): Promise<OperatorInvitationDto> {
    return this.workspaces.resendInvitation(operator, parse(workspaceIdSchema, id));
  }

  /** Emergency admin recovery: the workspace's admins, to choose whom to recover. */
  @Get('workspaces/:id/recovery/admins')
  async recoveryAdmins(@Param('id') id: string): Promise<{ admins: RecoveryAdminDto[] }> {
    return { admins: await this.workspaces.recoveryAdmins(parse(workspaceIdSchema, id)) };
  }

  /** Emergency admin recovery: a password reset link with MFA cleared for an existing admin. */
  @Post('workspaces/:id/recovery/password-reset')
  @HttpCode(201)
  recoveryPasswordReset(
    @CurrentOperator() operator: OperatorPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<RecoveryPasswordResetDto> {
    return this.workspaces.recoveryPasswordReset(
      operator,
      parse(workspaceIdSchema, id),
      parse(recoveryPasswordResetSchema, body),
    );
  }

  /** Emergency admin recovery: invite a replacement admin. */
  @Post('workspaces/:id/recovery/admin-invitation')
  @HttpCode(201)
  recoveryInviteAdmin(
    @CurrentOperator() operator: OperatorPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<RecoveryInvitationDto> {
    return this.workspaces.recoveryInviteAdmin(
      operator,
      parse(workspaceIdSchema, id),
      parse(recoveryInviteAdminSchema, body),
    );
  }

  /** The operator audit log, newest first. */
  @Get('audit-events')
  auditEvents(@Query() query: unknown): Promise<OperatorAuditPage> {
    return this.audit.list(parse(operatorAuditQuerySchema, query));
  }
}
