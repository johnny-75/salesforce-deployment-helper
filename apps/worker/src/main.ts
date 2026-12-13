import { Database } from '@sfdh/db';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { AuditExporter } from './audit-export/export.js';
import { S3AuditStore, s3AuditStoreOptions } from './audit-export/store.js';
import { QUEUES } from './queues.js';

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

// Daily audit export: 00:15 UTC, once the previous UTC day is closed.
const AUDIT_EXPORT_SCHEDULE = '15 0 * * *';
const storeOptions = s3AuditStoreOptions();
const databaseUrl = process.env.DATABASE_URL;
if (storeOptions && databaseUrl) {
  const db = new Database({ url: databaseUrl });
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
  closers.push(
    () => queue.close(),
    () => db.close(),
  );
  console.log(`audit export scheduled daily at 00:15 UTC to bucket "${storeOptions.bucket}"`);
} else {
  console.warn(
    'audit export is off: set S3_AUDIT_BUCKET and DATABASE_URL to write the daily export.',
  );
}

const shutdown = async (): Promise<void> => {
  await Promise.all(workers.map((w) => w.close()));
  for (const close of closers) await close();
  await connection.quit();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
