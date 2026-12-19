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
  Put,
} from '@nestjs/common';
import { CurrentPrincipal, RequirePermission } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';
import { parse } from '../errors/validation.js';
import {
  inviteUserSchema,
  projectAccessSchema,
  updateUserSchema,
  userIdSchema,
} from './users.schemas.js';
import {
  type InvitationDto,
  type MeDto,
  type PasswordResetDto,
  type UserDto,
  UsersService,
} from './users.service.js';

@Controller('me')
export class MeController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  /** The signed-in user, their workspace and what their role lets them do. */
  @Get()
  me(@CurrentPrincipal() principal: Principal): Promise<MeDto> {
    return this.users.me(principal);
  }
}

@Controller('users')
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Get()
  @RequirePermission('users.view')
  async list(@CurrentPrincipal() principal: Principal): Promise<{ users: UserDto[] }> {
    return { users: await this.users.list(principal) };
  }

  @Post('invitations')
  @HttpCode(201)
  @RequirePermission('users.manage')
  invite(@CurrentPrincipal() principal: Principal, @Body() body: unknown): Promise<InvitationDto> {
    return this.users.invite(principal, parse(inviteUserSchema, body));
  }

  @Patch(':id')
  @RequirePermission('users.manage')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<UserDto> {
    return this.users.update(principal, parse(userIdSchema, id), parse(updateUserSchema, body));
  }

  /** "All projects" or "Selected projects" with a role in each; replaces the user's list. */
  @Put(':id/project-access')
  @RequirePermission('users.manage')
  setProjectAccess(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<UserDto> {
    return this.users.setProjectAccess(
      principal,
      parse(userIdSchema, id),
      parse(projectAccessSchema, body),
    );
  }

  /** Signs the user out of every browser; their next request is rejected. */
  @Post(':id/sign-out')
  @HttpCode(200)
  @RequirePermission('users.manage')
  signOut(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<{ revokedSessions: number }> {
    return this.users.signOut(principal, parse(userIdSchema, id));
  }

  /** Clears the user's authenticator enrolment (lost phone) and signs them out everywhere. */
  @Post(':id/mfa/reset')
  @HttpCode(200)
  @RequirePermission('users.manage')
  resetMfa(@CurrentPrincipal() principal: Principal, @Param('id') id: string): Promise<UserDto> {
    return this.users.resetMfa(principal, parse(userIdSchema, id));
  }

  /** Issues a one-time password reset link (1 hour) for the admin to pass on. */
  @Post(':id/password-reset')
  @HttpCode(201)
  @RequirePermission('users.manage')
  requestPasswordReset(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<PasswordResetDto> {
    return this.users.requestPasswordReset(principal, parse(userIdSchema, id));
  }

  /** Ends access for someone who left: no sign-in of any kind, every session ends. */
  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('users.manage')
  deactivate(@CurrentPrincipal() principal: Principal, @Param('id') id: string): Promise<UserDto> {
    return this.users.deactivate(principal, parse(userIdSchema, id));
  }

  /** Lets a deactivated user sign in again with their existing password, authenticator or SSO. */
  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermission('users.manage')
  reactivate(@CurrentPrincipal() principal: Principal, @Param('id') id: string): Promise<UserDto> {
    return this.users.reactivate(principal, parse(userIdSchema, id));
  }

  /** Cancels an invitation that was never accepted; the link stops working. */
  @Delete(':id/invitation')
  @HttpCode(204)
  @RequirePermission('users.manage')
  cancelInvitation(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<void> {
    return this.users.cancelInvitation(principal, parse(userIdSchema, id));
  }
}
