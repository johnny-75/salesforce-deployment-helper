#!/usr/bin/env node
/**
 * Audit export operations. In the worker image: node dist/audit-export/cli.js <command>. (runs where the worker runs; reads S3_* and DATABASE_URL):
 *   audit-export create-bucket     create S3_AUDIT_BUCKET with Object Lock if it is missing
 *   audit-export run               export every finished day not exported yet, now
 *   audit-export verify <tenantId> re-hash a tenant's stored files and check the chain
 */
import { Database } from '@sfdh/db';
import { AuditExporter } from './export.js';
import { S3AuditStore, s3AuditStoreOptions } from './store.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Add it to .env (see .env.example).`);
  return value;
}

async function main(): Promise<void> {
  const [command, arg] = process.argv.slice(2);
  const options = s3AuditStoreOptions();
  if (!options) throw new Error('S3_AUDIT_BUCKET is not set. Add it to .env (see .env.example).');
  const store = new S3AuditStore(options);

  if (command === 'create-bucket') {
    console.log(`Bucket "${options.bucket}": ${await store.createBucket()}.`);
    await store.assertReady();
    return;
  }

  const db = new Database({ url: requireEnv('DATABASE_URL') });
  try {
    const exporter = new AuditExporter(db, store, (m) => console.log(m));
    if (command === 'run') {
      const done = await exporter.run();
      console.log(`Exported ${done.length} day(s).`);
    } else if (command === 'verify' && arg) {
      const { days, problems } = await exporter.verify(arg);
      if (problems.length === 0) {
        console.log(`Chain intact: ${days} day(s) checked.`);
      } else {
        console.error(JSON.stringify(problems, null, 2));
        throw new Error(`Chain broken: ${problems.length} problem(s) in ${days} day(s).`);
      }
    } else {
      console.error('Usage: audit-export <create-bucket|run|verify <tenantId>>');
      process.exitCode = 1;
    }
  } finally {
    await db.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
