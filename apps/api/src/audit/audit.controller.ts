import { Controller, Get, Inject, Query, Res, StreamableFile } from '@nestjs/common';
import { CurrentPrincipal, RequirePermission } from '../auth/decorators.js';
import type { AuthReply, Principal } from '../auth/principal.js';
import { parse } from '../errors/validation.js';
import { type AuditPageDto, AuditLogService } from './audit-log.service.js';
import { auditExportSchema, auditListSchema } from './audit.schemas.js';

/** The workspace's audit log. Every role can read it (audit.view). */
@Controller('audit-events')
@RequirePermission('audit.view')
export class AuditController {
  constructor(@Inject(AuditLogService) private readonly log: AuditLogService) {}

  @Get()
  list(@CurrentPrincipal() principal: Principal, @Query() query: unknown): Promise<AuditPageDto> {
    const { limit, cursor, ...filter } = parse(auditListSchema, query);
    return this.log.list(principal, filter, { limit, cursor });
  }

  /** The actions that can appear in the log, with their display names, for filter pickers. */
  @Get('actions')
  actions(): { actions: { action: string; label: string }[] } {
    return { actions: this.log.actions() };
  }

  /** Every matching event as a CSV or JSON download, oldest first. */
  @Get('export')
  async export(
    @CurrentPrincipal() principal: Principal,
    @Query() query: unknown,
    @Res({ passthrough: true }) reply: AuthReply,
  ): Promise<StreamableFile> {
    const { format, ...filter } = parse(auditExportSchema, query);
    const file = await this.log.export(principal, filter, format);
    reply.header('x-audit-event-count', String(file.eventCount));
    reply.header('cache-control', 'no-store');
    return new StreamableFile(file.stream, {
      type: file.contentType,
      disposition: `attachment; filename="${file.filename}"`,
    });
  }
}
