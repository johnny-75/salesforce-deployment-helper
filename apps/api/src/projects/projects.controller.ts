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
import { CurrentPrincipal, ProjectRoute, RequirePermission } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';
import { parse } from '../errors/validation.js';
import {
  createProjectDraftSchema,
  projectDraftIdSchema,
  projectIdSchema,
  updateProjectDraftSchema,
  updateProjectSchema,
} from './projects.schemas.js';
import {
  type ProjectAccessUserDto,
  type ProjectDraftDto,
  type ProjectDto,
  ProjectsService,
} from './projects.service.js';

/**
 * Projects. Everyone signed in can read the projects they have access to (all of them, unless an
 * admin limited them to selected projects); changing settings needs `projects.manage` there.
 */
@Controller('projects')
export class ProjectsController {
  constructor(@Inject(ProjectsService) private readonly projects: ProjectsService) {}

  @Get()
  async list(@CurrentPrincipal() principal: Principal): Promise<{ projects: ProjectDto[] }> {
    return { projects: await this.projects.list(principal) };
  }

  @Get(':id')
  @ProjectRoute()
  get(@CurrentPrincipal() principal: Principal, @Param('id') id: string): Promise<ProjectDto> {
    return this.projects.get(principal, parse(projectIdSchema, id));
  }

  /** Who can work in the project, and whether through their workspace role or a project role. */
  @Get(':id/access')
  @ProjectRoute()
  @RequirePermission('users.view')
  access(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<{ users: ProjectAccessUserDto[] }> {
    return this.projects.access(principal, parse(projectIdSchema, id));
  }

  @Patch(':id')
  @ProjectRoute()
  @RequirePermission('projects.manage')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ProjectDto> {
    return this.projects.update(
      principal,
      parse(projectIdSchema, id),
      parse(updateProjectSchema, body ?? {}),
    );
  }
}

/**
 * The New project wizard. Its progress is kept on the server as a draft owned by the user, for
 * 24 hours after the last change. Finishing it creates the project.
 */
@Controller('project-drafts')
@RequirePermission('projects.manage')
export class ProjectDraftsController {
  constructor(@Inject(ProjectsService) private readonly projects: ProjectsService) {}

  @Post()
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() body: unknown,
  ): Promise<ProjectDraftDto> {
    return this.projects.createDraft(principal, parse(createProjectDraftSchema, body ?? {}));
  }

  @Get()
  async list(@CurrentPrincipal() principal: Principal): Promise<{ drafts: ProjectDraftDto[] }> {
    return { drafts: await this.projects.listDrafts(principal) };
  }

  @Get(':id')
  @ProjectRoute()
  get(@CurrentPrincipal() principal: Principal, @Param('id') id: string): Promise<ProjectDraftDto> {
    return this.projects.getDraft(principal, parse(projectDraftIdSchema, id));
  }

  @Patch(':id')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ProjectDraftDto> {
    return this.projects.updateDraft(
      principal,
      parse(projectDraftIdSchema, id),
      parse(updateProjectDraftSchema, body ?? {}),
    );
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() principal: Principal, @Param('id') id: string): Promise<void> {
    await this.projects.deleteDraft(principal, parse(projectDraftIdSchema, id));
  }

  /** Creates the project from the wizard. 201 with the project; the draft is gone. */
  @Post(':id/finish')
  finish(@CurrentPrincipal() principal: Principal, @Param('id') id: string): Promise<ProjectDto> {
    return this.projects.finishDraft(principal, parse(projectDraftIdSchema, id));
  }
}
