# Salesforce Prod Deployment Helper

A web app for Salesforce development teams using SFDX and Git. It stops production deployments from failing or breaking prod.

Before a release ships, it:

- checks the release against production,
- explains deployment errors in plain language,
- warns before overwriting production changes that are not in Git,
- backs up production before every deploy.

> **Status:** Early development. The platform (monorepo, CI, staging) and tenancy and access (workspaces, users, roles, row-level security) are done; features are being built in roadmap order. See [Roadmap](#roadmap).

## Documentation

**http://localhost:5175/docs/** (run `pnpm docs:dev`) covers every module (purpose, prerequisites, technical design, setup), the API reference with sample requests and responses, environment variables and the deployment runbook. It is updated as each feature ships.

The source is in [`apps/docs`](apps/docs). Once staging is deployed, the site will also be served at https://staging.felizen.com/docs/.

## How it works

There are two ways to ship. Both use the same checks engine.

| Mode               | Who deploys  | Flow                                                                                                                                                                 |
| ------------------ | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A: Self-deploy** | The app      | The app runs checks. A release manager who did not create the release approves it. The app backs up prod, re-checks drift, then quick-deploys the validated package. |
| **B: CI gate**     | Your CI tool | CI calls the REST API or the `sfdh` CLI. Failed checks fail the job. CI runs the deploy and reports it back to the app.                                              |

A **blocker** stops Mode A and fails Mode B. Only a release manager can override a blocker, and they must give a reason.

## Checks

1. **Drift detection.** Retrieves the prod versions of the release's components, normalises the XML and compares them with the _last deployed commit_. Reports who changed what in prod and when.
2. **Validation with readable errors.** Runs a check-only deploy with `RunLocalTests` or `RunSpecifiedTests`. Errors are grouped and explained by a rules-based error explainer. The validation ID is stored for quick deploy (valid for 10 days).
3. **Pre-flight org checks.** Scheduled or running Apex on release classes, a deploy already in progress, the flow activation setting, managed package versions, package size (10,000 files / ~39 MB) and API version.
4. **Pre-deploy backup.** A deployable package of the current prod versions, stored write-once in S3 with a SHA-256 checksum.

Each check returns findings in this shape:

```ts
{ check, severity: "pass" | "warning" | "blocker", component, cause, fix }
```

## Architecture

TypeScript everywhere, Node 22 LTS, in a pnpm + Turborepo monorepo.

```
apps/
  web/            React + Vite, TanStack Query, Tailwind. Live progress over server-sent events.
  api/            NestJS (Fastify). Auth, RBAC, releases and the public REST API.
  worker/         BullMQ workers on Redis. The only code that talks to Salesforce, Git and S3.
  cli/            sfdh CLI (oclif), plus a GitHub Action that wraps it.
  docs/           Documentation site (VitePress), served at /docs/.
packages/
  db/             Prisma schema, migrations, tenant-scoped database access (row-level security).
  checks-engine/  Pure check logic: input -> findings.
  sf-client/      jsforce v3 + @salesforce/source-deploy-retrieve.
  git-client/     Octokit via a GitHub App, behind a provider interface.
  types/          Shared types.
backlog/          MVP backlog, one file per epic (E1-E8).
```

**Infrastructure:** PostgreSQL 16 with Prisma, Redis, S3-compatible storage, AWS KMS. Hosted on AWS ECS Fargate, RDS and ElastiCache. Local development uses Docker Compose (Postgres, Redis, SeaweedFS for S3).

### Salesforce APIs used

| Need                       | API                                                               |
| -------------------------- | ----------------------------------------------------------------- |
| Retrieve prod metadata     | Metadata API `retrieve` + `checkRetrieveStatus`                   |
| Who changed a component    | Metadata API `listMetadata`                                       |
| Validate                   | Metadata API `deploy` with `checkOnly: true`, `checkDeployStatus` |
| Quick deploy               | `deployRecentValidation`                                          |
| Scheduled and running jobs | SOQL on `CronTrigger`, `AsyncApexJob`                             |
| Flow activation setting    | `readMetadata` on `FlowSettings`                                  |
| Installed packages         | Tooling API `InstalledSubscriberPackage`                          |
| Org limits                 | REST `/limits`                                                    |

Salesforce orgs connect with OAuth 2.0 web server flow + PKCE, using only the `api` and `refresh_token` scopes. We recommend a dedicated integration user.

## Security and safety guarantees

- Only workers call Salesforce, Git or S3. The API enqueues jobs and streams progress.
- One deploy or validation per org at a time, enforced with a Redis lock keyed by org ID.
- The Salesforce async ID is stored as soon as a job starts. A restarted worker resumes polling and never starts the deploy again.
- Tokens use per-tenant KMS envelope encryption (AES-256-GCM). They are decrypted in memory per job and never logged.
- Every table carries `tenant_id`, enforced by Postgres row-level security.
- No Mode A deploy without a completed backup and a fresh drift re-check.
- A release creator can never approve their own release.
- Every action that affects production writes an append-only audit event.
- Every error shown to users includes a cause and a next step.

## Mode B API

| Endpoint                               | Purpose                                                          |
| -------------------------------------- | ---------------------------------------------------------------- |
| `POST /v1/projects/{id}/check-runs`    | Start a check run for a commit SHA.                              |
| `GET /v1/check-runs/{id}`              | Status, findings summary, `result: pass \| fail` and report URL. |
| `POST /v1/check-runs/{id}/deployments` | CI reports the deploy it ran.                                    |

Authenticate with a project-scoped API token or a GitHub Actions OIDC token exchange. All `POST` requests accept an `Idempotency-Key` header.

## Getting started

Prerequisites: Node 22 LTS, pnpm 10 (`npm install -g pnpm@10`), Docker Desktop.

```bash
pnpm install
cp .env.example .env
docker compose up -d   # Postgres, Redis, SeaweedFS (S3)
pnpm build
pnpm db:setup          # migrations, the app's database role, demo data
```

| Command                           | What it does                                       |
| --------------------------------- | -------------------------------------------------- |
| `pnpm dev`                        | Runs the API (:3000), worker and web app (:8080).  |
| `pnpm test`                       | Unit tests in every app and package (Vitest).      |
| `pnpm lint`                       | ESLint across the repo.                            |
| `pnpm typecheck`                  | Strict TypeScript check of every app and package.  |
| `pnpm format`                     | Formats the repo with Prettier.                    |
| `pnpm docs:dev`                   | Runs the documentation site (:5175/docs/).         |
| `pnpm db:migrate:dev`             | Creates a migration after editing `schema.prisma`. |
| `node apps/cli/bin/run.js --help` | Runs the `sfdh` CLI from source after a build.     |

The worker needs Redis, so start Docker Compose before `pnpm dev`.

The API connects as `sfdh_api`, a role that Postgres row-level security applies to, so each request sees only its own tenant's rows. Every new tenant-owned table needs a `tenant_id` column and an RLS policy in its migration; a test fails if one is missing. Until SSO sign-in is added, local requests sign in with the `x-sfdh-user-id` header, using a user ID from [the seed data](packages/db/src/seed.ts), for example `01970000-0000-7000-8000-00000000a001` (Acme admin).

## Roadmap

Seven two-week sprints. Tickets are numbered `SFDH-<epic><nn>` and are listed in [`backlog/`](backlog/).

| Sprint | Focus                                         | Epics                                    |
| ------ | --------------------------------------------- | ---------------------------------------- |
| S0     | Foundations                                   | [E1](backlog/E1.md)                      |
| S1     | Connections (Salesforce, GitHub, token vault) | [E2](backlog/E2.md)                      |
| S2     | Drift detection                               | [E3](backlog/E3.md)                      |
| S3     | Validation + error explainer, org deploy lock | [E4](backlog/E4.md), SFDH-704            |
| S4     | Pre-flight checks + backup                    | [E5](backlog/E5.md), [E6](backlog/E6.md) |
| S5     | Mode A self-deploy + Mode B CI gate           | [E7](backlog/E7.md), [E8](backlog/E8.md) |
| S6     | Hardening and launch                          |                                          |

## Contributing

- TypeScript strict mode, ESLint and Prettier.
- Unit tests for all checks-engine logic. Golden-file tests for the metadata normaliser, per metadata type. Integration tests against reference Salesforce orgs for anything that calls Salesforce.
- Conventional commits. Pull requests need passing lint, type-check and tests.
- Build tickets in order and respect each ticket's "Depends on".
