import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Database } from '@sfdh/db';
import type {
  FilePropertiesLike,
  MetadataClient,
  OrgSession,
  RetrieveRequest,
  RetrieveStatus,
} from '@sfdh/sf-client';
import { LocalKeyProvider, TokenVault } from '@sfdh/token-vault';
import { SecretReader } from '@sfdh/token-vault/reveal';
import { RETRIEVE_BATCH_LIMIT } from '@sfdh/types';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OrgSessions } from '../org-connections/org-sessions.js';
import { ProdRetriever, RetryableRetrievalError } from './retriever.js';
import type { MetadataStore } from './store.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

class MemoryStore implements MetadataStore {
  objects = new Map<string, Buffer>();
  failing = false;
  async put(key: string, body: Buffer, sha256Hex: string): Promise<void> {
    if (this.failing) throw new Error('connect ECONNREFUSED s3:8333');
    expect(createHash('sha256').update(body).digest('hex')).toBe(sha256Hex);
    this.objects.set(key, body);
  }
  async get(key: string): Promise<Buffer> {
    const body = this.objects.get(key);
    if (!body) throw new Error('missing');
    return body;
  }
}

/** A production org's Metadata API: what exists, who changed it, and how retrieves behave. */
class FakeOrg {
  /** `type:fullName` → last modified details of what exists in production. */
  existing = new Map<string, FilePropertiesLike>();
  apiRequests = { max: 100_000, remaining: 90_000 };
  retrieves: RetrieveRequest[] = [];
  polls: string[] = [];
  lists = 0;
  /** Pending polls before each retrieve is done. */
  pollsUntilDone = 2;
  /** Thrown by the next status check (to simulate a worker crash or Salesforce trouble). */
  nextPollError: Error | null = null;
  failWith: RetrieveStatus | null = null;
  #started = new Map<string, { request: RetrieveRequest; polls: number }>();

  has(type: string, fullName: string, by = 'Pat Admin', at = '2026-12-10T09:30:00.000Z') {
    this.existing.set(`${type}:${fullName}`, {
      type,
      fullName,
      lastModifiedById: '005000000000001AAA',
      lastModifiedByName: by,
      lastModifiedDate: at,
    });
  }

  session(): OrgSession {
    const metadata: MetadataClient = {
      retrieve: async (request) => {
        this.retrieves.push(request);
        const id = `09S${randomBytes(6).toString('hex')}`;
        this.#started.set(id, { request, polls: 0 });
        return { id };
      },
      checkRetrieveStatus: async (id) => {
        this.polls.push(id);
        if (this.nextPollError) {
          const err = this.nextPollError;
          this.nextPollError = null;
          throw err;
        }
        const started = this.#started.get(id);
        if (!started) throw Object.assign(new Error('bad id'), { errorCode: 'INVALID_ID_FIELD' });
        started.polls += 1;
        if (started.polls <= this.pollsUntilDone) return { done: false, status: 'InProgress' };
        if (this.failWith) return this.failWith;
        const members = started.request.unpackaged.types.flatMap((t) =>
          t.members.map((m) => `${t.name}:${m}`),
        );
        return {
          done: true,
          status: 'Succeeded',
          success: true,
          zipFile: Buffer.from(`zip of ${members.join(',')}`).toString('base64'),
          fileProperties: members.flatMap((key) => {
            const props = this.existing.get(key);
            // A retrieve stamps what it returns with the retrieving user and "now".
            return props ? [{ ...props, lastModifiedByName: 'Integration User' }] : [];
          }),
        };
      },
      list: async ([query]) => {
        this.lists += 1;
        if (query?.type === 'CustomLabels') {
          throw Object.assign(new Error('not listable'), { errorCode: 'INVALID_TYPE' });
        }
        return [...this.existing.values()].filter((p) => p.type === query?.type);
      },
    };
    const connection = {
      version: '62.0',
      metadata,
      request: async (path: string) => {
        if (path !== '/services/data/v62.0/limits/') throw new Error(`unexpected ${path}`);
        return {
          DailyApiRequests: { Max: this.apiRequests.max, Remaining: this.apiRequests.remaining },
        };
      },
    };
    return {
      connection: connection as unknown as OrgSession['connection'],
      rotationsSettled: async () => {},
    };
  }
}

describe.skipIf(!appUrl || !ownerUrl)('production retrievals', () => {
  const tenantId = randomUUID();
  const keys = new LocalKeyProvider(randomBytes(32));
  const vault = new TokenVault(keys);
  const app = { clientId: 'key', clientSecret: 'secret' };
  let owner: pg.Client;
  let db: Database;
  let reader: SecretReader;
  let orgConnectionId: string;
  let projectId: string;
  let org: FakeOrg;
  let store: MemoryStore;
  let clock: Date;

  function retriever(options: { store?: MetadataStore | null; withApp?: boolean } = {}) {
    const sessions = new OrgSessions(
      db,
      reader,
      vault,
      () => {},
      async () => org.session(),
    );
    return new ProdRetriever(
      db,
      sessions,
      vault,
      options.withApp === false ? null : app,
      options.store === undefined ? store : options.store,
      { poll: { sleep: async () => {} }, now: () => clock },
    );
  }

  /** A release whose manifest is ready with `components`, and a queued retrieval of it. */
  async function retrievalOf(components: { type: string; fullName: string }[]) {
    const releaseId = randomUUID();
    await owner.query(
      `INSERT INTO releases (id, tenant_id, project_id, branch, base_sha, base_source,
         manifest_status, component_count, updated_at)
       VALUES ($1, $2, $3, 'release/1.0', $4, 'picked', 'ready', $5, now())`,
      [releaseId, tenantId, projectId, randomBytes(20).toString('hex'), components.length],
    );
    await db.withTenant(tenantId, (tx) =>
      tx.releaseComponent.createMany({
        data: components.map((c) => ({ tenantId, releaseId, ...c, change: 'changed', paths: [] })),
      }),
    );
    const id = randomUUID();
    const batchSizes: number[] = [];
    for (let left = components.length; left > 0; left -= RETRIEVE_BATCH_LIMIT) {
      batchSizes.push(Math.min(left, RETRIEVE_BATCH_LIMIT));
    }
    await db.withTenant(tenantId, async (tx) => {
      await tx.prodRetrieval.create({
        data: {
          id,
          tenantId,
          releaseId,
          orgConnectionId,
          manifestGeneration: 1,
          apiVersion: '62.0',
          componentCount: components.length,
          batchCount: batchSizes.length,
        },
      });
      await tx.prodRetrievalBatch.createMany({
        data: batchSizes.map((componentCount, index) => ({
          tenantId,
          retrievalId: id,
          index,
          componentCount,
        })),
      });
    });
    return { id, releaseId };
  }

  const reload = (id: string) =>
    db.withTenant(tenantId, async (tx) => ({
      retrieval: await tx.prodRetrieval.findUniqueOrThrow({ where: { id } }),
      batches: await tx.prodRetrievalBatch.findMany({
        where: { retrievalId: id },
        orderBy: { index: 'asc' },
      }),
      components: await tx.prodRetrievalComponent.findMany({
        where: { retrievalId: id },
        orderBy: [{ type: 'asc' }, { fullName: 'asc' }],
      }),
    }));

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1::uuid, $1::text, $1::text, now())`,
      [tenantId],
    );
    db = new Database({ url: appUrl as string });
    reader = new SecretReader(db, keys);
    const installationId = randomUUID();
    await owner.query(
      `INSERT INTO git_installations (id, tenant_id, external_id, account_login, account_type,
         repository_selection, updated_at)
       VALUES ($1, $2, $3, 'acme', 'Organization', 'selected', now())`,
      [installationId, tenantId, String(randomInt(1, 2 ** 40))],
    );
    const repoId = randomUUID();
    await owner.query(
      `INSERT INTO repo_connections (id, tenant_id, installation_id, external_id, full_name,
         default_branch, updated_at)
       VALUES ($1, $2, $3, $4, 'acme/sfdx', 'main', now())`,
      [repoId, tenantId, installationId, String(randomInt(1, 2 ** 40))],
    );
    const connection = await db.withTenant(tenantId, async (tx) => {
      const secretId = await vault.store(tx, tenantId, {
        purpose: 'salesforce.refresh_token',
        plaintext: `5Aep861${randomUUID()}`,
      });
      return tx.orgConnection.create({
        data: {
          tenantId,
          sfOrgId: `00D${randomBytes(8).toString('hex')}`.slice(0, 18),
          sfUserId: `005${randomBytes(8).toString('hex')}`.slice(0, 18),
          orgType: 'production',
          status: 'connected',
          loginUrl: 'https://login.salesforce.com',
          instanceUrl: 'https://acme.my.salesforce.com',
          refreshTokenSecretId: secretId,
        },
      });
    });
    orgConnectionId = connection.id;
    projectId = randomUUID();
    await owner.query(
      `INSERT INTO projects (id, tenant_id, name, repo_connection_id, release_branch_pattern,
         prod_org_connection_id, mode, policy, updated_at)
       VALUES ($1, $2, 'Acme', $3, 'release/*', $4, 'both',
         '{"version":1,"defaultTestLevel":"RunLocalTests","overrideRoles":["admin"]}', now())`,
      [projectId, tenantId, repoId, orgConnectionId],
    );
  });

  beforeEach(() => {
    org = new FakeOrg();
    store = new MemoryStore();
    clock = new Date('2026-12-19T12:00:00.000Z');
  });

  afterAll(async () => {
    await db?.close();
    if (owner) {
      for (const table of [
        'prod_retrieval_components',
        'prod_retrieval_batches',
        'prod_retrievals',
        'release_components',
        'releases',
        'projects',
        'org_connections',
        'vault_secrets',
        'tenant_keys',
        'repo_connections',
        'git_installations',
      ]) {
        await owner.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await owner.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
      await owner.end();
    }
  });

  it('retrieves a 500-component manifest in one batch, stores it encrypted, and records who changed what', async () => {
    const components = [
      ...Array.from({ length: 497 }, (_, i) => ({
        type: 'ApexClass',
        fullName: `Service${String(i).padStart(3, '0')}`,
      })),
      { type: 'ApexClass', fullName: 'BrandNewService' },
      { type: 'CustomField', fullName: 'Account.Region__c' },
      { type: 'CustomLabels', fullName: 'CustomLabels' },
    ];
    for (let i = 0; i < 497; i += 1) org.has('ApexClass', `Service${String(i).padStart(3, '0')}`);
    org.has('CustomField', 'Account.Region__c', 'Hotfix Harry', '2026-12-18T22:15:00.000Z');
    const { id } = await retrievalOf(components);

    const started = Date.now();
    expect(await retriever().run(tenantId, id)).toEqual({ outcome: 'ready' });
    expect(Date.now() - started).toBeLessThan(120_000);

    expect(org.retrieves).toHaveLength(1);
    expect(org.retrieves[0]?.unpackaged.types.map((t) => [t.name, t.members.length])).toEqual([
      ['ApexClass', 498],
      ['CustomField', 1],
      ['CustomLabels', 1],
    ]);
    // One listMetadata call per type.
    expect(org.lists).toBe(3);

    const { retrieval, batches, components: saved } = await reload(id);
    expect(retrieval).toMatchObject({
      status: 'ready',
      batchesStored: 1,
      inProdCount: 498,
      notInProdCount: 1,
      unknownCount: 1,
      error: null,
      startedAt: clock,
      finishedAt: clock,
    });
    const [batch] = batches;
    expect(batch).toMatchObject({ status: 'stored', componentCount: 500 });
    expect(batch?.asyncId).toMatch(/^09S/);
    // The stored object is encrypted; decrypted it is the zip, and its SHA-256 is on the batch.
    const sealed = store.objects.get(batch?.objectKey ?? '');
    expect(sealed?.includes(Buffer.from('zip of'))).toBe(false);
    const zip = await reader.openObject(tenantId, batch?.objectKey ?? '', sealed as Buffer);
    expect(zip.toString()).toContain('ApexClass:Service000');
    expect(batch?.sha256).toBe(createHash('sha256').update(zip).digest('hex'));
    expect(batch?.sizeBytes).toBe(zip.length);
    expect(batch?.objectKey).toBe(`tenants/${tenantId}/prod-retrievals/${id}/batch-0.zip.enc`);

    const byName = new Map(saved.map((c) => [c.fullName, c]));
    // listMetadata's details win over the retrieve's "Integration User".
    expect(byName.get('Account.Region__c')).toMatchObject({
      inProd: true,
      lastModifiedByName: 'Hotfix Harry',
      lastModifiedById: '005000000000001AAA',
      lastModifiedAt: new Date('2026-12-18T22:15:00.000Z'),
    });
    expect(byName.get('BrandNewService')).toMatchObject({ inProd: false, lastModifiedAt: null });
    expect(byName.get('CustomLabels')).toMatchObject({ inProd: null });
  });

  it('splits manifests above 10,000 components into batches', async () => {
    const components = Array.from({ length: RETRIEVE_BATCH_LIMIT + 5 }, (_, i) => ({
      type: 'ApexClass',
      fullName: `C${String(i).padStart(5, '0')}`,
    }));
    const { id } = await retrievalOf(components);
    expect(await retriever().run(tenantId, id)).toEqual({ outcome: 'ready' });
    expect(org.retrieves.map((r) => r.unpackaged.types[0]?.members.length)).toEqual([
      RETRIEVE_BATCH_LIMIT,
      5,
    ]);
    const { retrieval, batches } = await reload(id);
    expect(retrieval).toMatchObject({ status: 'ready', batchesStored: 2, notInProdCount: 10_005 });
    expect(batches.map((b) => b.status)).toEqual(['stored', 'stored']);
    expect(new Set(batches.map((b) => b.asyncId)).size).toBe(2);
  }, 60_000);

  it('resumes polling the same retrieve ID after a restart, never starting another', async () => {
    const { id } = await retrievalOf([{ type: 'ApexClass', fullName: 'AccountService' }]);
    org.has('ApexClass', 'AccountService');
    org.pollsUntilDone = 1;
    // The first status check fails as if the worker had lost its connection mid-retrieve.
    org.nextPollError = new Error('socket hang up');
    await expect(retriever().run(tenantId, id, { final: false })).rejects.toBeInstanceOf(
      RetryableRetrievalError,
    );
    const midway = await reload(id);
    expect(midway.retrieval.status).toBe('retrieving');
    expect(midway.batches[0]).toMatchObject({ status: 'retrieving' });
    const asyncId = midway.batches[0]?.asyncId;
    expect(asyncId).toMatch(/^09S/);

    // A new worker (a new session, the same org) picks the job up.
    expect(await retriever().run(tenantId, id)).toEqual({ outcome: 'ready' });
    expect(org.retrieves).toHaveLength(1);
    expect(new Set(org.polls)).toEqual(new Set([asyncId]));
    expect((await reload(id)).retrieval.status).toBe('ready');
  });

  it('pauses and says why when less than 10% of API requests are left, then carries on', async () => {
    const { id } = await retrievalOf([{ type: 'ApexClass', fullName: 'AccountService' }]);
    org.apiRequests = { max: 100_000, remaining: 9_000 };
    const outcome = await retriever().run(tenantId, id);
    expect(outcome).toEqual({
      outcome: 'paused',
      resumeAt: new Date(clock.getTime() + 15 * 60_000),
    });
    expect(org.retrieves).toHaveLength(0);
    const paused = (await reload(id)).retrieval;
    expect(paused).toMatchObject({ status: 'paused', pausedAt: clock });
    expect(paused.pausedReason).toMatchObject({ code: 'api_limit_low' });
    expect((paused.pausedReason as { cause: string }).cause).toContain(
      'Only 9,000 of the production org’s 100,000 daily API requests (9%) are left',
    );

    // 15 minutes later the org has requests to spare again.
    clock = new Date(clock.getTime() + 15 * 60_000);
    org.apiRequests = { max: 100_000, remaining: 50_000 };
    expect(await retriever().run(tenantId, id)).toEqual({ outcome: 'ready' });
    expect((await reload(id)).retrieval).toMatchObject({
      status: 'ready',
      pausedReason: null,
      pausedAt: null,
      resumeAt: null,
    });
  });

  it('fails after 24 hours paused', async () => {
    const { id } = await retrievalOf([{ type: 'ApexClass', fullName: 'AccountService' }]);
    org.apiRequests = { max: 100_000, remaining: 100 };
    expect((await retriever().run(tenantId, id)).outcome).toBe('paused');
    clock = new Date(clock.getTime() + 24 * 60 * 60_000);
    expect(await retriever().run(tenantId, id)).toEqual({ outcome: 'failed' });
    expect((await reload(id)).retrieval).toMatchObject({
      status: 'failed',
      error: expect.objectContaining({ code: 'api_limit_low' }),
    });
  });

  it('records Salesforce’s explanation when a retrieve fails', async () => {
    const { id } = await retrievalOf([{ type: 'ApexClass', fullName: 'AccountService' }]);
    org.failWith = {
      done: true,
      status: 'Failed',
      success: false,
      errorStatusCode: 'LIMIT_EXCEEDED',
      errorMessage: 'Too many files',
    };
    expect(await retriever().run(tenantId, id)).toEqual({ outcome: 'failed' });
    const { retrieval } = await reload(id);
    expect(retrieval.error).toMatchObject({ code: 'retrieve_too_large' });
    expect((retrieval.error as { fix: string }).fix).toBeTruthy();
  });

  it('retries storage trouble, resuming without a new retrieve, then reports it', async () => {
    const { id } = await retrievalOf([{ type: 'ApexClass', fullName: 'AccountService' }]);
    store.failing = true;
    await expect(retriever().run(tenantId, id, { final: false })).rejects.toMatchObject({
      problem: { code: 'storage_unavailable' },
    });
    expect(await retriever().run(tenantId, id, { final: true })).toEqual({ outcome: 'failed' });
    expect(org.retrieves).toHaveLength(1);
    expect((await reload(id)).retrieval.error).toMatchObject({ code: 'storage_unavailable' });
  });

  it('fails a retrieval whose release was built again', async () => {
    const { id, releaseId } = await retrievalOf([{ type: 'ApexClass', fullName: 'A' }]);
    await owner.query(
      'UPDATE releases SET manifest_generation = manifest_generation + 1 WHERE id = $1',
      [releaseId],
    );
    expect(await retriever().run(tenantId, id)).toEqual({ outcome: 'failed' });
    expect((await reload(id)).retrieval.error).toMatchObject({ code: 'manifest_changed' });
    expect(org.retrieves).toHaveLength(0);
  });

  it('explains missing configuration', async () => {
    const a = await retrievalOf([{ type: 'ApexClass', fullName: 'A' }]);
    expect(await retriever({ store: null }).run(tenantId, a.id)).toEqual({ outcome: 'failed' });
    expect((await reload(a.id)).retrieval.error).toMatchObject({ code: 'storage_not_configured' });
    const b = await retrievalOf([{ type: 'ApexClass', fullName: 'A' }]);
    expect(await retriever({ withApp: false }).run(tenantId, b.id)).toEqual({ outcome: 'failed' });
    expect((await reload(b.id)).retrieval.error).toMatchObject({
      code: 'salesforce_not_configured',
    });
  });

  it('does nothing for a finished or missing retrieval', async () => {
    const { id } = await retrievalOf([{ type: 'ApexClass', fullName: 'A' }]);
    expect(await retriever().run(tenantId, id)).toEqual({ outcome: 'ready' });
    expect(await retriever().run(tenantId, id)).toEqual({ outcome: 'ready' });
    expect(org.retrieves).toHaveLength(1);
    expect(await retriever().run(tenantId, randomUUID())).toEqual({ outcome: 'gone' });
  });

  it('allows one active retrieval per release', async () => {
    const { releaseId } = await retrievalOf([{ type: 'ApexClass', fullName: 'A' }]);
    await expect(
      db.withTenant(tenantId, (tx) =>
        tx.prodRetrieval.create({
          data: {
            tenantId,
            releaseId,
            orgConnectionId,
            manifestGeneration: 1,
            apiVersion: '62.0',
            componentCount: 1,
            batchCount: 1,
          },
        }),
      ),
    ).rejects.toThrow();
  });
});
