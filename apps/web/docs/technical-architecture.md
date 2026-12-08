# Salesforce Prod Deployment Helper - Technical Architecture

Dec 9, 2026 · @Johnson

## Summary

The app is a TypeScript monorepo: a React web app and a Node API in
front, and a pool of background workers that do all Salesforce and Git
work through a job queue. Every check (drift, pre-flight, validation,
backup) is a job in one shared checks engine, so the web UI (Mode A) and
the CI API and CLI (Mode B) run exactly the same logic.

**Key decisions**

1.  **Workers, not request handlers, talk to Salesforce.** Deploys and
    test runs take minutes to hours; the API only enqueues jobs and
    streams progress.

2.  **One checks engine for both modes.** Mode A and Mode B differ only
    in who triggers the run and who executes the final deploy.

3.  **Metadata API for deploys and retrieves, Tooling API for org
    state.** Deploy, retrieve and validation use the Metadata API; job
    status, dependencies and settings use the Tooling and REST APIs.

4.  **Backups are immutable deployable packages** in object storage,
    written before every prod deploy.

5.  **Multi-tenant from day one** with tenant ID on every row and
    per-tenant encryption keys for Salesforce and Git tokens.

## System context

<img src="media/image1.png" style="width:6in;height:4.34821in"
alt="system context · web, API, queue, workers, external systems" />

system context · web, API, queue, workers, external systems

The web app and the CI runner both call the same API; the API only
stores state and enqueues jobs, and the workers are the only part that
talks to Salesforce, Git and backup storage.

## Tech stack

| Layer             | Choice                                                                  | Why                                                                                                |
| ----------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Language          | TypeScript everywhere (Node 22 LTS)                                     | One language across UI, API, workers and CLI; shared types for check results                       |
| Monorepo          | pnpm workspaces + Turborepo                                             | Shared packages: checks-engine, sf-client, git-client, types                                       |
| Web app           | React + Vite, TanStack Query, Tailwind                                  | Fast SPA; live job progress via server-sent events                                                 |
| API               | NestJS (Fastify adapter)                                                | Modules, guards and DI suit a multi-tenant API with RBAC                                           |
| Salesforce client | jsforce v3 + @salesforce/source-deploy-retrieve                         | SDR converts SFDX source format to Metadata API packages, the same library the Salesforce CLI uses |
| Git client        | Octokit (GitHub App) first; provider interface for GitLab and Bitbucket | Fine-grained repo access through app installations                                                 |
| Job queue         | BullMQ on Redis                                                         | Retries, delays, concurrency limits per org, repeatable jobs                                       |
| Database          | PostgreSQL 16 + Prisma                                                  | Relational release history; row-level tenant isolation                                             |
| Object storage    | S3-compatible                                                           | Backups, retrieved metadata, reports                                                               |
| XML diff          | Custom normaliser + fast-xml-parser                                     | Sorts and strips noise before comparing metadata                                                   |
| CLI               | Node package sfdh (oclif)                                               | Same framework as the Salesforce CLI; used by CI                                                   |
| Hosting           | Containers on AWS (ECS Fargate), RDS, ElastiCache, S3, KMS              | Managed services; KMS for per-tenant keys                                                          |
| Observability     | OpenTelemetry, structured logs, Sentry                                  | Trace a release from UI click to Salesforce call                                                   |

## Components

| Component                 | Responsibility                                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Web app                   | Projects, releases, check reports, drift diffs, approvals, settings; subscribes to job progress                                   |
| API service               | Auth, RBAC, tenants, projects, releases; enqueues jobs; public REST API for Mode B; webhooks                                      |
| Auth service (module)     | App login (SSO via OIDC), Salesforce OAuth web server flow, GitHub App installation callbacks                                     |
| Checks engine (package)   | Pure logic for each check: input (manifest, retrieved metadata, org state) → findings with severity, cause and fix                |
| Job workers               | Run jobs: retrieve, diff, pre-flight, validate, back up, deploy; one queue per job type; concurrency 1 per target org for deploys |
| Error explainer (package) | Maps Metadata API error codes and messages to causes and fixes from a versioned rules file                                        |
| Token vault (module)      | Encrypts and decrypts Salesforce and Git tokens with per-tenant KMS data keys; refreshes Salesforce tokens                        |
| CLI sfdh                  | Mode B client: starts a check run, waits, prints a summary, exits non-zero on blockers                                            |
| GitHub Action             | Thin wrapper around the CLI for GitHub Actions                                                                                    |

## Salesforce integration

The Metadata API carries all deploy and retrieve traffic; the Tooling
and REST APIs answer questions about org state.

| Feature                                | API          | Calls                                                                                           |
| -------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------- |
| Retrieve prod metadata (drift, backup) | Metadata API | retrieve with a manifest built from the release, polled with checkRetrieveStatus                |
| Who changed what in prod               | Metadata API | listMetadata for lastModifiedBy and lastModifiedDate per component                              |
| Validation                             | Metadata API | deploy with checkOnly: true and testLevel, polled with checkDeployStatus (includeDetails: true) |
| Quick deploy                           | Metadata API | deployRecentValidation with the stored validation ID                                            |
| Deploy (Mode A), rollback              | Metadata API | deploy of the release or backup package                                                         |
| Scheduled and running jobs             | REST (SOQL)  | CronTrigger, AsyncApexJob joined to ApexClass names in the release                              |
| Flow activation setting                | Metadata API | readMetadata on FlowSettings                                                                    |
| Installed packages                     | Tooling API  | InstalledSubscriberPackage with versions                                                        |
| Running deployments                    | Metadata API | Deploy status of the org's in-progress DeployRequest                                            |
| Org limits                             | REST         | /limits before large jobs (API requests remaining)                                              |
| Dependencies (Phase 2)                 | Tooling API  | MetadataComponentDependency, plus own parsing                                                   |

All calls use the API version set on the project (defaulting to the
latest the org supports), and the integration user needs “Modify
Metadata Through Metadata API Functions”, “Author Apex” (for test runs)
and “View Setup and Configuration”.

## How each check works

### Drift detection

1.  Build the release manifest from the Git diff between the last
    deployed commit and the release branch head (SDR ComponentSet).

2.  Retrieve those components from prod.

3.  Normalise both sides: sort XML elements, strip noise fields and
    whitespace, convert to SFDX source format.

4.  Compare prod against the **last deployed commit** (not the release
    head): a difference there means someone changed prod outside source
    control.

5.  Attach lastModifiedBy and lastModifiedDate to each drift finding and
    store a diff for the UI.

### Pre-flight checks

Each check is a small function over org state with a severity:

| Check                     | Blocker when                                                              |
| ------------------------- | ------------------------------------------------------------------------- |
| Scheduled or running Apex | A CronTrigger or running AsyncApexJob references a class in the release   |
| Running deployment        | Another deploy is in progress on the org                                  |
| Flow activation           | Flows are in the release and the org would deploy them inactive (warning) |
| Managed packages          | A package the release depends on is missing or older in prod              |
| Size                      | More than 10,000 files or a zip near 39 MB                                |
| API version               | Release components exceed the org's supported API version                 |

### Validation

A check-only deploy runs with the chosen test level. The worker polls
deploy status, stores every component failure and test failure, and
passes them to the error explainer. A successful validation stores its
ID and expiry (10 days, or earlier if prod changes).

### Backup

Right before a deploy, the worker retrieves the prod version of every
component in the release, plus the destructive list, packages it as a
deployable zip with a manifest, writes it to object storage with a
SHA-256 checksum, and links it to the release. Backups are write-once.

## Deployment modes

### Mode A: self-deploy

A release moves through fixed states; any blocker sends it back to
draft.

1.  draft → developer creates a release from a branch.

2.  checking → drift, pre-flight and validation jobs run.

3.  ready → all checks pass or are overridden with a reason.

4.  approved → a release manager approves (cannot be the person who
    created the release).

5.  backing_up → backup job writes the pre-deploy package.

6.  deploying → quick deploy with the validation ID, or a full deploy if
    it expired; drift is re-checked first.

7.  deployed or failed → result, timing and links stored; notification
    sent.

### Mode B: CI gate

The CI tool calls the same engine and owns the deploy.

| Endpoint                             | Purpose                                                                                |
| ------------------------------------ | -------------------------------------------------------------------------------------- |
| POST /v1/projects/{id}/check-runs    | Start a run for a commit SHA; body sets checks, test level and whether to back up      |
| GET /v1/check-runs/{id}              | Status, findings summary, result: pass \| fail, report URL                             |
| POST /v1/check-runs/{id}/deployments | CI reports the deploy it ran (deploy ID, result) so the release history stays complete |

Auth is a project-scoped API token or, on GitHub Actions, OIDC token
exchange (no stored secret). The CLI wraps these calls:

sfdh check --project acme-crm --sha \$GITHUB_SHA --backup --fail-on
blocker  
sf project deploy quick --job-id \$(sfdh validation-id)  
sfdh report-deploy --run \$SFDH_RUN_ID --deploy-id \$DEPLOY_ID

In Mode B the CI runner holds its own Salesforce credentials for the
deploy; the app needs read and validate access only.

## Data model

Every table carries tenant_id, and Postgres row-level security enforces
it.

| Entity         | Key fields                                                                                         | Notes                                            |
| -------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Tenant         | id, name, plan, kms_key_id                                                                         | One per customer company                         |
| User           | id, tenant_id, email, role                                                                         | Roles: admin, release_manager, developer, viewer |
| OrgConnection  | id, org_id, instance_url, type (prod/sandbox), encrypted_refresh_token, integration_username       | Token encrypted with the tenant key              |
| RepoConnection | id, provider, installation_id, repo_full_name                                                      | GitHub App installation                          |
| Project        | id, repo_id, prod_org_id, validation_org_ids, branch_pattern, api_version, mode (A/B/both), policy | Policy: test level, override rules               |
| Release        | id, project_id, branch, commit_sha, base_sha, state, created_by, approved_by                       | State machine in Mode A                          |
| CheckRun       | id, release_id, trigger (ui/api), status, result, started_at, finished_at                          | One per run of the engine                        |
| Finding        | id, check_run_id, check, severity, component, cause, fix, override_reason                          | Drift, pre-flight and validation results         |
| Validation     | id, check_run_id, sf_deploy_id, expires_at, coverage                                               | Used for quick deploy                            |
| Backup         | id, release_id, storage_key, sha256, component_count                                               | Write-once                                       |
| Deployment     | id, release_id, sf_deploy_id, executor (app/ci), status, result_json                               | Mode A and Mode B both write here                |
| AuditEvent     | id, actor, action, target, ip, at                                                                  | Append-only                                      |

## Scalability, reliability and limits

- **One deploy per org at a time.** A Redis lock keyed by org ID guards
  deploy and validation jobs; a second request waits in the queue with a
  visible position.

- **Long jobs survive restarts.** Jobs store the Salesforce async ID
  (deploy or retrieve ID) as soon as they get it; a restarted worker
  resumes polling instead of starting over.

- **Polling with backoff.** Status polls start at 5 seconds and back off
  to 60 seconds; total timeout is configurable per project (default 6
  hours).

- **API limits.** Workers read /limits before large retrieves and pause
  a tenant's jobs below 10% of daily API requests remaining.

- **Large releases.** Retrieves are split into batches under the
  10,000-component limit and merged before diffing.

- **Idempotency.** Every API mutation takes an idempotency key; CI
  retries never start two runs or two deploys.

- **Horizontal scaling.** API and workers are stateless containers;
  worker count scales on queue depth.

## Environments, CI/CD and observability

| Environment | Purpose                                | Salesforce orgs used                                  |
| ----------- | -------------------------------------- | ----------------------------------------------------- |
| Local       | Docker Compose: Postgres, Redis, MinIO | Developer Edition orgs and scratch orgs               |
| Staging     | Full stack on AWS, seeded tenants      | A Partner Business Org with sandboxes that mimic prod |
| Production  | Multi-AZ on AWS                        | Customer orgs                                         |

- **CI for the app:** GitHub Actions runs lint, unit tests, integration
  tests against a scratch org, and builds images; merges to main deploy
  to staging, tagged releases to production.

- **Contract tests:** a nightly suite runs every check against reference
  orgs; it also runs on Salesforce preview sandboxes before each of the
  three yearly platform releases.

- **Observability:** OpenTelemetry traces link a UI action → API → job →
  Salesforce call; dashboards for queue depth, job duration, Salesforce
  error rate per tenant; alerts on failed backups and stuck deploys.
