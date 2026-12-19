import { Database } from '@sfdh/db';
import { GitHubAppProvider } from '@sfdh/git-client';
import { installLogRedaction } from '@sfdh/token-vault/redact';
import { keyProviderFromEnv, TokenVault } from '@sfdh/token-vault';
import { SecretReader } from '@sfdh/token-vault/reveal';
import type {
  EmailJob,
  GitInstallationSyncJob,
  OrgConnectionCheckJob,
  OrgTokenRevokeJob,
  ProdRetrievalJob,
  ReleaseManifestJob,
  SsoDomainVerifyJob,
} from '@sfdh/types';
import { ORG_HEALTH_SCHEDULE } from '@sfdh/types';
import { DelayedError, Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { AuditExporter } from './audit-export/export.js';
import { S3AuditStore, s3AuditStoreOptions } from './audit-export/store.js';
import { smtpConfigFromEnv } from './email/config.js';
import { SmtpMailer } from './email/mailer.js';
import { redactTokens } from './email/redact.js';
import { EmailSender } from './email/sender.js';
import { OrgConnectionChecker } from './org-connections/checker.js';
import { salesforceAppFromEnv } from './org-connections/config.js';
import { OrgTokenRevoker } from './org-connections/revoker.js';
import { OrgSessions } from './org-connections/org-sessions.js';
import { OrgHealthSweep } from './org-connections/sweep.js';
import { ProdRetriever } from './prod-retrievals/retriever.js';
import { S3MetadataStore, s3MetadataStoreOptions } from './prod-retrievals/store.js';
import { QUEUES } from './queues.js';
import { dnsOptionsFromEnv, dnsTxtResolver } from './sso-domains/dns.js';
import { SsoDomainVerifier } from './sso-domains/verifier.js';
import { githubAppFromEnv } from './git-installations/config.js';
import { GitInstallationSyncer } from './git-installations/syncer.js';
import { ReleaseManifestBuilder } from './releases/manifest-builder.js';

/**
 * The worker is the only process that talks to Salesforce, Git and S3.
 * Job processors are added per ticket (drift, validation, pre-flight, backup, deploy).
 */

// Before anything logs: tokens (and every secret a job has decrypted) are redacted from stdout/stderr.
installLogRedaction();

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

// Salesforce org connections: health checks (sign in with the stored refresh token, record the
// org, the connected user, missing permissions and API requests left) after connecting, on
// "Check again" and every 6 hours; and revoking a disconnected org's token at Salesforce.
if (db) {
  const keys = keyProviderFromEnv();
  const salesforceApp = salesforceAppFromEnv();
  const reader = new SecretReader(db, keys);
  const vault = new TokenVault(keys);
  const log = (m: string) => console.log(m);
  const checker = new OrgConnectionChecker(db, reader, vault, salesforceApp, log);
  const revoker = new OrgTokenRevoker(db, reader, vault, log);
  const queue = new Queue(QUEUES.orgConnections, { connection });
  const sweep = new OrgHealthSweep(db, queue);
  await queue.upsertJobScheduler(
    'health-sweep',
    { pattern: ORG_HEALTH_SCHEDULE, tz: 'UTC' },
    { name: 'sweep', opts: { attempts: 1 } },
  );
  const orgWorker = new Worker(
    QUEUES.orgConnections,
    async (job) => {
      const final = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (job.name === 'sweep') return sweep.run();
      if (job.name === 'revoke') {
        const data = job.data as OrgTokenRevokeJob;
        return { outcome: await revoker.revoke(data.tenantId, data.revocationId, { final }) };
      }
      const data = job.data as OrgConnectionCheckJob;
      return { outcome: await checker.check(data.tenantId, data.orgConnectionId, { final }) };
    },
    { connection, concurrency: 4 },
  );
  orgWorker.on('failed', (job, err) =>
    console.error(`org ${job?.name ?? 'job'} ${job?.id ?? ''} failed: ${err.message}`),
  );
  workers.push(orgWorker);
  closers.unshift(() => queue.close());
  if (!salesforceApp) {
    console.warn('org checks: SALESFORCE_CLIENT_ID is not set; checks will report it on each org.');
  }
  console.log('org connections: listening for checks and revocations, health sweep every 6 hours');
} else {
  console.warn('org checks are off: set DATABASE_URL.');
}

// Production retrievals: the production versions of a release's components (Metadata API
// retrieve in batches of 10,000, polled with backoff; listMetadata for who changed what), stored
// encrypted in S3. A retrieve's async ID is saved the moment Salesforce returns it, so a worker
// restarted mid-retrieve polls the same one. Low API requests park the job (delayed) until later.
if (db) {
  const keys = keyProviderFromEnv();
  const vault = new TokenVault(keys);
  const log = (m: string) => console.log(m);
  const sessions = new OrgSessions(db, new SecretReader(db, keys), vault, log);
  const storeOptions = s3MetadataStoreOptions();
  const store = storeOptions ? new S3MetadataStore(storeOptions) : null;
  if (store) {
    for (const problem of await store.ensureBucket()) console.warn(`prod retrievals: ${problem}`);
  } else {
    console.warn('prod retrievals: S3_METADATA_BUCKET is not set; retrievals will report it.');
  }
  const retriever = new ProdRetriever(db, sessions, vault, salesforceAppFromEnv(), store, { log });
  const retrievalWorker = new Worker(
    QUEUES.prodRetrievals,
    async (job, token) => {
      const data = job.data as ProdRetrievalJob;
      const final = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const result = await retriever.run(data.tenantId, data.retrievalId, { final });
      if (result.outcome === 'paused') {
        // Not a failed attempt: the job waits, then runs again from the top.
        await job.moveToDelayed(result.resumeAt.getTime(), token);
        throw new DelayedError();
      }
      return result;
    },
    // A worker that dies mid-retrieve leaves the job stalled; another worker picks it up and
    // resumes polling. Allow a few of those before BullMQ gives the job up.
    { connection, concurrency: 4, maxStalledCount: 3 },
  );
  retrievalWorker.on('failed', (job, err) => {
    if (!job) return;
    console.error(`prod retrieval ${job.id ?? ''} failed: ${err.message}`);
    // Out of tries (or lost to stalls): the retrieval must not stay "Retrieving" for ever.
    if (job.attemptsMade >= (job.opts.attempts ?? 1) || err.name !== 'RetryableRetrievalError') {
      const data = job.data as ProdRetrievalJob;
      void retriever
        .fail(data.tenantId, data.retrievalId, {
          code: 'prod_retrieval_error',
          cause: 'The retrieval stopped before it finished, after several tries.',
          fix: 'Choose Retrieve again. If it keeps happening, contact support with the release ID.',
        })
        .catch(() => {});
    }
  });
  workers.push(retrievalWorker);
  console.log(`prod retrievals: listening${store ? `, storing in bucket "${store.bucket}"` : ''}`);
} else {
  console.warn('prod retrievals are off: set DATABASE_URL.');
}

// GitHub App installations: after an install, a webhook or "Sync", list the repositories the
// installation can read (with an installation token minted per job, never stored) and reconcile.
if (db) {
  const githubApp = githubAppFromEnv();
  const syncer = new GitInstallationSyncer(
    db,
    githubApp ? new GitHubAppProvider(githubApp) : null,
    (m) => console.log(m),
  );
  const gitWorker = new Worker(
    QUEUES.gitInstallations,
    async (job) => {
      const data = job.data as GitInstallationSyncJob;
      const final = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return { outcome: await syncer.sync(data.tenantId, data.gitInstallationId, { final }) };
    },
    { connection, concurrency: 4 },
  );
  gitWorker.on('failed', (job, err) =>
    console.error(`git installation sync ${job?.id ?? 'job'} failed: ${err.message}`),
  );
  workers.push(gitWorker);
  if (!githubApp) {
    console.warn(
      'git installations: GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY are not set; syncs will report it.',
    );
  }
  console.log('git installations: listening for syncs');

  // Releases: work out the components a release changes from a Git diff of its base commit and
  // branch head, with one installation token per job.
  const builder = new ReleaseManifestBuilder(
    db,
    githubApp ? new GitHubAppProvider(githubApp) : null,
    (m) => console.log(m),
  );
  const releaseWorker = new Worker(
    QUEUES.releases,
    async (job) => {
      const data = job.data as ReleaseManifestJob;
      const final = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return {
        outcome: await builder.build(data.tenantId, data.releaseId, data.generation, { final }),
      };
    },
    { connection, concurrency: 4 },
  );
  releaseWorker.on('failed', (job, err) =>
    console.error(`release ${job?.name ?? 'job'} ${job?.id ?? ''} failed: ${err.message}`),
  );
  workers.push(releaseWorker);
  console.log('releases: listening for manifest builds');
} else {
  console.warn('git installation syncs and release manifests are off: set DATABASE_URL.');
}

// Email: every email the app sends (invitations first). The API queues jobs; this worker sends
// them over SMTP, retrying with backoff. Locally the defaults point at Mailpit.
if (db) {
  const smtp = smtpConfigFromEnv();
  const mailer = new SmtpMailer(smtp);
  const sender = new EmailSender(
    db,
    mailer,
    smtp.appUrl,
    (m) => console.log(redactTokens(m)),
    // A distinct prefix so log-based alerting (and the runbook) can match it.
    (m) => console.error(`ALERT email_sending_limit: ${redactTokens(m)}`),
  );
  const emailWorker = new Worker(
    QUEUES.email,
    async (job) =>
      sender.send(job.data as EmailJob, {
        attempt: job.attemptsMade + 1,
        maxAttempts: job.opts.attempts ?? 1,
      }),
    { connection, concurrency: 2 },
  );
  // The sender already logged the (redacted) reason for each failed attempt.
  emailWorker.on('error', (err) => console.error(`email worker: ${redactTokens(err.message)}`));
  workers.push(emailWorker);
  closers.push(async () => mailer.close());
  console.log(`email: sending through ${smtp.host}:${smtp.port} as ${smtp.from}`);
} else {
  console.warn('email is off: set DATABASE_URL.');
}

const shutdown = async (): Promise<void> => {
  await Promise.all(workers.map((w) => w.close()));
  for (const close of closers) await close();
  await connection.quit();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
