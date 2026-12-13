# Local setup

Run the whole stack on your machine: Postgres, Redis and S3 in Docker; the API, worker, web app and docs with pnpm.

## Prerequisites

| Tool           | Version    | Check with       |
| -------------- | ---------- | ---------------- |
| Node.js        | 22 LTS     | `node -v`        |
| pnpm           | 10         | `pnpm -v`        |
| Docker Desktop | Any recent | `docker version` |
| Git            | Any        | `git --version`  |

Install pnpm with `npm install -g pnpm@10` if you don't have it.

## Steps

1. **Install dependencies.**
   ```bash
   pnpm install
   ```
2. **Create your settings file.** The defaults match `docker-compose.yml`.
   ```bash
   cp .env.example .env
   ```
3. **Start Postgres, Redis, S3 and Mailpit.** Mailpit catches every email the worker sends, so nothing leaves your machine.
   ```bash
   docker compose up -d
   ```
4. **Build everything.** This also generates the Prisma client.
   ```bash
   pnpm build
   ```
5. **Set up the database.** Applies migrations, creates the app's database role (`sfdh_api`) and loads demo data.
   ```bash
   pnpm db:setup
   ```
6. **Run the apps.**
   ```bash
   pnpm dev
   ```

| App     | URL                                 |
| ------- | ----------------------------------- |
| API     | http://localhost:3000               |
| Web app | http://localhost:8080               |
| Docs    | http://localhost:5175/docs/         |
| Mailpit | http://localhost:8025 (email inbox) |

## Try the API

Demo users sign in with email, the password from `SEED_USER_PASSWORD` (`local-demo-password` in `.env.example`) and an authenticator app; see [Sign-in, MFA and SSO](/modules/sign-in#local). If your `.env` predates sign-in, add `SEED_USER_PASSWORD` and run `pnpm db:seed` again.

For quick `curl` calls, local requests can also sign in with the `x-sfdh-user-id` header. Use a user ID from the demo data:

| User              | Tenant    | Role            | ID                                     |
| ----------------- | --------- | --------------- | -------------------------------------- |
| admin@acme.test   | Acme Corp | admin           | `01970000-0000-7000-8000-00000000a001` |
| rm@acme.test      | Acme Corp | release_manager | `01970000-0000-7000-8000-00000000a002` |
| dev@acme.test     | Acme Corp | developer       | `01970000-0000-7000-8000-00000000a003` |
| viewer@acme.test  | Acme Corp | viewer          | `01970000-0000-7000-8000-00000000a004` |
| admin@globex.test | Globex    | admin           | `01970000-0000-7000-8000-00000000b001` |

Globex also has `rm@`, `dev@` and `viewer@` users, with IDs ending `b002`, `b003` and `b004`.

```bash
curl -s -H 'x-sfdh-user-id: 01970000-0000-7000-8000-00000000a001' http://localhost:3000/v1/me
```

## Common commands

| Command               | What it does                                                  |
| --------------------- | ------------------------------------------------------------- |
| `pnpm dev`            | Runs the API, worker, web app and docs in watch mode.         |
| `pnpm test`           | All tests. Database tests run when Postgres is up and set up. |
| `pnpm lint`           | ESLint across the repo.                                       |
| `pnpm typecheck`      | Strict TypeScript check of every app and package.             |
| `pnpm format`         | Formats the repo with Prettier.                               |
| `pnpm db:setup`       | Migrations, app role and demo data.                           |
| `pnpm db:migrate`     | Applies pending migrations only.                              |
| `pnpm db:migrate:dev` | Creates a new migration after you edit `schema.prisma`.       |
| `pnpm docs:dev`       | Runs only this docs site.                                     |

## Troubleshooting

| Symptom                                              | Cause                                                         | Fix                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------- |
| `DATABASE_URL is not set` when the API starts        | No `.env` file                                                | `cp .env.example .env`                                    |
| `password authentication failed for user "sfdh_api"` | The app role doesn't exist yet                                | `pnpm db:setup`                                           |
| Every API call returns 401                           | No `x-sfdh-user-id` header, or `AUTH_DEV_HEADER` isn't `true` | Send the header; check `.env`.                            |
| Database tests show as skipped                       | `DATABASE_URL` / `MIGRATE_DATABASE_URL` not set               | Create `.env`, start Docker Compose, run `pnpm db:setup`. |
| `Cannot find module './generated/prisma/client.js'`  | Prisma client not generated                                   | `pnpm build` (or `pnpm turbo run generate`).              |
