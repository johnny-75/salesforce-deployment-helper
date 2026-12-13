import { randomUUID } from 'node:crypto';
import { Database } from '@sfdh/db';
import { SSO_DOMAIN_GRACE_MS, ssoDomainTxtRecord } from '@sfdh/types';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dnsTxtResolver, type TxtLookup } from './dns.js';
import { SsoDomainVerifier } from './verifier.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

describe('dnsTxtResolver', () => {
  it('reports an unreachable DNS server as a failed lookup, not a missing record', async () => {
    const resolve = dnsTxtResolver({ servers: ['127.0.0.1:9'], timeoutMs: 200 });
    const result = await resolve('_sfdh-verification.example.com');
    expect(result.kind).toBe('failed');
  });
});

describe.skipIf(!appUrl || !ownerUrl)('SSO domain verification', () => {
  const run = randomUUID().slice(0, 8);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const connA = randomUUID();
  const connB = randomUUID();
  const admin = { type: 'user' as const, id: randomUUID(), email: `admin@${run}.test` };
  let owner: pg.Client;
  let db: Database;
  /** What the fake DNS answers, by record name. Unlisted names do not exist. */
  const dns = new Map<string, TxtLookup>();
  let now = new Date('2026-12-01T10:00:00Z');
  let verifier: SsoDomainVerifier;

  async function claim(tenantId: string, connectionId: string, domain: string) {
    const id = randomUUID();
    const token = `token-${tenantId.slice(0, 8)}-${domain}`;
    await owner.query(
      `INSERT INTO sso_domains (id, tenant_id, connection_id, domain, verification_token)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, tenantId, connectionId, domain, token],
    );
    return { id, record: ssoDomainTxtRecord(domain, token) };
  }

  async function row(id: string) {
    const { rows } = await owner.query('SELECT * FROM sso_domains WHERE id = $1', [id]);
    return rows[0] as Record<string, unknown> | undefined;
  }

  async function events(tenantId: string, action: string) {
    const { rows } = await owner.query(
      `SELECT actor_type, actor_id, target_label, before, after, metadata FROM audit_events
       WHERE tenant_id = $1 AND action = $2 ORDER BY occurred_at`,
      [tenantId, action],
    );
    return rows;
  }

  const publish = (record: { name: string; value: string }, ...others: string[]) =>
    dns.set(record.name, { kind: 'records', values: [...others, record.value] });

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at)
       VALUES ($1, $2, $2, now()), ($3, $4, $4, now())`,
      [tenantA, `dom-a-${run}`, tenantB, `dom-b-${run}`],
    );
    await owner.query(
      `INSERT INTO sso_connections (id, tenant_id, name, protocol, updated_at)
       VALUES ($1, $2, 'A', 'oidc', now()), ($3, $4, 'B', 'oidc', now())`,
      [connA, tenantA, connB, tenantB],
    );
    db = new Database({ url: appUrl ?? '' });
    verifier = new SsoDomainVerifier(
      db,
      async (name) => dns.get(name) ?? { kind: 'none' },
      () => {},
      () => now,
    );
  });

  beforeEach(() => dns.clear());

  afterAll(async () => {
    await db?.close();
    const tenants = [tenantA, tenantB];
    // Audit events are append-only and stay; the rest can go.
    for (const table of ['sso_domains', 'sso_connections']) {
      await owner?.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [tenants]);
    }
    await owner?.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [tenants]);
    await owner?.end();
  });

  it('leaves a domain pending and logs the failure when the record is not published', async () => {
    const domain = `missing-${run}.test`;
    const { id, record } = await claim(tenantA, connA, domain);
    // A record with someone else's value does not count.
    dns.set(record.name, { kind: 'records', values: ['sfdh-verification=someone-else'] });
    expect(await verifier.check(tenantA, id, { type: 'request', actor: admin })).toBe('not_found');
    expect(await row(id)).toMatchObject({ status: 'pending', last_check_result: 'missing' });
    expect(await events(tenantA, 'sso_domain.verification_failed')).toEqual([
      expect.objectContaining({
        actor_id: admin.id,
        target_label: domain,
        metadata: { reason: 'record_not_found', recordName: record.name },
      }),
    ]);
    // The hourly re-check does not log every miss.
    expect(await verifier.check(tenantA, id, { type: 'recheck' })).toBe('not_found');
    expect(await events(tenantA, 'sso_domain.verification_failed')).toHaveLength(1);
  });

  it('changes nothing when DNS does not answer', async () => {
    const { id, record } = await claim(tenantA, connA, `flaky-${run}.test`);
    dns.set(record.name, { kind: 'failed', reason: 'ETIMEOUT' });
    expect(await verifier.check(tenantA, id, { type: 'recheck' })).toBe('lookup_failed');
    expect(await row(id)).toMatchObject({ status: 'pending', last_check_result: 'lookup_failed' });
  });

  it('verifies the first workspace to publish its record and removes the other claims', async () => {
    const domain = `contested-${run}.test`;
    const a = await claim(tenantA, connA, domain);
    const b = await claim(tenantB, connB, domain);
    // Both pending: sign-in discovery ignores the domain.
    expect(await db.findSsoDomain(domain)).toBeNull();

    publish(b.record, 'v=spf1 -all');
    expect(await verifier.check(tenantB, b.id, { type: 'request', actor: admin })).toBe('verified');
    expect(await row(b.id)).toMatchObject({ status: 'verified', last_check_result: 'found' });
    expect(await row(a.id)).toBeUndefined();
    expect(await db.findSsoDomain(domain)).toEqual({ tenantId: tenantB, connectionId: connB });
    expect(await events(tenantB, 'sso_domain.verified')).toEqual([
      expect.objectContaining({ actor_id: admin.id, target_label: domain }),
    ]);
    expect(await events(tenantA, 'sso_domain.removed')).toEqual([
      expect.objectContaining({
        actor_type: 'system',
        target_label: domain,
        before: { domain, status: 'pending', connectionId: connA },
        metadata: { reason: 'verified_by_another_workspace' },
      }),
    ]);
  });

  it('lets only one workspace win when both verify at once', async () => {
    const domain = `race-${run}.test`;
    const a = await claim(tenantA, connA, domain);
    const b = await claim(tenantB, connB, domain);
    publish(a.record);
    publish(b.record);
    const outcomes = await Promise.all([
      verifier.check(tenantA, a.id, { type: 'recheck' }),
      verifier.check(tenantB, b.id, { type: 'recheck' }),
    ]);
    expect(outcomes.filter((o) => o === 'verified')).toHaveLength(1);
    const { rows } = await owner.query('SELECT status FROM sso_domains WHERE domain = $1', [
      domain,
    ]);
    expect(rows).toEqual([{ status: 'verified' }]);
  });

  it('warns for 7 days when a verified domain loses its record, then makes it pending', async () => {
    const domain = `lapsed-${run}.test`;
    const { id, record } = await claim(tenantA, connA, domain);
    publish(record);
    expect(await verifier.check(tenantA, id, { type: 'recheck' })).toBe('verified');

    dns.delete(record.name);
    const gone = new Date(now);
    expect(await verifier.check(tenantA, id, { type: 'recheck' })).toBe('record_missing');
    expect(await row(id)).toMatchObject({ status: 'verified', record_missing_since: gone });

    // Back within the grace period: the clock resets.
    publish(record);
    expect(await verifier.check(tenantA, id, { type: 'recheck' })).toBe('still_verified');
    expect(await row(id)).toMatchObject({ status: 'verified', record_missing_since: null });

    dns.delete(record.name);
    await verifier.check(tenantA, id, { type: 'recheck' });
    now = new Date(now.getTime() + SSO_DOMAIN_GRACE_MS - 60_000);
    expect(await verifier.check(tenantA, id, { type: 'recheck' })).toBe('record_missing');
    now = new Date(now.getTime() + 60_000);
    expect(await verifier.check(tenantA, id, { type: 'recheck' })).toBe('verification_lost');
    expect(await row(id)).toMatchObject({
      status: 'pending',
      verified_at: null,
      verification_lost_at: now,
    });
    expect(await db.findSsoDomain(domain)).toBeNull();
    expect(await events(tenantA, 'sso_domain.verification_failed')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor_type: 'system',
          target_label: domain,
          before: { status: 'verified' },
          after: { status: 'pending' },
          metadata: { reason: 'record_missing', missingSince: gone.toISOString() },
        }),
      ]),
    );

    // Publishing it again verifies it again.
    publish(record);
    expect(await verifier.check(tenantA, id, { type: 'recheck' })).toBe('verified');
    expect(await row(id)).toMatchObject({ status: 'verified', verification_lost_at: null });
  });

  it('re-checks every claim of every workspace', async () => {
    const domain = `hourly-${run}.test`;
    const { record } = await claim(tenantB, connB, domain);
    publish(record);
    const counts = await verifier.recheckAll();
    expect(counts.verified).toBeGreaterThanOrEqual(1);
    expect(await db.findSsoDomain(domain)).toEqual({ tenantId: tenantB, connectionId: connB });
  });

  it('reports a removed claim as gone', async () => {
    expect(await verifier.check(tenantA, randomUUID(), { type: 'recheck' })).toBe('gone');
  });
});
