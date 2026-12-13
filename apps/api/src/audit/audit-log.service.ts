import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import { type AuditEvent, Database, type Prisma } from '@sfdh/db';
import { AUDIT_ACTIONS, type AuditAction, type AuditActorType, isAuditAction } from '@sfdh/types';
import type { Principal } from '../auth/principal.js';
import { AppError } from '../errors/app-error.js';
import type { AuditFilter } from './audit.schemas.js';
import { AuditService, originOf } from './audit.service.js';

/** The most events one export may hold; beyond this, narrow the filters. */
export const AUDIT_EXPORT_MAX = 100_000;
const EXPORT_BATCH = 1_000;

/** An audit event as the API returns it. */
export interface AuditEventDto {
  id: string;
  occurredAt: string;
  action: string;
  /** Plain-language name of the action, for display. */
  actionLabel: string;
  actor: { type: AuditActorType; id: string | null; email: string | null };
  target: { type: string; id: string | null; label: string | null } | null;
  before: unknown;
  after: unknown;
  metadata: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

export interface AuditPageDto {
  events: AuditEventDto[];
  /** Pass as `cursor` to get the next (older) page; null on the last page. */
  nextCursor: string | null;
}

export function toAuditEventDto(event: AuditEvent): AuditEventDto {
  return {
    id: event.id,
    occurredAt: event.occurredAt.toISOString(),
    action: event.action,
    actionLabel: isAuditAction(event.action) ? AUDIT_ACTIONS[event.action] : event.action,
    actor: { type: event.actorType, id: event.actorId, email: event.actorEmail },
    target: event.targetType
      ? { type: event.targetType, id: event.targetId, label: event.targetLabel }
      : null,
    before: event.before,
    after: event.after,
    metadata: event.metadata,
    ip: event.ip,
    userAgent: event.userAgent,
    requestId: event.requestId,
  };
}

function where(filter: AuditFilter): Prisma.AuditEventWhereInput {
  return {
    ...(filter.action && { action: { in: filter.action } }),
    ...(filter.actorType && { actorType: filter.actorType }),
    ...(filter.actorId && { actorId: filter.actorId }),
    ...(filter.actorEmail && {
      actorEmail: { contains: filter.actorEmail, mode: 'insensitive' as const },
    }),
    ...(filter.targetType && { targetType: filter.targetType }),
    ...(filter.targetId && { targetId: filter.targetId }),
    ...((filter.from || filter.to) && {
      occurredAt: {
        ...(filter.from && { gte: filter.from }),
        ...(filter.to && { lt: filter.to }),
      },
    }),
  };
}

interface Position {
  at: Date;
  id: string;
}

function encodeCursor(event: AuditEvent): string {
  return Buffer.from(`${event.occurredAt.toISOString()}|${event.id}`).toString('base64url');
}

function decodeCursor(cursor: string): Position {
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const date = new Date(at ?? '');
  if (!id || Number.isNaN(date.getTime()) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw AppError.badRequest(
      'The cursor is not valid.',
      'Use the nextCursor value from the previous page exactly as returned, or start again without a cursor.',
    );
  }
  return { at: date, id };
}

/** Events strictly after (`asc`) or before (`desc`) a position, in that order. */
function beyond(position: Position, direction: 'asc' | 'desc'): Prisma.AuditEventWhereInput {
  const op = direction === 'asc' ? 'gt' : 'lt';
  return {
    OR: [
      { occurredAt: { [op]: position.at } },
      { occurredAt: position.at, id: { [op]: position.id } },
    ],
  };
}

const CSV_COLUMNS = [
  'occurredAt',
  'action',
  'actionLabel',
  'actorType',
  'actorId',
  'actorEmail',
  'targetType',
  'targetId',
  'targetLabel',
  'before',
  'after',
  'metadata',
  'ip',
  'userAgent',
  'requestId',
  'id',
] as const;

/**
 * One CSV cell. Quotes when needed, and defuses spreadsheet formulas: a cell starting with
 * = + - @ or a control character gets a leading apostrophe, so opening the file in Excel cannot
 * run anything an attacker typed into, say, a connection name.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function csvRow(dto: AuditEventDto): string {
  const flat: Record<(typeof CSV_COLUMNS)[number], unknown> = {
    occurredAt: dto.occurredAt,
    action: dto.action,
    actionLabel: dto.actionLabel,
    actorType: dto.actor.type,
    actorId: dto.actor.id,
    actorEmail: dto.actor.email,
    targetType: dto.target?.type,
    targetId: dto.target?.id,
    targetLabel: dto.target?.label,
    before: dto.before,
    after: dto.after,
    metadata: dto.metadata,
    ip: dto.ip,
    userAgent: dto.userAgent,
    requestId: dto.requestId,
    id: dto.id,
  };
  return CSV_COLUMNS.map((column) => csvCell(flat[column])).join(',');
}

export interface AuditExportFile {
  stream: Readable;
  filename: string;
  contentType: string;
  eventCount: number;
}

@Injectable()
export class AuditLogService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  actions(): { action: AuditAction; label: string }[] {
    return (Object.entries(AUDIT_ACTIONS) as [AuditAction, string][]).map(([action, label]) => ({
      action,
      label,
    }));
  }

  /** Newest first, one page at a time. */
  async list(
    principal: Principal,
    filter: AuditFilter,
    page: { limit: number; cursor?: string | undefined },
  ): Promise<AuditPageDto> {
    const conditions: Prisma.AuditEventWhereInput[] = [where(filter)];
    if (page.cursor) conditions.push(beyond(decodeCursor(page.cursor), 'desc'));
    const rows = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { AND: conditions },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: page.limit + 1,
      }),
    );
    const events = rows.slice(0, page.limit);
    const last = events.at(-1);
    return {
      events: events.map(toAuditEventDto),
      nextCursor: rows.length > page.limit && last ? encodeCursor(last) : null,
    };
  }

  /**
   * Every matching event, oldest first, as CSV or a JSON array. The export is itself recorded
   * (who exported what), and that record is written before the file is sent.
   */
  async export(
    principal: Principal,
    filter: AuditFilter,
    format: 'csv' | 'json',
  ): Promise<AuditExportFile> {
    const base = where(filter);
    const eventCount = await this.db.withTenant(principal.tenantId, async (tx) => {
      const count = await tx.auditEvent.count({ where: base });
      if (count > AUDIT_EXPORT_MAX) {
        throw AppError.badRequest(
          `The export would hold ${count.toLocaleString('en')} events; the most one export can hold is ${AUDIT_EXPORT_MAX.toLocaleString('en')}.`,
          'Narrow the filters, for example a shorter date range with from and to, and export in parts.',
        );
      }
      await this.audit.record(tx, {
        ...originOf(principal),
        action: 'audit_log.exported',
        metadata: { format, eventCount: count, filters: filter },
      });
      return count;
    });

    const pages = this.pages(principal.tenantId, base);
    const stream = Readable.from(format === 'csv' ? csvLines(pages) : jsonLines(pages), {
      objectMode: false,
    });
    const stamp = new Date()
      .toISOString()
      .replaceAll(':', '')
      .replace(/\.\d+Z$/, 'Z');
    return {
      stream,
      filename: `audit-log-${stamp}.${format}`,
      contentType: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      eventCount,
    };
  }

  /** Reads in batches, each in its own short transaction, so a large export never holds one open. */
  private async *pages(
    tenantId: string,
    base: Prisma.AuditEventWhereInput,
  ): AsyncGenerator<AuditEventDto[]> {
    let after: Position | null = null;
    let sent = 0;
    while (sent < AUDIT_EXPORT_MAX) {
      const conditions: Prisma.AuditEventWhereInput[] = [base];
      if (after) conditions.push(beyond(after, 'asc'));
      const rows: AuditEvent[] = await this.db.withTenant(tenantId, (tx) =>
        tx.auditEvent.findMany({
          where: { AND: conditions },
          orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
          take: Math.min(EXPORT_BATCH, AUDIT_EXPORT_MAX - sent),
        }),
      );
      if (rows.length === 0) return;
      yield rows.map(toAuditEventDto);
      sent += rows.length;
      const last = rows[rows.length - 1] as AuditEvent;
      after = { at: last.occurredAt, id: last.id };
      if (rows.length < EXPORT_BATCH) return;
    }
  }
}

async function* csvLines(pages: AsyncIterable<AuditEventDto[]>): AsyncGenerator<string> {
  // A byte-order mark, so Excel opens the file as UTF-8.
  yield `\uFEFF${CSV_COLUMNS.join(',')}\r\n`;
  for await (const page of pages) {
    yield page.map((dto) => `${csvRow(dto)}\r\n`).join('');
  }
}

async function* jsonLines(pages: AsyncIterable<AuditEventDto[]>): AsyncGenerator<string> {
  yield '[';
  let first = true;
  for await (const page of pages) {
    const chunk = page.map((dto) => JSON.stringify(dto)).join(',\n');
    yield `${first ? '\n' : ',\n'}${chunk}`;
    first = false;
  }
  yield '\n]\n';
}
