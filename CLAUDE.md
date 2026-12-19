# Salesforce Prod Deployment Helper

A web app for Salesforce dev teams (SFDX + Git) that stops production deployments from failing or breaking prod. It checks a release before it ships, explains errors in plain language, warns before overwriting prod changes that are not in Git, and backs up prod before every deploy.

Full design docs (claude.ai):

- PRD: https://claude.ai/artifact/Kg3ar4LUCXXFzuGVMcdyYo
- Technical Architecture: https://claude.ai/artifact/H2xg1QW2vh6ywf1NYoUDcK
- MVP Delivery Plan: https://claude.ai/artifact/RfadVy44PixAn2e7j3bSBh
- Security & Compliance Design: https://claude.ai/artifact/6EG4WUsy6uhEUazYxgEXYS
- MVP Backlog (47 tickets): https://claude.ai/artifact/NcCKonBhLBJZ3icqw2sGFX — also in `backlog/E1.md` … `backlog/E8.md` in the project; post-MVP tickets in `backlog/E9.md`

## Product in one screen

Two ways to ship, one shared checks engine:

- **Mode A, self-deploy:** the app runs checks, a release manager (not the release creator) approves, the app backs up prod and quick-deploys the validated package.
- **Mode B, CI gate:** CI calls the REST API or `sfdh` CLI; failed checks fail the job; the CI tool runs the deploy and reports it back.

MVP checks:

1. **Drift detection** — retrieve prod versions of release components, normalise XML, compare with the _last deployed commit_ (not the release head); report who changed what in prod and when.
2. **Validation with readable errors** — check-only deploy (`checkOnly: true`) with RunLocalTests or RunSpecifiedTests; every error grouped and explained by a rules-based error explainer; validation ID stored for quick deploy (valid 10 days).
3. **Pre-flight org checks** — scheduled/running Apex on release classes, deploy already running, flow activation setting, managed package versions, size (10,000 files / ~39 MB), API version.
4. **Pre-deploy backup** — deployable package of current prod versions, write-once in S3 with SHA-256.

Blockers stop Mode A and fail Mode B unless a release manager overrides with a reason.

## Tech stack

- TypeScript everywhere, Node 22 LTS, pnpm workspaces + Turborepo.
- `apps/web` React + Vite, TanStack Router + Query, Tailwind v4 + shadcn/ui; live progress via server-sent events.
- `apps/api` NestJS (Fastify); auth, RBAC, releases, public REST API.
- `apps/worker` BullMQ workers on Redis; the ONLY code that talks to Salesforce, Git and S3.
- `apps/cli` `sfdh` CLI (oclif), plus a GitHub Action wrapping it.
- `packages/checks-engine` pure check logic: input → findings `{check, severity: pass|warning|blocker, component, cause, fix}`.
- `packages/sf-client` jsforce v3 + `@salesforce/source-deploy-retrieve` (SDR) for manifests, retrieve and deploy.
- `packages/git-client` Octokit via a GitHub App; provider interface for GitLab, Bitbucket and Azure DevOps later.
- `packages/types` shared types.
- PostgreSQL 16 + Prisma; S3-compatible storage; AWS KMS; AWS ECS Fargate, RDS, ElastiCache.
- Local dev: Docker Compose (Postgres, Redis, SeaweedFS for S3).

## Salesforce API usage

| Need                    | API                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| Retrieve prod metadata  | Metadata API `retrieve` + `checkRetrieveStatus`                                                    |
| Who changed a component | Metadata API `listMetadata` (`lastModifiedBy`, `lastModifiedDate`)                                 |
| Validate                | Metadata API `deploy` with `checkOnly: true`, poll `checkDeployStatus` with `includeDetails: true` |
| Quick deploy            | `deployRecentValidation` with stored validation ID                                                 |
| Scheduled/running jobs  | SOQL on `CronTrigger`, `AsyncApexJob`                                                              |
| Flow activation setting | `readMetadata` on `FlowSettings`                                                                   |
| Installed packages      | Tooling API `InstalledSubscriberPackage`                                                           |
| Org limits              | REST `/limits`                                                                                     |

OAuth 2.0 web server flow with PKCE, scopes `api` and `refresh_token` only. Recommend a dedicated integration user.

## Data model (every table has `tenant_id`, enforced by Postgres RLS)

Tenant, User (roles: admin, release_manager, developer, viewer), OrgConnection, RepoConnection, Project, Release, CheckRun, Finding, Validation, Backup, Deployment (executor app|ci), AuditEvent (append-only).

Release states (Mode A): `draft → checking → ready → approved → backing_up → deploying → deployed | failed`; any blocker returns to `draft`.

## Mode B API

- `POST /v1/projects/{id}/check-runs` — start a run for a commit SHA.
- `GET /v1/check-runs/{id}` — status, findings summary, `result: pass | fail`, report URL.
- `POST /v1/check-runs/{id}/deployments` — CI reports the deploy it ran.
- Auth: project-scoped hashed API tokens, or GitHub Actions OIDC exchange. All POSTs accept `Idempotency-Key`.

## Rules that must always hold

- Only workers call Salesforce/Git/S3; the API enqueues jobs and streams progress.
- One deploy or validation per org at a time (Redis lock keyed by org ID).
- Store the Salesforce async ID (deploy/retrieve) on the job immediately; a restarted worker resumes polling, never restarts.
- Tokens: per-tenant KMS envelope encryption (AES-256-GCM), decrypted in memory per job, never logged (redact at the logger).
- No Mode A deploy without a completed backup and a fresh drift re-check.
- The release creator can never approve their own release.
- Every prod-affecting action writes an AuditEvent.
- Errors shown to users always include a cause and a next step.

## Delivery

7 two-week sprints: S0 Foundations, S1 Connections, S2 Drift, S3 Validation + error explainer, S4 Pre-flight + backup, S5 Mode A + Mode B, S6 hardening and launch. Tickets use `SFDH-<epic><nn>` (e.g. SFDH-301 = E3). Build in ticket order and respect each ticket's "Depends on". Note: build the org lock (SFDH-704) in Sprint 3, because validation (SFDH-401) needs it. Roles per project (SFDH-206) is built in Sprint 2, so approvals (SFDH-702) and overrides (SFDH-506) use its per-project permission guard from the start.

## Conventions

- The web app is built by hand in this repo together with each ticket's backend work (no Lovable). Keep its look and feel, make every screen work on phones (360 px and up) as well as desktop, and reuse its shared components and hooks: see `apps/web/CLAUDE.md`. Backend patterns and shared helpers (job queues, errors, redirects): see `apps/api/CLAUDE.md`. When a pattern appears a second time, extract it into a shared component/helper and list it in that file.
- Performance is a priority on both sides: small bundles, no needless requests or re-renders, paginated lists, indexed queries, no N+1 queries, and slow work in workers. The rules are in the "Performance" sections of `apps/web/CLAUDE.md` and `apps/api/CLAUDE.md`.
- TypeScript strict; ESLint + Prettier; unit tests for all checks-engine logic; integration tests against reference Salesforce orgs for anything that calls Salesforce.
- Golden-file tests for the metadata normaliser, per metadata type.
- Conventional commits; PRs need passing lint, type-check and tests.
- Every finished ticket updates the docs site (`apps/docs`; run locally with `pnpm docs:dev` at http://localhost:5175/docs/, and served at https://staging.felizen.com/docs/ once staging is deployed) in the same PR: module page, API reference with real sample requests/responses and a table for every field, environment variables, runbook steps, and a release-notes row. Name docs pages, headings and release notes by feature/module, never by ticket number. See `apps/docs/pages/guide/writing-docs.md`.
