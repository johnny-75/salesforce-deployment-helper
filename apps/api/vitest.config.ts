import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Integration tests use DATABASE_URL / MIGRATE_DATABASE_URL: from CI env, or the local .env.
const rootEnv = new URL('../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

export default defineConfig({
  test: {
    // Password hashing is deliberately slow (scrypt), and sign-in tests hash many times.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    env: {
      NODE_ENV: 'test',
      AUTH_DEV_HEADER: 'true',
      APP_URL: 'https://app.test',
      API_PUBLIC_URL: 'https://api.test',
      // The test suite's fake OIDC identity provider runs on plain http.
      AUTH_OIDC_ALLOW_HTTP: 'true',
    },
  },
});
