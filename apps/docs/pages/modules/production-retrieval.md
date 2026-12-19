# Retrieving production metadata

Before the app can warn that a release would overwrite a change made straight in production, it needs the production version of every component the release touches. A **production retrieval** reads those versions from the project's production org with the Metadata API, stores them encrypted, and records who last changed each component in production and when. The drift check compares them with Git, and the pre-deploy backup reuses the same job.

**Feature area:** Drift detection · **Code:** `apps/worker/src/prod-retrievals`, `packages/sf-client/src/retrieve.ts`, `apps/api/src/releases/prod-retrievals.service.ts`, `packages/token-vault` (`sealObject` / `openObject`), `packages/types/src/prod-retrievals.ts`, `apps/web/src/routes/releases/$releaseId.tsx`

## Prerequisites

- A release whose [components are known](/modules/releases) (manifest `ready`, at least one component).
- The project's production org is [connected](/modules/salesforce-orgs), and its integration user has **Modify Metadata** (or Modify All Data) and **API Enabled**.
- Starting a retrieval needs `checks.run` in the release's project (admins, release managers and developers). Viewers see the result.
- The worker has `SALESFORCE_CLIENT_ID` and `S3_METADATA_BUCKET` (see [Setup](#setup)).

## How it works

### Starting a retrieval

1. Someone chooses **Retrieve from production** under the release's components (`POST /v1/releases/{id}/prod-retrievals`).
2. The API checks the manifest is ready and the org is connected, then saves a retrieval in `queued` with one **batch** row per 10,000 components, writes `release.prod_retrieval_started` to the audit log and queues a `retrieve-prod` job. It never calls Salesforce itself.
3. A release has at most one running retrieval (a partial unique index). Asking again while one runs returns it.

### What the worker does

The worker signs in to the production org with a fresh access token (the refresh token is decrypted only for this job; a rotated one is stored at once) and uses the project's API version, or the newest the org supports.

1. **API requests first.** It reads `DailyApiRequests` from REST `/limits`. Below **10%** left, it doesn't start: the retrieval goes to `paused` with the reason and the time it looks again, and the job waits 15 minutes and tries again (a BullMQ delayed job, not a failed attempt). After 24 hours paused it fails with `api_limit_low`. A retrieve already sent to Salesforce is always followed to the end.
2. **Batches.** The release's components, in (type, full name) order, are split into batches of at most **10,000**, the Metadata API's limit per `retrieve`. Each batch is one `retrieve` call with an `unpackaged` manifest built by `@salesforce/source-deploy-retrieve` (so folders and their reports are listed the way `package.xml` expects).
3. **The async ID is saved first.** The moment Salesforce returns a batch's retrieve ID (`09S…`), it's stored on the batch row, before any polling. If the worker restarts (a crash, a deploy, a lost connection), the job runs again and **polls the same retrieve ID** instead of starting another.
4. **Polling.** `checkRetrieveStatus` is called with growing waits: 1 s, then 1.5×, up to 5 s, for up to 30 minutes per batch.
5. **Storing.** Each batch's zip is encrypted with the workspace's key (AES-256-GCM, a fresh data key per file, bound to the tenant and the storage key) and written to S3 at `tenants/{tenantId}/prod-retrievals/{retrievalId}/batch-{n}.zip.enc`. S3 checks the upload against its SHA-256. The batch row keeps the key, the SHA-256 of the zip itself and its size.
6. **Who changed what.** While Salesforce packages the zips, the worker calls `listMetadata` once per metadata type (once per folder for reports, dashboards, documents and email templates), five at a time. Each component gets **in production** (yes, no, or unknown when Salesforce can't list the type and the retrieve didn't return it), and the `lastModifiedBy` name, ID and `lastModifiedDate`. These come from `listMetadata`, not from the retrieve's own file properties, which stamp some types with the retrieving user.
7. **Done.** The per-component details and the counts are saved in one transaction and the retrieval becomes `ready`.

A retrieval belongs to one build of the manifest. If the release is built again while it runs, it fails with `manifest_changed`; if it is built again afterwards, the retrieval shows as **stale** and its per-component details are no longer shown.

### Failures

Every failure is stored on the retrieval as `{ code, cause, fix }` and shown on the release page with **Retrieve again**. Temporary problems (Salesforce unreachable, storage down, database trouble) are retried 4 times with backoff (30 s, doubling), and each retry resumes where the last one stopped.

| Code                                                                 | When                                                                                                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `api_limit_low`                                                      | Less than 10% of the org's daily API requests left for 24 hours.                                     |
| `retrieve_failed`                                                    | Salesforce failed the retrieve; its error code and message are in the cause.                         |
| `retrieve_too_large`                                                 | Over Salesforce's size limit for one retrieve (10,000 files, about 39 MB zipped or 600 MB unzipped). |
| `retrieve_expired`                                                   | Salesforce no longer knows the retrieve ID (its result expired before the app read it).              |
| `retrieve_timeout`                                                   | A batch still wasn't done after 30 minutes.                                                          |
| `manifest_changed`                                                   | The release was built again during the retrieval.                                                    |
| `org_not_connected`                                                  | The production org was disconnected.                                                                 |
| `refresh_token_invalid`, `user_inactive`, `api_disabled_for_user`, … | The connection itself is broken: the same codes as the [org health check](/modules/salesforce-orgs). |
| `salesforce_unreachable`                                             | Retried, then recorded.                                                                              |
| `storage_unavailable`                                                | S3 refused the upload. Retried, then recorded.                                                       |
| `salesforce_not_configured`                                          | The worker has no `SALESFORCE_CLIENT_ID`.                                                            |
| `storage_not_configured`                                             | The worker has no `S3_METADATA_BUCKET`.                                                              |
| `prod_retrieval_unavailable`                                         | The API couldn't queue the job (Redis down). **Retrieve again** later.                               |
| `prod_retrieval_error`                                               | Anything unexpected, or a job lost after several worker crashes.                                     |

### Data

| Table                       | What it holds                                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prod_retrievals`           | Release, production org, manifest generation, status, API version, component and batch counts, in-production counts, pause reason and times, error, who asked. Never deleted. |
| `prod_retrieval_batches`    | One row per batch: its component count, status (`pending`, `retrieving`, `stored`), Salesforce's `async_id`, and once stored the S3 key, SHA-256 and size.                    |
| `prod_retrieval_components` | One row per component: in production or not, `last_modified_by_id`, `last_modified_by_name`, `last_modified_at`. Primary key `(retrieval_id, type, full_name)`.               |

All three have `tenant_id` and the `tenant_isolation` row-level security policy. The app role can't delete retrievals or batches, and can't change a retrieval's release, org or manifest generation.

### Security

- Production metadata leaves Salesforce only through the worker, and is stored only encrypted with the workspace's own key, so [destroying a workspace's key](/modules/token-vault) makes it unreadable. The S3 objects expire after `PROD_RETRIEVAL_RETENTION_DAYS` (default 30) through a bucket lifecycle rule.
- Nothing from a retrieved file is logged. S3 errors are reported without their message (it can name the bucket and endpoint).

### Performance

- A 500-component release is one `retrieve` call plus one `listMetadata` call per type. The target is under 2 minutes on a reference org. Salesforce packaging the zip takes most of that time; the app adds polling waits of at most 5 s.
- `listMetadata` runs while the retrieve is being packaged, not after it.
- One indexed lookup gives a release's latest retrieval (`(release_id, id DESC)`), and the components list adds two indexed queries per page for the production details, whatever the page size.
- The release page polls only while a retrieval is `queued`, `retrieving` or `paused`.

### Audit

| Action                           | When                                                                                         |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| `release.prod_retrieval_started` | Someone started a retrieval. `metadata` has the project, retrieval, org and component count. |

## Setup

1. Set `S3_METADATA_BUCKET` (default in `.env.example` and the production compose file: `sfdh-metadata`) and optionally `PROD_RETRIEVAL_RETENTION_DAYS` on the worker. See [environment variables](/reference/environment).
2. On start, the worker creates the bucket if it is missing and sets the expiry rule. If it can't (for example with real AWS S3 and a role without `s3:CreateBucket`), it logs a warning: create the bucket and an expiration lifecycle rule on the `tenants/` prefix yourself.
3. The worker needs the Salesforce connected app (`SALESFORCE_CLIENT_ID`, `SALESFORCE_CLIENT_SECRET`) it already uses for org health checks.

## Usage / API

- In the app: open a release whose components are listed and choose **Retrieve from production**. The **Production versions** panel shows progress (batch by batch for big releases), a pause and why, or a failure with its next step. Once done, the components table gets an **In production** column: who last changed each component there and when, or **Not in production** for new ones.
- API: [`POST /v1/releases/{id}/prod-retrievals`](/api/releases#retrieve-the-components-from-production), the release's [`prodRetrieval`](/api/releases#release-object) and each component's [`prod`](/api/releases#get-v1-releases-id-components).

## Testing

- `packages/sf-client/src/retrieve.test.ts`: batches above 10,000, the `retrieve` request (folders included), polling with growing waits, failed, too large, expired and timed-out retrieves, `listMetadata` per type and folder, and joining its results with the retrieve's.
- `apps/worker/src/prod-retrievals/retriever.test.ts` (Postgres, a fake org and store): a 500-component manifest in one batch, stored encrypted with its SHA-256 and who changed what; 10,005 components in two batches; a restart mid-retrieve polling the same ID and never starting another; pausing below 10% and carrying on; failing after 24 hours paused; Salesforce and storage failures; a release built again; missing configuration; one active retrieval per release.
- `apps/api/src/releases/releases.test.ts` (Postgres): starting (batches, audit, starting twice), production details for the current build only, stale after a rebuild, permissions, manifest not ready, nothing to retrieve, a disconnected org and queue outages.
- `packages/token-vault/src/vault.test.ts`: sealed files can't be read under another key or tenant, or after tampering.

Run `pnpm --filter @sfdh/sf-client test`, `pnpm --filter @sfdh/worker test` and `pnpm --filter @sfdh/api test` (the last two need `docker compose up -d` and `pnpm db:migrate`).

## Limitations and next steps

- The drift check that compares these versions with Git (after normalising them) comes next, and will start retrievals as part of a check run instead of a separate button.
- A batch over Salesforce's size limit fails with `retrieve_too_large` instead of being split further.
- After a worker restart, components whose type `listMetadata` can't list may show as unknown for batches stored before the restart.
