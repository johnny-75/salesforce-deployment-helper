import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Integration tests use DATABASE_URL / MIGRATE_DATABASE_URL: from CI env, or the local .env.
const rootEnv = new URL('../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

export default defineConfig({
  test: {
    env: { NODE_ENV: 'test', AUTH_DEV_HEADER: 'true', APP_URL: 'https://app.test' },
  },
});
