import { Database } from '@sfdh/db';
import type { SsoDomainVerifyJob } from '@sfdh/types';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { AuditExporter } from './audit-export/export.js';
import { S3AuditStore, s3AuditStoreOptions } from './audit-export/store.js';
import { QUEUES } from './queues.js';
import { dnsOptionsFromEnv, dnsTxtResolver } from './sso-domains/dns.js';
import { SsoDomainVerifier } from './sso-domains/verifier.js';

/**
 * The worker is the only process that talks to Salesforce, Git and S3.
 * Job processors are added per ticket (drift, validation, pre-flight, backup, deploy).
 */

// BullMQ 6 needs a ready-made client in ESM. Workers block on Redis, so retries per request must be unlimited.
const connection = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
});

const workers: Worker[] = [];
const closers: (() => Promise<void>)[] = [];

const healthWorker = new Worker(QUEUES.health, async () => ({ status: 'ok' }), { connection });
healthWorker.on('ready', () => {
  console.log(`worker ready, listening on queue "${QUEUES.health}"`);
});
workers.push(healthWorker);

const databaseUrl = process.env.DATABASE_URL;
const db = databaseUrl ? new Database({ url: databaseUrl }) : null;
if (db) closers.push(() => db.close());

// Daily audit export: 00:15 UTC, once the previous UTC day is closed.
const AUDIT_EXPORT_SCHEDULE = '15 0 * * *';
const storeOptions = s3AuditStoreOptions();
if (storeOptions && db) {
  const exporter = new AuditExporter(db, new S3AuditStore(storeOptions), (m) => console.log(m));
  const queue = new Queue(QUEUES.auditExport, { connection });
  // Upsert: every worker replica registers the same scheduler; BullMQ keeps one.
  await queue.upsertJobScheduler(
    'daily',
    { pattern: AUDIT_EXPORT_SCHEDULE, tz: 'UTC' },
    { name: 'export', opts: { attempts: 5, backoff: { type: 'exponential', delay: 60_000 } } },
  );
  const auditWorker = new Worker(
    QUEUES.auditExport,
    async () => {
      const exported = await exporter.run();
      return { days: exported.length };
    },
    { connection, concurrency: 1 },
  );
  auditWorker.on('failed', (_job, err) => console.error(`audit export failed: ${err.message}`));
  workers.push(auditWorker);
  closers.unshift(() => queue.close());
  console.log(`audit export scheduled daily at 00:15 UTC to bucket "${storeOptions.bucket}"`);
} else {
  console.warn(
    'audit export is off: set S3_AUDIT_BUCKET and DATABASE_URL to write the daily export.',
  );
}

// SSO email domains: "verify now" jobs from the API, and an hourly re-check of every domain
// (pending ones are verified once their record appears; verified ones lose it after 7 days gone).
const SSO_DOMAIN_RECHECK_SCHEDULE = '20 * * * *';
if (db) {
  const verifier = new SsoDomainVerifier(db, dnsTxtResolver(dnsOptionsFromEnv()), (m) =>
    console.log(m),
  );
  const queue = new Queue(QUEUES.ssoDomains, { connection });
  await queue.upsertJobScheduler(
    'hourly-recheck',
    { pattern: SSO_DOMAIN_RECHECK_SCHEDULE, tz: 'UTC' },
    { name: 'recheck', opts: { attempts: 1 } },
  );
  // Concurrency 1: two checks of the same claim never race each other.
  const domainWorker = new Worker(
    QUEUES.ssoDomains,
    async (job) => {
      if (job.name === 'recheck') return verifier.recheckAll();
      const data = job.data as SsoDomainVerifyJob;
      const outcome = await verifier.check(data.tenantId, data.domainId, {
        type: 'request',
        actor: { type: 'user', id: data.requestedBy.id, email: data.requestedBy.email },
        requestId: data.requestId,
      });
      return { outcome };
    },
    { connection, concurrency: 1 },
  );
  domainWorker.on('failed', (job, err) =>
    console.error(`sso domain ${job?.name ?? 'job'} failed: ${err.message}`),
  );
  workers.push(domainWorker);
  closers.unshift(() => queue.close());
  console.log('sso domain verification: listening for checks, re-checking hourly');
} else {
  console.warn('sso domain verification is off: set DATABASE_URL.');
}

const shutdown = async (): Promise<void> => {
  await Promise.all(workers.map((w) => w.close()));
  for (const close of closers) await close();
  await connection.quit();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
