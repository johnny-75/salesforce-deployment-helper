import { describe, expect, it } from 'vitest';
import { chainHash, GENESIS_HASH, type RecordedExport, sha256Hex, verifyChain } from './chain.js';

const tenantId = '01970000-0000-7000-8000-00000000a000';

function chain(days: { day: string; body: string }[]): RecordedExport[] {
  let prev = GENESIS_HASH;
  return days.map(({ day, body }) => {
    const sha256 = sha256Hex(body);
    const link = {
      tenantId,
      day,
      eventCount: body.split('\n').filter(Boolean).length,
      sha256,
      prevChainHash: prev,
    };
    const recorded = { ...link, chainHash: chainHash(link), actualSha256: sha256 };
    prev = recorded.chainHash;
    return recorded;
  });
}

const days = [
  { day: '2026-12-10', body: '{"id":"1"}\n' },
  { day: '2026-12-11', body: '' },
  { day: '2026-12-12', body: '{"id":"2"}\n{"id":"3"}\n' },
];

describe('audit export hash chain', () => {
  it('is stable for the same input', () => {
    expect(chain(days)).toEqual(chain(days));
    expect(chain(days)[0]?.prevChainHash).toBe(GENESIS_HASH);
  });

  it('verifies an intact chain', () => {
    expect(verifyChain(chain(days))).toEqual([]);
  });

  it('detects a file changed after export', () => {
    const exports = chain(days);
    (exports[1] as RecordedExport).actualSha256 = sha256Hex('{"id":"forged"}\n');
    expect(verifyChain(exports)).toEqual([
      expect.objectContaining({ day: '2026-12-11', problem: 'file_changed' }),
    ]);
  });

  it('detects a recorded hash rewritten to match a forged file', () => {
    const exports = chain(days);
    const forged = exports[1] as RecordedExport;
    forged.sha256 = sha256Hex('{"id":"forged"}\n');
    forged.actualSha256 = forged.sha256;
    const problems = verifyChain(exports).map((p) => `${p.day}:${p.problem}`);
    expect(problems).toContain('2026-12-11:hash_wrong');
  });

  it('detects a removed day', () => {
    const exports = chain(days);
    exports.splice(1, 1);
    const problems = verifyChain(exports).map((p) => `${p.day}:${p.problem}`);
    expect(problems).toEqual(['2026-12-12:day_missing', '2026-12-12:link_broken']);
  });

  it('detects days in the wrong order', () => {
    const exports = chain(days);
    const reordered = [exports[0], exports[2], exports[1]] as RecordedExport[];
    expect(verifyChain(reordered).length).toBeGreaterThan(0);
  });

  it('commits to the tenant, so one tenant’s export cannot pass as another’s', () => {
    const exports = chain(days);
    (exports[0] as RecordedExport).tenantId = '01970000-0000-7000-8000-00000000b000';
    expect(verifyChain(exports).map((p) => p.problem)).toContain('hash_wrong');
  });
});
