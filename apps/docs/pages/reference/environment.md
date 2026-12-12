# Environment variables

## Local development

Set in `.env` at the repo root (copy `.env.example`).

| Variable               | Used by            | Example                                                    | Description                                                                       |
| ---------------------- | ------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `API_PORT`             | api                | `3000`                                                     | Port the API listens on.                                                          |
| `DATABASE_URL`         | api, worker, tests | `postgresql://sfdh_api:sfdh_api_local@localhost:5432/sfdh` | The app's login role. RLS applies to it. Must not be the owner.                   |
| `MIGRATE_DATABASE_URL` | `sfdh-db`, tests   | `postgresql://sfdh:sfdh@localhost:5432/sfdh`               | Schema owner, for migrations, role setup and seed data only.                      |
| `REDIS_URL`            | api, worker        | `redis://localhost:6379`                                   | Redis for job queues.                                                             |
| `S3_ENDPOINT`          | worker             | `http://localhost:8333`                                    | S3-compatible storage endpoint.                                                   |
| `S3_ACCESS_KEY_ID`     | worker             | `sfdh`                                                     | S3 access key.                                                                    |
| `S3_SECRET_ACCESS_KEY` | worker             | `sfdh-local-secret`                                        | S3 secret key.                                                                    |
| `S3_BACKUP_BUCKET`     | worker             | `sfdh-backups`                                             | Bucket for prod backups.                                                          |
| `APP_URL`              | api                | `http://localhost:8080`                                    | Web app base URL, used in invitation links.                                       |
| `AUTH_DEV_HEADER`      | api                | `true`                                                     | Trust the `x-sfdh-user-id` header. Ignored when `NODE_ENV=production`.            |
| `CORS_ORIGINS`         | api                | `https://preview.example`                                  | Comma-separated browser origins allowed to call the API. Empty: same origin only. |

## Server settings

Set in `/opt/sfdh/.env` on the server (template: `deploy/.env.example`). Generate passwords with `openssl rand -hex 32`. Use hex only: passwords go into database URLs.

| Variable               | Required | Description                                                                                  |
| ---------------------- | -------- | -------------------------------------------------------------------------------------------- |
| `SITE_DOMAIN`          | Yes      | Public domain, e.g. `staging.felizen.com`. DNS must point at the server.                     |
| `ACME_EMAIL`           | Yes      | Let's Encrypt sends certificate expiry warnings here.                                        |
| `IMAGE_PREFIX`         | Yes      | `ghcr.io/<owner>/salesforce-deployment-helper`                                               |
| `IMAGE_TAG`            | Yes      | Commit SHA to run. Set by `deploy.sh` on every deploy.                                       |
| `POSTGRES_PASSWORD`    | Yes      | Password of the Postgres owner `sfdh`.                                                       |
| `APP_DB_PASSWORD`      | Yes      | Password of `sfdh_api`, the role the api and worker connect as. Added with tenant isolation. |
| `S3_ACCESS_KEY_ID`     | Yes      | S3 access key.                                                                               |
| `S3_SECRET_ACCESS_KEY` | Yes      | S3 secret key.                                                                               |
| `CORS_ORIGINS`         | No       | Browser origins allowed to call the API cross-origin, such as the Lovable preview.           |

The Compose file derives the rest: `DATABASE_URL`, `MIGRATE_DATABASE_URL`, `REDIS_URL`, `APP_URL` (`https://<SITE_DOMAIN>`) and `NODE_ENV=production`.

## CI

| Name                      | Kind                | Description                                       |
| ------------------------- | ------------------- | ------------------------------------------------- |
| `TURBO_TOKEN`             | Repository secret   | Optional Turborepo remote cache token             |
| `TURBO_TEAM`              | Repository variable | Optional Turborepo team                           |
| `STAGING_HOST`            | Repository variable | VPS IP. The deploy job is skipped until it's set. |
| `STAGING_USER`            | Repository variable | SSH user, `deploy`                                |
| `STAGING_DOMAIN`          | Repository variable | Shown as the environment URL in GitHub            |
| `STAGING_SSH_KEY`         | Environment secret  | Private deploy key                                |
| `STAGING_SSH_KNOWN_HOSTS` | Environment secret  | Pinned host key from `ssh-keyscan`                |
