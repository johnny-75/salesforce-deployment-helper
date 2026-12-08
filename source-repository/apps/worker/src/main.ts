import { Worker } from 'bullmq';
import { QUEUES } from './queues.js';

/**
 * The worker is the only process that talks to Salesforce, Git and S3.
 * Job processors are added per ticket (drift, validation, pre-flight, backup, deploy).
 */
const redisUrl = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
const connection = {
  host: redisUrl.hostname,
  port: Number(redisUrl.port || 6379),
  ...(redisUrl.password ? { password: decodeURIComponent(redisUrl.password) } : {}),
};

const healthWorker = new Worker(QUEUES.health, async () => ({ status: 'ok' }), { connection });

healthWorker.on('ready', () => {
  console.log(`worker ready, listening on queue "${QUEUES.health}"`);
});

const shutdown = async (): Promise<void> => {
  await healthWorker.close();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
