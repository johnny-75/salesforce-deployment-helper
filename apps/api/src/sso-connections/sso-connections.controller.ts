import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { CurrentPrincipal, RequirePermission } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';
import { parse } from '../errors/validation.js';
import {
  connectionIdSchema,
  createSsoConnectionSchema,
  updateSsoConnectionSchema,
} from './sso-connections.schemas.js';
import { type SsoConnectionDto, SsoConnectionsService } from './sso-connections.service.js';

/** Workspace SSO settings. Admin only (users.manage), since they decide who can sign in. */
@Controller('sso-connections')
@RequirePermission('users.manage')
export class SsoConnectionsController {
  constructor(@Inject(SsoConnectionsService) private readonly connections: SsoConnectionsService) {}

  @Get()
  async list(
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ connections: SsoConnectionDto[] }> {
    return { connections: await this.connections.list(principal) };
  }

  @Post()
  @HttpCode(201)
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: unknown,
  ): Promise<SsoConnectionDto> {
    return this.connections.create(principal, parse(createSsoConnectionSchema, body));
  }

  @Patch(':id')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<SsoConnectionDto> {
    return this.connections.update(
      principal,
      parse(connectionIdSchema, id),
      parse(updateSsoConnectionSchema, body),
    );
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() principal: Principal, @Param('id') id: string): Promise<void> {
    await this.connections.remove(principal, parse(connectionIdSchema, id));
  }
}
