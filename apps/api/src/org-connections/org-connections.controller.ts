import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ORG_CONNECT_FLOW_COOKIE, parseCookies } from '../auth/cookies.js';
import { CurrentPrincipal, Public, RequirePermission } from '../auth/decorators.js';
import {
  type AuthReply,
  type AuthRequest,
  type Principal,
  requestContext,
} from '../auth/principal.js';
import { parse } from '../errors/validation.js';
import { redirectBrowser } from '../http/redirect.js';
import { stringFields } from '../http/request-input.js';
import { orgConnectionIdSchema, startOrgConnectionSchema } from './org-connections.schemas.js';
import {
  type OrgConnectionDto,
  type OrgDisconnectResult,
  OrgConnectionsService,
} from './org-connections.service.js';

/**
 * Salesforce orgs connected to the workspace. Everyone signed in can see them (projects point at
 * them); connecting, re-checking and disconnecting need `connections.manage`.
 */
@Controller('org-connections')
export class OrgConnectionsController {
  constructor(@Inject(OrgConnectionsService) private readonly orgs: OrgConnectionsService) {}

  @Get()
  async list(
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ connections: OrgConnectionDto[] }> {
    return { connections: await this.orgs.list(principal) };
  }

  /**
   * Starts connecting an org. Answers with the Salesforce URL to send the browser to (a full-page
   * navigation) and sets a cookie that ties the approval to this browser.
   */
  @Post('oauth/start')
  @HttpCode(200)
  @RequirePermission('connections.manage')
  async start(
    @CurrentPrincipal() principal: Principal,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<{ authorizeUrl: string; expiresAt: string }> {
    const started = await this.orgs.start(principal, parse(startOrgConnectionSchema, body ?? {}));
    reply.header('set-cookie', started.cookie);
    reply.header('cache-control', 'no-store');
    return { authorizeUrl: started.authorizeUrl, expiresAt: started.expiresAt };
  }

  /**
   * The callback URL registered in the Salesforce connected app. Salesforce redirects the browser
   * here; it always redirects on to the web app, with the result in the query string.
   */
  @Get('oauth/callback')
  @Public()
  async callback(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res() reply: AuthReply,
  ): Promise<void> {
    const binding = parseCookies(request.headers.cookie)[ORG_CONNECT_FLOW_COOKIE];
    const location = await this.orgs.callback(
      stringFields(query),
      binding,
      requestContext(request),
    );
    redirectBrowser(reply, location, { cookie: this.orgs.cookieCleared() });
  }

  @Get(':id')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<OrgConnectionDto> {
    return this.orgs.get(principal, parse(orgConnectionIdSchema, id));
  }

  /** Check the org again now. 202: the worker runs the check; read the connection for the result. */
  @Post(':id/check')
  @HttpCode(202)
  @RequirePermission('connections.manage')
  recheck(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<{ connection: OrgConnectionDto; check: 'queued' }> {
    return this.orgs.recheck(principal, parse(orgConnectionIdSchema, id));
  }

  /**
   * Disconnect: the app stops using the org at once. 202: the worker revokes the token at
   * Salesforce, then deletes it; an org that projects still use stays, as `disconnected`.
   */
  @Delete(':id')
  @HttpCode(202)
  @RequirePermission('connections.manage')
  disconnect(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<OrgDisconnectResult> {
    return this.orgs.disconnect(principal, parse(orgConnectionIdSchema, id));
  }
}
