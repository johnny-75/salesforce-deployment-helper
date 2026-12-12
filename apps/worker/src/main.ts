import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { QUEUES } from './queues.js';

/**
 * The worker is the only process that talks to Salesforce, Git and S3.
 * Job processors are added per ticket (drift, validation, pre-flight, backup, deploy).
 */

// BullMQ 6 needs a ready-made client in ESM. Workers block on Redis, so retries per request must be unlimited.
const connection = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
});

const healthWorker = new Worker(QUEUES.health, async () => ({ status: 'ok' }), { connection });

healthWorker.on('ready', () => {
  console.log(`worker ready, listening on queue "${QUEUES.health}"`);
});

const shutdown = async (): Promise<void> => {
  await healthWorker.close();
  await connection.quit();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
