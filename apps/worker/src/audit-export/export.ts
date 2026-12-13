import { type AuditEvent, type Database, Prisma } from '@sfdh/db';
import { type ChainProblem, chainHash, GENESIS_HASH, sha256Hex, verifyChain } from './chain.js';
import type { AuditStore } from './store.js';

/** A tenant that missed exports (worker down) catches up at most this many days per run. */
export const MAX_DAYS_PER_RUN = 31;
const READ_BATCH = 2_000;

/** YYYY-MM-DD of a date in UTC. */
export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return utcDay(date);
}

export function exportKeys(
  tenantId: string,
  day: string,
): { objectKey: string; manifestKey: string } {
  const [year, month] = day.split('-');
  const base = `audit-log/${tenantId}/${year}/${month}/${day}`;
  return { objectKey: `${base}.ndjson`, manifestKey: `${base}.manifest.json` };
}

/**
 * One event as one line. Fixed key order, and Postgres returns jsonb with sorted keys, so the
 * same events always give the same bytes and the same hash.
 */
export function eventLine(event: AuditEvent): string {
  return JSON.stringify({
    id: event.id,
    tenantId: event.tenantId,
    occurredAt: event.occurredAt.toISOString(),
    action: event.action,
    actorType: event.actorType,
    actorId: event.actorId,
    actorEmail: event.actorEmail,
    targetType: event.targetType,
    targetId: event.targetId,
    targetLabel: event.targetLabel,
    before: event.before,
    after: event.after,
    metadata: event.metadata,
    ip: event.ip,
    userAgent: event.userAgent,
    requestId: event.requestId,
  });
}

export interface DayExport {
  tenantId: string;
  day: string;
  eventCount: number;
  sha256: string;
  chainHash: string;
  objectKey: string;
}

export class AuditExporter {
  constructor(
    private readonly db: Database,
    private readonly store: AuditStore,
    private readonly log: (message: string) => void = () => {},
  ) {}

  /**
   * Exports every finished UTC day that has not been exported yet, for every tenant, in day
   * order (the chain needs it). Safe to run again: exported days are skipped.
   */
  async run(now: Date = new Date(), only?: { tenantIds: string[] }): Promise<DayExport[]> {
    await this.store.assertReady();
    const yesterday = addDays(utcDay(now), -1);
    const done: DayExport[] = [];
    const tenants = (await this.db.listTenantsForJobs()).filter(
      (t) => !only || only.tenantIds.includes(t.tenantId),
    );
    for (const tenant of tenants) {
      const last = await this.db.withTenant(tenant.tenantId, (tx) =>
        tx.auditExport.findFirst({ orderBy: { day: 'desc' } }),
      );
      let day = last ? addDays(utcDay(last.day), 1) : utcDay(tenant.createdAt);
      for (let n = 0; n < MAX_DAYS_PER_RUN && day <= yesterday; n++, day = addDays(day, 1)) {
        done.push(await this.exportDay(tenant.tenantId, day, last?.chainHash ?? null, done));
      }
    }
    return done;
  }

  private async exportDay(
    tenantId: string,
    day: string,
    lastChainHash: string | null,
    doneThisRun: DayExport[],
  ): Promise<DayExport> {
    const previous = doneThisRun.filter((d) => d.tenantId === tenantId).at(-1);
    const prevChainHash = previous?.chainHash ?? lastChainHash ?? GENESIS_HASH;

    const lines: string[] = [];
    let firstEventId: string | null = null;
    let lastEventId: string | null = null;
    const start = new Date(`${day}T00:00:00Z`);
    const end = new Date(`${addDays(day, 1)}T00:00:00Z`);
    let after: { at: Date; id: string } | null = null;
    for (;;) {
      const cursor: { at: Date; id: string } | null = after;
      const rows: AuditEvent[] = await this.db.withTenant(tenantId, (tx) =>
        tx.auditEvent.findMany({
          where: {
            occurredAt: { gte: start, lt: end },
            ...(cursor && {
              OR: [
                { occurredAt: { gt: cursor.at } },
                { occurredAt: cursor.at, id: { gt: cursor.id } },
              ],
            }),
          },
          orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
          take: READ_BATCH,
        }),
      );
      for (const row of rows) lines.push(eventLine(row));
      const lastRow = rows.at(-1);
      if (lastRow) {
        firstEventId ??= rows[0]?.id ?? null;
        lastEventId = lastRow.id;
        after = { at: lastRow.occurredAt, id: lastRow.id };
      }
      if (rows.length < READ_BATCH) break;
    }

    const body = Buffer.from(lines.map((line) => `${line}\n`).join(''), 'utf8');
    const sha256 = sha256Hex(body);
    const link = { tenantId, day, eventCount: lines.length, sha256, prevChainHash };
    const hash = chainHash(link);
    const { objectKey, manifestKey } = exportKeys(tenantId, day);
    const manifest = {
      version: 1,
      ...link,
      chainHash: hash,
      objectKey,
      firstEventId,
      lastEventId,
      exportedAt: new Date().toISOString(),
    };
    const manifestBody = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    // File first, then manifest, then the database row: a crash in between leaves the day
    // unrecorded, so the next run writes it again (same bytes, a new locked version).
    await this.store.putLocked(objectKey, body, 'application/x-ndjson', sha256);
    await this.store.putLocked(
      manifestKey,
      manifestBody,
      'application/json',
      sha256Hex(manifestBody),
    );
    try {
      await this.db.withTenant(tenantId, (tx) =>
        tx.auditExport.create({
          data: {
            tenantId,
            day: new Date(`${day}T00:00:00Z`),
            objectKey,
            manifestKey,
            eventCount: lines.length,
            sha256,
            prevChainHash,
            chainHash: hash,
          },
        }),
      );
    } catch (err) {
      // Another worker exported the same day at the same moment; its row stands.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
    }
    this.log(`Audit export ${tenantId} ${day}: ${lines.length} events, chain ${hash.slice(0, 12)}`);
    return { tenantId, day, eventCount: lines.length, sha256, chainHash: hash, objectKey };
  }

  /** Re-reads every stored file of a tenant and checks it against the recorded hash chain. */
  async verify(tenantId: string): Promise<{ days: number; problems: ChainProblem[] }> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx.auditExport.findMany({ orderBy: { day: 'asc' } }),
    );
    const recorded = [];
    for (const row of rows) {
      const file = await this.store.get(row.objectKey);
      recorded.push({
        tenantId,
        day: utcDay(row.day),
        eventCount: row.eventCount,
        sha256: row.sha256,
        prevChainHash: row.prevChainHash,
        chainHash: row.chainHash,
        actualSha256: sha256Hex(file),
      });
    }
    return { days: rows.length, problems: verifyChain(recorded) };
  }
}
