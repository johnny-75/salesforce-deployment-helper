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
import { AppError } from '../errors/app-error.js';
import { parse } from '../errors/validation.js';
import {
  acceptInvitationSchema,
  discoverSchema,
  loginSchema,
  mfaVerifySchema,
  passwordResetCheckSchema,
  passwordResetCompleteSchema,
  regenerateRecoveryCodesSchema,
  safeReturnTo,
  ssoStartSchema,
} from './auth.schemas.js';
import { parseCookies, SESSION_COOKIE, SSO_FLOW_COOKIE } from './cookies.js';
import { AllowMfaPending, CurrentPrincipal, Public, SkipOriginCheck } from './decorators.js';
import {
  type InvitationResult,
  LoginService,
  type SignIn,
  type SignInResult,
} from './login.service.js';
import {
  type PasswordResetDone,
  type PasswordResetLink,
  PasswordResetService,
} from './password-reset.service.js';
import { type AuthReply, type AuthRequest, type Principal, requestContext } from './principal.js';
import { SessionService } from './session.service.js';
import { type SsoComplete, type SsoDiscovery, SsoError, SsoService } from './sso.service.js';

function strings(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      if (typeof value === 'string') out[key] = value;
    }
  }
  return out;
}

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(LoginService) private readonly login: LoginService,
    @Inject(SsoService) private readonly sso: SsoService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(PasswordResetService) private readonly passwordReset: PasswordResetService,
  ) {}

  /** Email sign-in, step 1. Always followed by POST /auth/mfa/verify. */
  @Post('login')
  @HttpCode(200)
  @Public()
  async signIn(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<SignInResult> {
    const signIn = await this.login.login(parse(loginSchema, body), requestContext(request));
    return this.withSession(reply, signIn);
  }

  /**
   * Email sign-in, step 2: the TOTP code or a recovery code. Confirming enrolment the first time
   * returns the user's recovery codes, once.
   */
  @Post('mfa/verify')
  @HttpCode(200)
  @AllowMfaPending()
  async verifyMfa(
    @CurrentPrincipal() principal: Principal,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<SignInResult> {
    const input = parse(mfaVerifySchema, body);
    const signIn = await this.login.verifyMfa(principal, input, requestContext(request));
    return this.withSession(reply, signIn);
  }

  /** New recovery codes for the signed-in user (password + TOTP); earlier codes stop working. */
  @Post('mfa/recovery-codes')
  @HttpCode(201)
  regenerateRecoveryCodes(
    @CurrentPrincipal() principal: Principal,
    @Body() body: unknown,
    @Req() request: AuthRequest,
  ): Promise<{ recoveryCodes: string[] }> {
    return this.login.regenerateRecoveryCodes(
      principal,
      parse(regenerateRecoveryCodesSchema, body),
      requestContext(request),
    );
  }

  /** Ends the current session. Safe to call when already signed out. */
  @Post('logout')
  @HttpCode(204)
  @Public()
  async logout(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<void> {
    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    if (token) await this.login.logout(token, requestContext(request));
    reply.header('set-cookie', this.sessions.clearedCookie());
  }

  /** Activates an invited user, with a password (then MFA enrolment) or for SSO-only sign-in. */
  @Post('invitations/accept')
  @HttpCode(200)
  @Public()
  async acceptInvitation(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<InvitationResult> {
    const signIn = await this.login.acceptInvitation(
      parse(acceptInvitationSchema, body),
      requestContext(request),
    );
    return this.withSession(reply, signIn);
  }

  /** Opens a password reset link: who it is for, and whether an MFA code is needed. */
  @Post('password-reset/check')
  @HttpCode(200)
  @Public()
  checkPasswordReset(@Body() body: unknown): Promise<PasswordResetLink> {
    return this.passwordReset.check(parse(passwordResetCheckSchema, body).token);
  }

  /** Sets a new password from a reset link. Ends every session; the user then signs in again. */
  @Post('password-reset/complete')
  @HttpCode(200)
  @Public()
  completePasswordReset(
    @Body() body: unknown,
    @Req() request: AuthRequest,
  ): Promise<PasswordResetDone> {
    return this.passwordReset.complete(
      parse(passwordResetCompleteSchema, body),
      requestContext(request),
    );
  }

  /** Tells the login page whether this email's domain signs in through SSO. */
  @Post('sso/discover')
  @HttpCode(200)
  @Public()
  discover(@Body() body: unknown): Promise<SsoDiscovery> {
    return this.sso.discover(parse(discoverSchema, body).email);
  }

  /** Browser navigation: redirects to the workspace's identity provider. */
  @Get('sso/start')
  @Public()
  async start(@Query() query: unknown, @Res() reply: AuthReply): Promise<void> {
    try {
      const input = parse(ssoStartSchema, query);
      const started = await this.sso.start({
        ...(input.email && { email: input.email }),
        ...(input.workspace && { workspace: input.workspace }),
        returnTo: safeReturnTo(input.returnTo),
      });
      reply.header('set-cookie', started.flowCookie);
      this.redirect(reply, started.redirectUrl);
    } catch (err) {
      this.fail(reply, err);
    }
  }

  /** The OIDC redirect URI registered with every OIDC identity provider. */
  @Get('sso/oidc/callback')
  @Public()
  async oidcCallback(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res() reply: AuthReply,
  ): Promise<void> {
    try {
      const binding = parseCookies(request.headers.cookie)[SSO_FLOW_COOKIE];
      this.complete(
        reply,
        await this.sso.oidcCallback(strings(query), binding, requestContext(request)),
      );
    } catch (err) {
      this.fail(reply, err);
    }
  }

  /** The SAML assertion consumer service (HTTP-POST binding). */
  @Post('sso/saml/:connectionId/acs')
  @Public()
  @SkipOriginCheck()
  async samlAcs(
    @Param('connectionId') connectionId: string,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res() reply: AuthReply,
  ): Promise<void> {
    try {
      const binding = parseCookies(request.headers.cookie)[SSO_FLOW_COOKIE];
      this.complete(
        reply,
        await this.sso.samlAcs(connectionId, strings(body), binding, requestContext(request)),
      );
    } catch (err) {
      this.fail(reply, err);
    }
  }

  /** SAML service provider metadata, for the IdP admin to import. */
  @Get('sso/saml/:connectionId/metadata')
  @Public()
  async samlMetadata(
    @Param('connectionId') connectionId: string,
    @Res() reply: AuthReply,
  ): Promise<void> {
    const xml = await this.sso.samlMetadata(connectionId);
    if (!xml) throw AppError.notFound('The SAML connection');
    reply.status(200).header('content-type', 'application/samlmetadata+xml').send(xml);
  }

  private withSession<R>(reply: AuthReply, signIn: SignIn<R>): R {
    if (signIn.session) reply.header('set-cookie', this.sessions.cookie(signIn.session));
    return signIn.result;
  }

  private complete(reply: AuthReply, done: SsoComplete): void {
    reply.header('set-cookie', [this.sessions.cookie(done.session), this.sso.flowCookieCleared()]);
    this.redirect(reply, done.redirectUrl);
  }

  /** SSO happens in full-page navigations, so problems go back to the login page, not as JSON. */
  private fail(reply: AuthReply, err: unknown): void {
    let error: SsoError;
    if (err instanceof SsoError) {
      error = err;
    } else if (err instanceof AppError) {
      error = new SsoError(err.code, err.cause, err.fix);
    } else {
      throw err;
    }
    reply.header('set-cookie', this.sso.flowCookieCleared());
    this.redirect(reply, this.sso.errorRedirect(error));
  }

  private redirect(reply: AuthReply, url: string): void {
    reply.status(302).header('location', url).header('cache-control', 'no-store').send();
  }
}
