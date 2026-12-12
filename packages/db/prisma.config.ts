import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Local development keeps its settings in the repo-root .env; deployed images get real env vars.
const rootEnv = new URL('../../.env', import.meta.url);
if (!process.env.MIGRATE_DATABASE_URL && existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

// Migrations run as the schema owner. The app itself connects with DATABASE_URL as a
// non-owner role so that Postgres row-level security applies to every query it makes.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    // `prisma generate` needs no database, so a placeholder keeps it working without env vars.
    url: process.env.MIGRATE_DATABASE_URL ?? 'postgresql://unset@localhost:5432/unset',
  },
});
