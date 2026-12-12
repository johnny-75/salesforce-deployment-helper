# Overview

The Salesforce Prod Deployment Helper is a web app for Salesforce teams that use SFDX and Git. It checks a release before it reaches production, explains errors in plain language, warns before overwriting prod changes that are not in Git, and backs up prod before every deploy.

## Two ways to ship

| Mode               | Who deploys  | Flow                                                                                                                    |
| ------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| **A: Self-deploy** | The app      | The app runs checks. A release manager who did not create the release approves it. The app backs up prod, then deploys. |
| **B: CI gate**     | Your CI tool | CI calls the REST API or the `sfdh` CLI. Failed checks fail the job. CI deploys and reports the deploy back.            |

Both modes share one checks engine: drift detection, validation with readable errors, pre-flight org checks and a pre-deploy backup.

## How the code is organised

```
apps/
  web/            React + Vite front end (built in Lovable, synced into this repo)
  api/            NestJS (Fastify): auth, RBAC, releases and the public REST API
  worker/         BullMQ workers: the only code that talks to Salesforce, Git and S3
  cli/            sfdh CLI (oclif)
  docs/           This documentation site (VitePress)
packages/
  db/             Prisma schema, migrations, tenant-scoped database access
  types/          Shared types, including the roles and permissions matrix
  checks-engine/  Pure check logic: input -> findings
  sf-client/      Salesforce client (worker only)
  git-client/     Git provider client (worker only)
```

## How a request flows

1. The browser or CI calls the API under `/v1`. On staging the public URL is `https://staging.felizen.com/api/v1/...`.
2. The global auth guard identifies the user and checks that their role allows the action.
3. The API reads and writes Postgres inside a transaction scoped to the user's tenant. Row-level security hides every other tenant's rows.
4. Work that touches Salesforce, Git or S3 goes onto a Redis queue. Only the worker processes it.

## Rules that always hold

- Only the worker calls Salesforce, Git or S3. ESLint blocks those imports everywhere else.
- Every tenant-owned table has `tenant_id` and a Postgres row-level security policy.
- Every error a user sees includes a cause and a next step.
- One deploy or validation per Salesforce org at a time.
- A release creator can never approve their own release.
- Every action that affects production writes an audit event.

## Design documents

- [Product requirements](https://claude.ai/artifact/Kg3ar4LUCXXFzuGVMcdyYo)
- [Technical architecture](https://claude.ai/artifact/H2xg1QW2vh6ywf1NYoUDcK)
- [Security and compliance design](https://claude.ai/artifact/6EG4WUsy6uhEUazYxgEXYS)
- [MVP delivery plan](https://claude.ai/artifact/RfadVy44PixAn2e7j3bSBh)
- [MVP backlog](https://claude.ai/artifact/NcCKonBhLBJZ3icqw2sGFX), also in `backlog/` in the repo
