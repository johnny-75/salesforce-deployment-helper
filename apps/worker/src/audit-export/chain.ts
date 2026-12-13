import { createHash } from 'node:crypto';

/** prevChainHash of a tenant's first export. */
export const GENESIS_HASH = '0'.repeat(64);

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** What one export commits to. Changing the file, the count, the day or the order breaks the chain. */
export interface ChainLink {
  tenantId: string;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  eventCount: number;
  /** SHA-256 (hex) of the NDJSON file. */
  sha256: string;
  prevChainHash: string;
}

export function chainHash(link: ChainLink): string {
  return sha256Hex(
    [
      'sfdh-audit-export-v1',
      link.tenantId,
      link.day,
      String(link.eventCount),
      link.sha256,
      link.prevChainHash,
    ].join('\n'),
  );
}

/** An export as recorded (in the database or a manifest), plus the file's actual hash if known. */
export interface RecordedExport extends ChainLink {
  chainHash: string;
  /** Recomputed from the stored file; when given, it must match `sha256`. */
  actualSha256?: string | undefined;
}

export type ChainProblem =
  | { day: string; problem: 'file_changed'; expected: string; actual: string }
  | { day: string; problem: 'link_broken'; expected: string; actual: string }
  | { day: string; problem: 'hash_wrong'; expected: string; actual: string }
  | { day: string; problem: 'day_missing'; expected: string; actual: string };

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * Checks a tenant's exports, oldest first: each file matches its hash, each chain hash is right,
 * each export points at the one before, and no day is skipped. Empty result = intact.
 */
export function verifyChain(exports: RecordedExport[]): ChainProblem[] {
  const problems: ChainProblem[] = [];
  let prev = GENESIS_HASH;
  let expectedDay: string | null = null;
  for (const link of exports) {
    if (expectedDay && link.day !== expectedDay) {
      problems.push({
        day: link.day,
        problem: 'day_missing',
        expected: expectedDay,
        actual: link.day,
      });
    }
    if (link.actualSha256 !== undefined && link.actualSha256 !== link.sha256) {
      problems.push({
        day: link.day,
        problem: 'file_changed',
        expected: link.sha256,
        actual: link.actualSha256,
      });
    }
    if (link.prevChainHash !== prev) {
      problems.push({
        day: link.day,
        problem: 'link_broken',
        expected: prev,
        actual: link.prevChainHash,
      });
    }
    const computed = chainHash(link);
    if (computed !== link.chainHash) {
      problems.push({
        day: link.day,
        problem: 'hash_wrong',
        expected: computed,
        actual: link.chainHash,
      });
    }
    prev = link.chainHash;
    expectedDay = nextDay(link.day);
  }
  return problems;
}
