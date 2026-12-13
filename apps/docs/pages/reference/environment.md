# Environment variables

## Local development

Set in `.env` at the repo root (copy `.env.example`).

| Variable                       | Used by            | Example                                                    | Description                                                                                                                         |
| ------------------------------ | ------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `API_PORT`                     | api                | `3000`                                                     | Port the API listens on.                                                                                                            |
| `DATABASE_URL`                 | api, worker, tests | `postgresql://sfdh_api:sfdh_api_local@localhost:5432/sfdh` | The app's login role. RLS applies to it. Must not be the owner.                                                                     |
| `MIGRATE_DATABASE_URL`         | `sfdh-db`, tests   | `postgresql://sfdh:sfdh@localhost:5432/sfdh`               | Schema owner, for migrations, role setup and seed data only.                                                                        |
| `REDIS_URL`                    | api, worker        | `redis://localhost:6379`                                   | Redis for job queues. The API queues SSO domain checks on it; required when `NODE_ENV=production`.                                  |
| `S3_ENDPOINT`                  | worker             | `http://localhost:8333`                                    | S3-compatible storage endpoint.                                                                                                     |
| `S3_ACCESS_KEY_ID`             | worker             | `sfdh`                                                     | S3 access key.                                                                                                                      |
| `S3_SECRET_ACCESS_KEY`         | worker             | `sfdh-local-secret`                                        | S3 secret key.                                                                                                                      |
| `S3_BACKUP_BUCKET`             | worker             | `sfdh-backups`                                             | Bucket for prod backups.                                                                                                            |
| `S3_REGION`                    | worker             | `eu-west-1`                                                | S3 region. Default `us-east-1`; SeaweedFS ignores it.                                                                               |
| `S3_AUDIT_BUCKET`              | worker             | `sfdh-audit`                                               | Bucket for the daily audit log export. Must have Object Lock. Unset: no export (the worker logs a warning).                         |
| `AUDIT_EXPORT_RETENTION_DAYS`  | worker             | `1`                                                        | How long each export is locked. Default 365. Use `1` locally.                                                                       |
| `AUDIT_EXPORT_LOCK_MODE`       | worker             | `GOVERNANCE`                                               | `COMPLIANCE` (default: nobody can delete early) or `GOVERNANCE` (an S3 admin can). Use `GOVERNANCE` locally.                        |
| `SSO_DNS_SERVERS`              | worker             | `1.1.1.1,8.8.8.8`                                          | DNS resolvers for SSO domain verification lookups, comma-separated. Empty (default): the system's resolvers.                        |
| `APP_URL`                      | api                | `http://localhost:8080`                                    | Web app base URL: invitation and password reset links, and where users land after SSO. Also read by `sfdh-db reset-password`.       |
| `API_PUBLIC_URL`               | api                | `http://localhost:3000`                                    | API base URL as browsers and IdPs reach it. SSO callback URLs are built from it. Required in production.                            |
| `AUTH_ENCRYPTION_KEY`          | api                | output of `openssl rand -base64 32`                        | 32-byte key (base64) encrypting TOTP and OIDC client secrets. Optional locally (a development key is used); required in production. |
| `SESSION_IDLE_TIMEOUT_MINUTES` | api                | `720`                                                      | Sessions end after this long without a request. Default 720 (12 hours).                                                             |
| `SESSION_MAX_AGE_HOURS`        | api                | `168`                                                      | Sessions end this long after sign-in, however active. Default 168 (7 days).                                                         |
| `SESSION_COOKIE_SECURE`        | api                | `true`                                                     | Set `false` only for plain-http setups not on `localhost`. Default `true`.                                                          |
| `TRUST_PROXY`                  | api                | `false`                                                    | `true` behind a reverse proxy, so client IPs come from `X-Forwarded-For`.                                                           |
| `AUTH_DEV_HEADER`              | api                | `true`                                                     | Also trust the `x-sfdh-user-id` header. Ignored when `NODE_ENV=production`.                                                         |
| `SEED_USER_PASSWORD`           | `sfdh-db seed`     | `local-demo-password`                                      | Password given to demo users that have none yet (at least 12 characters).                                                           |
| `CORS_ORIGINS`                 | api                | `https://preview.example`                                  | Comma-separated browser origins allowed to call the API. Empty: same origin only.                                                   |

## Server settings

Set in `/opt/sfdh/.env` on the server (template: `deploy/.env.example`). Generate passwords with `openssl rand -hex 32`. Use hex only: passwords go into database URLs.

| Variable                      | Required | Description                                                                                                                                                          |
| ----------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SITE_DOMAIN`                 | Yes      | Public domain, e.g. `staging.felizen.com`. DNS must point at the server.                                                                                             |
| `ACME_EMAIL`                  | Yes      | Let's Encrypt sends certificate expiry warnings here.                                                                                                                |
| `IMAGE_PREFIX`                | Yes      | `ghcr.io/<owner>/salesforce-deployment-helper`                                                                                                                       |
| `IMAGE_TAG`                   | Yes      | Commit SHA to run. Set by `deploy.sh` on every deploy.                                                                                                               |
| `POSTGRES_PASSWORD`           | Yes      | Password of the Postgres owner `sfdh`.                                                                                                                               |
| `APP_DB_PASSWORD`             | Yes      | Password of `sfdh_api`, the role the api and worker connect as. Added with tenant isolation.                                                                         |
| `S3_ACCESS_KEY_ID`            | Yes      | S3 access key.                                                                                                                                                       |
| `S3_SECRET_ACCESS_KEY`        | Yes      | S3 secret key.                                                                                                                                                       |
| `AUTH_ENCRYPTION_KEY`         | Yes      | `openssl rand -base64 32`. Encrypts TOTP and OIDC client secrets. Keep it stable: changing it makes every user re-enrol MFA and admins re-enter OIDC client secrets. |
| `CORS_ORIGINS`                | No       | Browser origins allowed to call the API cross-origin, such as the Lovable preview. Also allowed to make state-changing requests with a session cookie.               |
| `S3_AUDIT_BUCKET`             | No       | Audit export bucket. Default `sfdh-audit`. Must be created with Object Lock (see the runbook).                                                                       |
| `SSO_DNS_SERVERS`             | No       | Resolvers the worker uses to look up SSO domain verification records, e.g. `1.1.1.1,8.8.8.8`. Empty: the container's resolver.                                       |
| `AUDIT_EXPORT_RETENTION_DAYS` | No       | Days each daily audit export is locked. Default 365.                                                                                                                 |
| `AUDIT_EXPORT_LOCK_MODE`      | No       | Default `COMPLIANCE`: nobody can delete an export early. Keep it in production.                                                                                      |

The Compose file derives the rest: `DATABASE_URL`, `MIGRATE_DATABASE_URL`, `REDIS_URL`, `APP_URL` (`https://<SITE_DOMAIN>`), `API_PUBLIC_URL` (`https://<SITE_DOMAIN>/api`), `TRUST_PROXY=true` and `NODE_ENV=production`.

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
