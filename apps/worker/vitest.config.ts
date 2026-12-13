import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Integration tests use DATABASE_URL / MIGRATE_DATABASE_URL (and S3_* for the S3 test):
// from CI env, or the local .env.
const rootEnv = new URL('../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 30_000 } });
