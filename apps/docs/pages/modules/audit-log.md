# Audit log

Records who did what in a workspace, and when: every sign-in (and failed sign-in), every change to users, and every change to connections. Customers use it to prove to their own auditors who changed production. Events can't be changed or deleted, not even by the database owner. Every day, the previous day's events are copied to write-once storage with a hash chain, so missing or edited days can be detected.

**Feature area:** Tenancy and access · **Code:** `packages/db/src/audit.ts`, `apps/api/src/audit`, `apps/worker/src/audit-export`, `apps/web/src/routes/audit.tsx`

## Prerequisites

- The [database](/modules/database) is migrated (the migration adds `audit_events` and `audit_exports`).
- For the daily export: an S3 bucket created **with Object Lock**, and `S3_AUDIT_BUCKET` set on the worker. See [Setup](#setup).

## How it works

### What is recorded

| Action                                                     | When                                                                                                                                                                                                                                                                                                                         | Actor                                   | Target             |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------ |
| `auth.login.succeeded`                                     | Email sign-in after the MFA code, or SSO sign-in. `metadata.method` is `password`, `oidc` or `saml`; for `password`, `metadata.mfaMethod` is `totp` or `recovery_code`.                                                                                                                                                      | The user                                | —                  |
| `auth.login.failed`                                        | Wrong password or code, locked account, SSO required, or an SSO response that is invalid or names a non-member.                                                                                                                                                                                                              | The user, if known                      | —                  |
| `auth.account.locked`                                      | The 10th failed attempt in a row locks the account for 15 minutes.                                                                                                                                                                                                                                                           | The user                                | The user           |
| `auth.logout`                                              | The user signs out.                                                                                                                                                                                                                                                                                                          | The user                                | —                  |
| `auth.mfa.enrolled`                                        | The first accepted code after the QR code was shown. `metadata.recoveryCodesIssued` (10).                                                                                                                                                                                                                                    | The user                                | The user           |
| `auth.mfa.recovery_code.used`                              | A user signed in, or set a new password from a reset link (`metadata.via: password_reset`), with a recovery code instead of the authenticator code. `metadata.recoveryCodesRemaining`. The code itself is never stored.                                                                                                      | The user                                | The user           |
| `auth.mfa.recovery_codes.regenerated`                      | A user generated a new set of recovery codes. `metadata`: `recoveryCodesIssued`, `unusedCodesReplaced`.                                                                                                                                                                                                                      | The user                                | The user           |
| `auth.password_reset.completed`                            | A user set a new password from a reset link. `metadata`: `mfa`, `mfaMethod` (`totp` or `recovery_code`), `revokedSessions`, `lockoutCleared`.                                                                                                                                                                                | The user                                | The user           |
| `auth.password_reset.failed`                               | A reset link was refused. `metadata.reason`: `link_expired`, `account_not_active`, `sso_required`, `invalid_mfa_code`, `invalid_recovery_code` or `link_cancelled` (5th wrong code).                                                                                                                                         | The user                                | The user           |
| `user.invited`                                             | An admin invites (or re-invites) someone, or an operator invites a new workspace's first admin or a replacement admin (`metadata.via: operator_console`).                                                                                                                                                                    | The admin, or the operator              | The new user       |
| `user.invitation.email_sent`                               | The worker emailed an invitation link. `metadata`: `messageId`, `attempts`, `inviteExpiresAt`. The request ID is the invitation's. The link is never stored.                                                                                                                                                                 | The system                              | The new user       |
| `user.invitation.email_failed`                             | The last of 8 attempts to email an invitation failed (about 4 hours of retries). `metadata`: `attempts`, `reason`, `smtpCode`, `errorCode`, `sendingLimit` (the mailbox's daily limit was reached). The invitation itself still works.                                                                                       | The system                              | The new user       |
| `user.invitation.accepted`                                 | Invitation accepted with a password, or by a first SSO sign-in.                                                                                                                                                                                                                                                              | The new user                            | The new user       |
| `user.role.changed`                                        | An admin changes a role. `before.role` and `after.role`.                                                                                                                                                                                                                                                                     | The admin                               | The user           |
| `user.project_access.changed`                              | An admin chooses a user's projects. `before` and `after`: `{ projectAccess: "all" \| "selected", projects: [{ id, name, role }] }`.                                                                                                                                                                                          |
| `user.sessions.revoked`                                    | An admin signs a user out everywhere.                                                                                                                                                                                                                                                                                        | The admin                               | The user           |
| `user.deactivated`                                         | An admin deactivates a user. `before.status` and `after.status` (`disabled`). `metadata`: `revokedSessions`, `resetLinkCancelled`.                                                                                                                                                                                           | The admin                               | The user           |
| `user.reactivated`                                         | An admin reactivates a deactivated user. `before.status` (`disabled`) and `after.status` (`active`).                                                                                                                                                                                                                         | The admin                               | The user           |
| `user.invitation.cancelled`                                | An admin cancels an invitation that wasn't accepted. `before` holds the email, role and `status: invited`; `after.status` is `cancelled`. `metadata.inviteExpiresAt`. The user row is removed, so the target ID no longer resolves; `targetLabel` keeps the email.                                                           | The admin                               | The invited person |
| `user.mfa.reset`                                           | An admin resets a user's MFA (lost phone), or an operator does through emergency admin recovery (`metadata.via: operator_console`) or with `sfdh-db reset-password --reset-mfa` (actor: the system, `metadata.via: runbook`). Also deletes the user's recovery codes; `metadata.unusedRecoveryCodes` counts the unused ones. | The admin                               | The user           |
| `user.password_reset.requested`                            | An admin issues a password reset link. `metadata`: `expiresAt`, `via` (`api`, `operator_console` for emergency admin recovery, or `runbook` for `sfdh-db reset-password`), `replacedEarlierLink`, `mfaRequired`.                                                                                                             | The admin, or the system for `runbook`  | The user           |
| `sso_connection.created`                                   | An admin adds an SSO connection. `after` holds its settings.                                                                                                                                                                                                                                                                 | The admin                               | The connection     |
| `sso_connection.updated`                                   | An admin changes one. `before`/`after` hold only the changed settings; a replaced client secret shows as a flag, not text.                                                                                                                                                                                                   | The admin                               | The connection     |
| `sso_connection.deleted`                                   | An admin removes one. `before` holds its last settings.                                                                                                                                                                                                                                                                      | The admin                               | The connection     |
| `sso_domain.verified`                                      | An SSO email domain's DNS record was found and the domain is verified. `metadata.connectionId`; `metadata.via: runbook` when grandfathered on staging.                                                                                                                                                                       | The admin who asked, or the system      | The domain         |
| `sso_domain.verification_failed`                           | An admin's "verify" found no record (`reason: record_not_found`) or DNS didn't answer (`lookup_failed`); or a verified domain's record was gone 7 days and it went back to pending (`reason: record_missing`, with `before`/`after` status). The hourly re-check of a pending domain isn't recorded.                         | The admin who asked, or the system      | The domain         |
| `sso_domain.removed`                                       | A domain was removed. `metadata.reason`: `removed_by_admin`, `connection_deleted`, or `verified_by_another_workspace` (another workspace verified it first).                                                                                                                                                                 | The admin, or the system                | The domain         |
| `workspace.created`                                        | An operator created the workspace in the [operator console](/modules/operator-console). `after` holds the name and slug; `metadata.firstAdmin` the invited admin.                                                                                                                                                            | The operator                            | The workspace      |
| `workspace.admin_recovery`                                 | An operator used [emergency admin recovery](/modules/operator-console#emergency-admin-recovery). `metadata`: `recovery` (`password_reset` or `admin_invited`), `confirmation` (how they confirmed the request), `expiresAt` or `inviteExpiresAt`. Every active admin is emailed.                                             | The operator                            | The admin          |
| `vault.tenant_key.destroyed`                               | A workspace's [token vault](/modules/token-vault#destroying-a-workspace-s-key) key was destroyed: every stored Salesforce and Git token of the workspace is unreadable for good. `metadata`: `provider` (`local` or `aws_kms`), `unreadableItems` (how many stored secrets).                                                 | The operator or the system              | The workspace key  |
| `org_connection.connected`                                 | An admin connected a Salesforce org. `after` holds `orgType`, `loginUrl`, `instanceUrl` and `sfUserId`; `metadata` the org ID, user ID and granted scopes. The token is never stored.                                                                                                                                        | The admin                               | The org            |
| `org_connection.reconnected`                               | An admin connected an org that was already connected: its token was replaced. `before`/`after` hold the changed fields (e.g. another user); `metadata.previousUsername`.                                                                                                                                                     | The admin                               | The org            |
| `org_connection.connect_failed`                            | Connecting an org failed after Salesforce sent the browser back: denied, refused, or the token response failed verification. `metadata`: `reason` (the [callback error](/api/org-connections#callback-errors)), `orgType`, `loginUrl`.                                                                                       | The admin                               | —                  |
| `org_connection.disconnected`                              | An admin disconnected an org: the app stopped using it at once. `before`/`after` hold the status (`after.status` is `removed`, or `disconnected` when projects still use it); `metadata` the org ID, org type, username, the projects using it and the revocation ID.                                                        | The admin                               | The org            |
| `org_connection.access_revoked`                            | The worker revoked a disconnected org's refresh token at Salesforce and deleted it. `metadata.result` is `revoked`, or `already_invalid` when Salesforce no longer knew the token; also `attempts` and `requestedById`.                                                                                                      | System                                  | The org            |
| `org_connection.revoke_failed`                             | Revoking at Salesforce failed. `final: false`: written on the first failure; the worker keeps retrying every 6 hours. `final: true`: the token could never be read again and was deleted; `metadata.fix` says how to revoke the access in Salesforce. `metadata.reason` is the code.                                         | System                                  | The org            |
| `git_installation.connected`                               | An admin installed the GitHub App, verified with GitHub. `after` holds `accountLogin`, `accountType`, `repositorySelection`; `metadata` the GitHub installation ID. No token is ever stored.                                                                                                                                 | The admin                               | The installation   |
| `git_installation.reconnected`                             | An admin installed the app again on an account the workspace already had. `before`/`after` hold the changed fields.                                                                                                                                                                                                          | The admin                               | The installation   |
| `git_installation.connect_failed`                          | Installing failed after GitHub sent the browser back: not authorized, installer not verified, already in another workspace. `metadata`: `reason` (the [callback error](/api/git-connections#callback-errors)), `installationId`.                                                                                             | The admin                               | —                  |
| `git_installation.suspended` / `.unsuspended` / `.removed` | GitHub reported (by webhook) that the app was suspended, unsuspended or uninstalled. `before`/`after` hold the status; `.removed` has `metadata.repositoriesDisabled`. `metadata.githubSender` is the GitHub user, `deliveryId` the webhook delivery.                                                                        | The system                              | The installation   |
| `project.created`                                          | Someone finished the [New project wizard](/modules/projects#the-new-project-wizard). `after` holds every setting: name, repository, release branch pattern, production org, validation sandboxes, API version, mode and policy.                                                                                              | The admin or release manager            | The project        |
| `project.updated`                                          | Someone changed a project's settings. `before`/`after` hold only the changed settings.                                                                                                                                                                                                                                       | The admin or release manager            | The project        |
| `release.created`                                          | Someone created a [release](/modules/releases). `after` holds the branch, the base commit and where it came from (`last_deployed` or `picked`).                                                                                                                                                                              | The admin, release manager or developer | The release        |
| `release.base_changed`                                     | Someone built a release again with a different base commit. `before`/`after` hold the base commit and its source.                                                                                                                                                                                                            | The admin, release manager or developer | The release        |
| `release.prod_retrieval_started`                           | Someone started [retrieving a release's components from production](/modules/production-retrieval). `metadata` holds the project, the retrieval, the org and the component count.                                                                                                                                            | The admin, release manager or developer | The release        |
| `repo_connection.added` / `.disabled`                      | Repositories were added to or removed from the installation on GitHub (by webhook). `metadata.repositories` lists `{ id, fullName }`; `.disabled` has `reason: removed_from_installation`; `githubSender` and `deliveryId` as above.                                                                                         | The system                              | The installation   |
| `workspace.admin_recovery.notice_sent` / `.notice_failed`  | The worker emailed an admin about an emergency admin recovery, or gave up after 8 attempts. `metadata.recoveryEventId` links to the `workspace.admin_recovery` event.                                                                                                                                                        | The system                              | The admin emailed  |
| `audit_log.exported`                                       | Anyone downloads the log as CSV or JSON. `metadata` holds the format, the filters and the event count.                                                                                                                                                                                                                       | The person who exported                 | —                  |

Org and repo connections, check runs, overrides, approvals, backups and deploys add their actions to the same catalogue (`AUDIT_ACTIONS` in `@sfdh/types`) as they ship.

A failed sign-in for an email that belongs to no workspace isn't recorded, because there's no workspace to record it in. The caller gets the same error as for a wrong password.

### Each event

| Field                                      | Content                                                                                                                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`                                | The workspace. Row-level security shows each workspace only its own events.                                                                                                                             |
| `action`                                   | From the catalogue above.                                                                                                                                                                               |
| `actor_type`, `actor_id`, `actor_email`    | `user`, `system` (scheduled jobs), `api_token` (CI, later) or `operator` (our staff, from the [operator console](/modules/operator-console)). The email is a snapshot, so the log reads the same later. |
| `target_type`, `target_id`, `target_label` | What was acted on, with its name at the time.                                                                                                                                                           |
| `before`, `after`                          | The fields that changed. Keys that look like secrets (`password`, `secret`, `token`, `hash`, …) are always removed.                                                                                     |
| `metadata`                                 | Anything else: sign-in method, failure reason, how many sessions were ended.                                                                                                                            |
| `ip`, `user_agent`, `request_id`           | Where the request came from. The request ID is also in the response's `x-request-id` header and in error bodies.                                                                                        |
| `occurred_at`                              | Set by the database clock, whatever the app sends.                                                                                                                                                      |

### Written with the change, in one transaction

Modules call `AuditService.record(tx, …)` inside the same tenant transaction as the change. The change and its event commit together or not at all. Failed actions roll back their transaction, so `AuditService.recordAlone(…)` writes those (failed sign-ins, lockouts) in a transaction of their own. If that write fails, the error is logged and the user still sees the original error.

Workers will write their events (backups, deploys) with the same `recordAuditEvent(tx, …)` from `@sfdh/db`, with `SYSTEM_ACTOR` or the user who started the job.

### Append-only

| Layer             | What stops a change                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| Grants            | The app role (`sfdh_app`) has `SELECT` and `INSERT` on `audit_events` and `audit_exports`. No `UPDATE`, no `DELETE`. |
| Triggers          | `UPDATE`, `DELETE` and `TRUNCATE` raise `… is append-only` for **every** role, including the schema owner.           |
| Timestamp trigger | `occurred_at` is overwritten with `now()` on insert, so an event can't be back-dated.                                |
| No foreign keys   | Events outlive the rows they mention, such as a deleted SSO connection.                                              |

Removing history needs a deliberate `DROP TRIGGER` by the schema owner, which a migration review would catch.

### Daily export to write-once storage

The worker runs the export every day at 00:15 UTC (a BullMQ job scheduler; one run however many worker replicas there are). For each workspace, it exports every finished UTC day that hasn't been exported yet, oldest first, up to 31 days per run. A worker that was down catches up.

For each day it writes two objects with S3 Object Lock, retained for `AUDIT_EXPORT_RETENTION_DAYS` (default 365, matching the 12-month default retention):

```
audit-log/<tenantId>/<yyyy>/<mm>/<yyyy-mm-dd>.ndjson          one event per line, oldest first
audit-log/<tenantId>/<yyyy>/<mm>/<yyyy-mm-dd>.manifest.json   counts and hashes, below
```

Then it adds a row to `audit_exports` (append-only too). A day with no events is still exported as an empty file, so a gap in the chain always means something is missing.

**Hash chain.** Each day's chain hash covers the file and the previous day's chain hash:

```
chainHash = SHA-256("sfdh-audit-export-v1\n" + tenantId + "\n" + day + "\n"
                    + eventCount + "\n" + SHA-256(file) + "\n" + prevChainHash)
```

The first export of a workspace uses 64 zeros as `prevChainHash`. Changing a file, the count, the day, the workspace, or removing or reordering a day changes every later hash. The uploads also carry `ChecksumSHA256`, so S3 refuses a file corrupted in transit.

One line of a day's file and its manifest, from a local run:

```json
{
  "id": "01a26aaa-c683-730e-9b9c-a7dfcd2165fc",
  "tenantId": "e11caa72-231b-4cea-ac2a-d3b9296d830c",
  "occurredAt": "2026-12-12T14:31:46.530Z",
  "action": "user.invited",
  "actorType": "user",
  "actorId": "01970000-0000-7000-8000-00000000a001",
  "actorEmail": "admin@acme.test",
  "targetType": "user",
  "targetId": "2d440dcf-bfe9-45f5-83d1-95bd54101603",
  "targetLabel": "jane.doe@acme.test",
  "before": null,
  "after": { "role": "developer", "email": "jane.doe@acme.test", "status": "invited" },
  "metadata": null,
  "ip": "203.0.113.10",
  "userAgent": "Mozilla/5.0",
  "requestId": "0e588e1f-dec0-40c7-84b1-d3ec602c4aee"
}
```

```json
{
  "version": 1,
  "tenantId": "e11caa72-231b-4cea-ac2a-d3b9296d830c",
  "day": "2026-12-12",
  "eventCount": 2,
  "sha256": "46c5ec2b13a2e5af8f662b3e9599094d46043c2782351ae94d07436d354fcdd3",
  "prevChainHash": "0000000000000000000000000000000000000000000000000000000000000000",
  "chainHash": "11706e5b6ddc9a13118d64441603d9ccd8ae11c6bf343b6ac112398fc876584b",
  "objectKey": "audit-log/e11caa72-231b-4cea-ac2a-d3b9296d830c/2026/12/2026-12-12.ndjson",
  "firstEventId": "01a26aaa-c683-730e-9b9c-a7dfcd2165fc",
  "lastEventId": "01a26aaa-c692-711f-a054-d2720699eeb6",
  "exportedAt": "2026-12-12T14:31:46.619Z"
}
```

| Field                         | Description                                                |
| ----------------------------- | ---------------------------------------------------------- |
| `version`                     | Manifest format, `1`.                                      |
| `tenantId`, `day`             | Workspace and UTC day.                                     |
| `eventCount`                  | Lines in the file.                                         |
| `sha256`                      | SHA-256 of the NDJSON file, hex.                           |
| `prevChainHash`, `chainHash`  | The chain, as above.                                       |
| `objectKey`                   | The NDJSON file.                                           |
| `firstEventId`, `lastEventId` | First and last event in the file; `null` for an empty day. |
| `exportedAt`                  | When the export ran. Not part of any hash.                 |

**Lock mode.** `COMPLIANCE` (default on servers): nobody can delete or overwrite a locked object before its retention ends, including the storage admin. `GOVERNANCE` (local development): an admin with a special permission can. If a run fails part-way, the next run writes the same day again; the bytes are identical, and S3 keeps both as locked versions.

**Checking the chain.** `audit-export verify <tenantId>` downloads every exported file of a workspace, re-hashes it, and checks it against `audit_exports`. It prints `Chain intact: N day(s) checked.` or lists each problem: `file_changed`, `hash_wrong`, `link_broken` or `day_missing`.

### In the web app

**Audit log** in the header opens `/audit`: newest events first, 50 at a time, with filters for action, who (part of an email) and dates. Each row's **Show** reveals before/after, details, IP, user agent and request ID. **Export CSV** and **Export JSON** download everything that matches the current filters. Every role can see and export the log (`audit.view`).

CSV cells that start with `=`, `+`, `-` or `@` get a leading `'`, so a malicious connection name can't run a formula when the file is opened in Excel.

## Setup

### Local

1. `docker compose up -d` (SeaweedFS is the local S3).
2. Add to `.env` (already in `.env.example`):
   ```bash
   S3_AUDIT_BUCKET=sfdh-audit
   AUDIT_EXPORT_RETENTION_DAYS=1
   AUDIT_EXPORT_LOCK_MODE=GOVERNANCE
   ```
3. `pnpm db:migrate`, then create the bucket with Object Lock:
   ```bash
   pnpm --filter @sfdh/worker audit:create-bucket   # Bucket "sfdh-audit": created.
   ```
4. Optional: export now instead of waiting for 00:15 UTC, then check a workspace:
   ```bash
   pnpm --filter @sfdh/worker audit:export
   pnpm --filter @sfdh/worker audit:verify 01970000-0000-7000-8000-00000000a000
   ```

### Staging and production

See the [deployment runbook](/operations/deployment-runbook#one-time-step-audit-export-bucket). Object Lock can only be switched on when a bucket is created, so the bucket must be made by `create-bucket` (or with Object Lock in your cloud console) before the first export.

## Usage / API

- [Audit log endpoints](/api/audit-events): list with filters and paging, the action catalogue, and CSV/JSON export.
- Writing an event from a new module:
  ```ts
  await this.db.withTenant(principal.tenantId, async (tx) => {
    const updated = await tx.orgConnection.update({ … });
    await this.audit.record(tx, {
      ...originOf(principal),               // tenant, actor and request
      action: 'org_connection.updated',     // add it to AUDIT_ACTIONS first
      target: { type: 'org_connection', id: updated.id, label: updated.name },
      ...auditDiff(beforeSnapshot, afterSnapshot),
    });
  });
  ```

## Testing

| Test                                          | What it covers                                                                                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/db/src/audit.test.ts`               | Redaction, diffs, RLS on events, no UPDATE/DELETE grants, triggers stop even the owner, no back-dating.                                                                                                |
| `apps/api/src/auth/auth.test.ts` (last block) | Every sign-in path writes the right event: password, OIDC, SAML, failures, lockout, MFA enrolment, logout, SSO changes, no secrets.                                                                    |
| `apps/api/src/audit/audit.test.ts`            | Role-change and invitation events with request ID, paging, filters, tenant isolation, CSV/JSON export, export is itself audited.                                                                       |
| `apps/worker/src/audit-export/chain.test.ts`  | Hash chain: stable, and detects a changed file, a rewritten hash, a removed day, reordering and a swapped workspace.                                                                                   |
| `apps/worker/src/audit-export/export.test.ts` | Export of finished days only, chaining across runs, re-runs skip done days, verify spots a changed file; against SeaweedFS: Object Lock bucket, locked version can't be deleted, bad checksum refused. |

The SeaweedFS tests run when `S3_ENDPOINT` and `S3_ACCESS_KEY_ID` are set (locally, from `.env`); CI skips them.

## Limitations and next steps

- **Coverage grows with each module.** Org and repo connections, token creation, check runs, overrides, approvals, backups and deploys add their events when they ship.
- **Unknown-email sign-in failures** aren't recorded (no workspace to put them in). Rate limiting per IP will cover that case.
- **Export size.** One download holds at most 100,000 events; narrow the dates for more. The daily file is built in memory, which is fine for tens of thousands of events per workspace per day.
- **SIEM streaming** (a webhook per event) is planned for Phase 2.
- **Retention is per deployment**, not per workspace yet. Per-workspace retention comes with the tenant settings.
