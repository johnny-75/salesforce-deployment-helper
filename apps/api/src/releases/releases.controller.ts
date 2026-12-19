import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { CurrentPrincipal, ProjectRoute, RequirePermission } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';
import { parse } from '../errors/validation.js';
import { projectIdSchema } from '../projects/projects.schemas.js';
import {
  createReleaseSchema,
  listComponentsSchema,
  listReleasesSchema,
  rebuildManifestSchema,
  releaseIdSchema,
} from './releases.schemas.js';
import { type ProdRetrievalDto, ProdRetrievalsService } from './prod-retrievals.service.js';
import {
  type ReleaseComponentDto,
  type ReleaseDetailDto,
  type ReleaseSummaryDto,
  ReleasesService,
} from './releases.service.js';

/**
 * Releases, in the projects the user can see (all of them, or those a limited user has a role in).
 * Building again needs `releases.create` in the release's project, checked by the service.
 */
@Controller('releases')
export class ReleasesController {
  constructor(
    @Inject(ReleasesService) private readonly releases: ReleasesService,
    @Inject(ProdRetrievalsService) private readonly retrievals: ProdRetrievalsService,
  ) {}

  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: unknown,
  ): Promise<{ releases: ReleaseSummaryDto[]; nextCursor: string | null }> {
    const { limit, cursor, ...filter } = parse(listReleasesSchema, query ?? {});
    return this.releases.list(principal, filter, { limit, cursor });
  }

  @Get(':id')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<ReleaseDetailDto> {
    return this.releases.get(principal, parse(releaseIdSchema, id));
  }

  @Get(':id/components')
  components(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Query() query: unknown,
  ): Promise<{ components: ReleaseComponentDto[]; nextCursor: string | null }> {
    return this.releases.components(
      principal,
      parse(releaseIdSchema, id),
      parse(listComponentsSchema, query ?? {}),
    );
  }

  /** 202: a new build is queued; an older one still running is dropped when it finishes. */
  @Post(':id/manifest')
  @HttpCode(202)
  rebuild(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ReleaseDetailDto> {
    return this.releases.rebuild(
      principal,
      parse(releaseIdSchema, id),
      parse(rebuildManifestSchema, body ?? {}),
    );
  }

  /**
   * 202: a retrieval of the components from production is queued (or the running one is
   * returned). Needs `checks.run` in the release's project, checked by the service.
   */
  @Post(':id/prod-retrievals')
  @HttpCode(202)
  retrieve(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
  ): Promise<ProdRetrievalDto> {
    return this.retrievals.start(principal, parse(releaseIdSchema, id));
  }
}

/** Creating a release is a project route: `releases.create` is checked in that project. */
@Controller('projects/:id/releases')
export class ProjectReleasesController {
  constructor(@Inject(ReleasesService) private readonly releases: ReleasesService) {}

  /** 202: the release is saved and its manifest build is queued. */
  @Post()
  @HttpCode(202)
  @ProjectRoute()
  @RequirePermission('releases.create')
  create(
    @CurrentPrincipal() principal: Principal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ReleaseDetailDto> {
    return this.releases.create(
      principal,
      parse(projectIdSchema, id),
      parse(createReleaseSchema, body ?? {}),
    );
  }
}
