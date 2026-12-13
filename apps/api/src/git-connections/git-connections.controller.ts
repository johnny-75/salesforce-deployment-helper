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
import { GIT_INSTALL_FLOW_COOKIE, parseCookies } from '../auth/cookies.js';
import { CurrentPrincipal, Public, RequirePermission } from '../auth/decorators.js';
import {
  type AuthReply,
  type AuthRequest,
  type Principal,
  requestContext,
} from '../auth/principal.js';
import { parse } from '../errors/validation.js';
import {
  gitInstallationIdSchema,
  listRepoConnectionsSchema,
  startGitInstallSchema,
} from './git-connections.schemas.js';
import {
  type GitInstallationDto,
  GitConnectionsService,
  type RepoConnectionDto,
} from './git-connections.service.js';

function strings(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      if (typeof value === 'string') out[key] = value;
    }
  }
  return out;
}

/**
 * GitHub App installations. Everyone signed in can see them; installing and syncing need
 * `connections.manage`.
 */
@Controller('git-installations')
export class GitInstallationsController {
  constructor(@Inject(GitConnectionsService) private readonly git: GitConnectionsService) {}

  @Get()
  async list(
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ installations: GitInstallationDto[] }> {
    return { installations: await this.git.listInstallations(principal) };
  }

  /**
   * Starts installing the GitHub App. Answers with the GitHub URL to send the browser to (a
   * full-page navigation) and sets a cookie that ties the installation to this browser.
   */
  @Post('github/start')
  @HttpCode(200)
  @RequirePermission('connections.manage')
  async start(
    @CurrentPrincipal() principal: Principal,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<{ installUrl: string; expiresAt: string }> {
    const started = await this.git.start(principal, parse(startGitInstallSchema, body ?? {}));
    reply.header('set-cookie', started.cookie);
    reply.header('cache-control', 'no-store');
    return { installUrl: started.installUrl, expiresAt: started.expiresAt };
  }

  /**
   * The GitHub App's Callback URL. GitHub redirects the browser here after installing; it always
   * redirects on to the web app, with the result in the query string.
   */
  @Get('github/callback')
  @Public()
  async callback(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res() reply: AuthReply,
  ): Promise<void> {
    const binding = parseCookies(request.headers.cookie)[GIT_INSTALL_FLOW_COOKIE];
    const location = await this.git.callback(strings(query), binding, requestContext(request));
    reply
      .status(302)
      .header('set-cookie', this.git.cookieCleared())
      .header('location', location)
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .send();
  }

  @Get(':id')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<GitInstallationDto> {
    return this.git.getInstallation(principal, parse(gitInstallationIdSchema, id));
  }

  /** List the installation's repositories again now. 202: the worker runs the sync. */
  @Post(':id/sync')
  @HttpCode(202)
  @RequirePermission('connections.manage')
  sync(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<{ installation: GitInstallationDto; sync: 'queued' }> {
    return this.git.sync(principal, parse(gitInstallationIdSchema, id));
  }
}

/** Repositories the GitHub App can read. Projects pick from the selectable ones. */
@Controller('repo-connections')
export class RepoConnectionsController {
  constructor(@Inject(GitConnectionsService) private readonly git: GitConnectionsService) {}

  @Get()
  async list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: unknown,
  ): Promise<{ repositories: RepoConnectionDto[] }> {
    const filter = parse(listRepoConnectionsSchema, strings(query));
    return { repositories: await this.git.listRepositories(principal, filter) };
  }
}
