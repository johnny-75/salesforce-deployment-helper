# Salesforce org connections

Connects a workspace's Salesforce orgs (production and sandboxes) through OAuth, so the app never sees a password. An admin clicks **Connect org**, approves in Salesforce, and the org appears with its type, org ID and connected user. The worker then signs in with the stored refresh token and checks that the connected user has the permissions deploys need. Every later job (drift, validation, pre-flight, backup, deploy) signs in the same way and refreshes the access token on its own.

**Feature area:** Connections · **Code:** `apps/api/src/org-connections`, `apps/api/src/auth/salesforce-oauth.ts`, `packages/sf-client`, `apps/worker/src/org-connections`

## Prerequisites

- [Token vault](/modules/token-vault): the refresh token is stored there, never in `org_connections`.
- [Sign-in and RBAC](/modules/auth-rbac): connecting and re-checking need `connections.manage` (admins). Everyone in the workspace can see connected orgs.
- A Salesforce connected app (or external client app) for this deployment, with its consumer key in `SALESFORCE_CLIENT_ID`. See [Setup](#setup).
- Redis and the worker running (the `org-connections` queue).

## How it works

### Connecting an org

```text
web app ──POST /v1/org-connections/oauth/start──▶ api        (state + PKCE verifier saved, cookie set)
browser ──────────────── authorize ─────────────▶ Salesforce (user signs in and clicks Allow)
Salesforce ──redirect with code──▶ api /v1/org-connections/oauth/callback
api ── code + PKCE verifier ──▶ Salesforce token endpoint ──▶ refresh token, org ID, user ID
api: refresh token → token vault, org_connections row, audit event, queue "check"
api ──redirect──▶ web app /settings/orgs?orgConnectionId=…
worker: refresh token → access token → reads org, user, permissions → row is "connected"
```

1. **Start.** [`POST /v1/org-connections/oauth/start`](/api/org-connections#start-connecting-an-org) with the org type (and optionally a My Domain). The API saves an approval (`org_oauth_flows`, 10 minutes) holding a PKCE code verifier, the login host and the page to return to, and sets the `sfdh_org_connect_flow` cookie (HttpOnly, SameSite=Lax) whose hash binds the approval to this browser. It answers with the Salesforce authorize URL; the web app navigates there.
2. **Approve.** Salesforce shows its login page (`prompt=login consent`, so the admin can sign in as the integration user rather than whoever is already signed in) and asks to allow access with scopes `api` and `refresh_token` only.
3. **Callback.** Salesforce redirects to `/v1/org-connections/oauth/callback` with `code` and `state` (the approval's ID). The API deletes the approval (single use), and checks it hasn't expired and that the cookie matches. It checks the user who started it is still active with `connections.manage`, then exchanges the code (with the PKCE verifier and, if set, the client secret) at the same login host.
4. **Verify the answer.** The token response must have a refresh token, an `https://` Salesforce instance URL (`*.salesforce.com`, `*.force.com`), an identity URL with an 18-character org ID and user ID, the `api` scope and, when a client secret is set, a valid `signature` (HMAC-SHA256 of `id + issued_at`). The access token is dropped: only the worker calls Salesforce.
5. **Store.** In one transaction: the refresh token goes into the token vault (purpose `salesforce.refresh_token`), the `org_connections` row is created (status `checking`), and an `org_connection.connected` audit event is written. Connecting an org that's already connected updates its row instead: the new token replaces the old one (deleted from the vault), and the event is `org_connection.reconnected`.
6. **Check.** The API queues a check and redirects to the page the user started from with `orgConnectionId`. Problems redirect there too, with `error`, `cause` and `fix` (see [callback errors](/api/org-connections#callback-errors)), and are audited as `org_connection.connect_failed`.

The OAuth code exchange is the auth module's job (it's in `apps/api/src/auth/`). It talks only to Salesforce's OAuth endpoints. Everything that reads or changes an org runs in the worker.

### Which login host

| Org type   | My Domain given                       | Login host                                                        |
| ---------- | ------------------------------------- | ----------------------------------------------------------------- |
| production | no                                    | `https://login.salesforce.com` (or `SALESFORCE_LOGIN_URL`)        |
| sandbox    | no                                    | `https://test.salesforce.com` (or `SALESFORCE_SANDBOX_LOGIN_URL`) |
| either     | `acme.my.salesforce.com`              | `https://acme.my.salesforce.com` (production only)                |
| either     | `acme--uat.sandbox.my.salesforce.com` | `https://acme--uat.sandbox.my.salesforce.com` (sandbox only)      |

A My Domain is for orgs that block login.salesforce.com or test.salesforce.com. It must be a `*.my.salesforce.com` host, and its sandbox part must match the chosen org type; anything else is refused before the browser leaves the app. The token exchange and every later refresh go to the same host.

### Checking an org

The worker's `OrgConnectionChecker` is the connection's health check. It runs after every connect, when an admin asks with [check again](/api/org-connections#check-an-org-again), and **every 6 hours** for every org that has a token (see [Scheduled health sweep](#scheduled-health-sweep)):

1. Decrypts the refresh token for this check only (`SecretReader.withSecret`).
2. Opens a session (`openOrgSession` in `@sfdh/sf-client`): exchanges the refresh token for a fresh access token at the org's login host.
3. Runs three read-only SOQL queries:

   ```sql
   SELECT Id, Name, IsSandbox, OrganizationType FROM Organization LIMIT 1
   SELECT Id, Username, IsActive FROM User WHERE Id = '<connected user>'
   SELECT PermissionSet.PermissionsModifyMetadata, PermissionSet.PermissionsViewSetup,
          PermissionSet.PermissionsModifyAllData
   FROM PermissionSetAssignment WHERE AssigneeId = '<connected user>'
   ```

4. Reads `GET /services/data/`, the API versions the org's instance serves, and keeps the newest as `maxApiVersion`. [Projects](/modules/projects#api-versions) can't use a higher one. If the list can't be read, the check still passes and the previous value is kept.
5. Reads `GET /services/data/v<version>/limits/` and keeps `DailyApiRequests` (the org's rolling 24-hour allowance and how much is left) as `apiRequests`. Like the API version, an unreadable value never fails the check.
6. Saves the org name, the username, the org type (from `IsSandbox`, which wins over what was chosen at connect time), the newest API version, the API requests and the missing permissions. Status becomes `connected`.

So one check covers all four health signals: the token is valid (step 2), the API is reachable (steps 2 to 5), the permissions are there (step 3) and API requests are left (step 5).

**API requests.** When fewer than 10% of the org's daily API requests are left (`LOW_API_REQUESTS_SHARE` in `@sfdh/types`), the connection's `warning` is `api_requests_low`, naming how many are left. Missing permissions take precedence: a connection has one warning at a time.

**Permissions.** The connected user needs both permissions below, on their profile or any permission set or permission set group. Every user has one `PermissionSetAssignment` for their profile (`IsOwnedByProfile`) and one per permission set or group, so one query covers all of them. Modify All Data counts as Modify Metadata.

| Field                       | In Salesforce Setup                            | Why                                     |
| --------------------------- | ---------------------------------------------- | --------------------------------------- |
| `PermissionsModifyMetadata` | Modify Metadata Through Metadata API Functions | Retrieve, validate and deploy metadata  |
| `PermissionsViewSetup`      | View Setup and Configuration                   | Read setup data (jobs, settings, users) |

A missing permission is a warning, not an error: the org is `connected`, and the connection's `warning` names what's missing with a next step. If the user can't read their own permission assignments (which happens without View Setup), both permissions are reported missing, so nothing is assumed.

**Problems.** A check that can't use the connection sets status `error` and `lastError` (`code`, `cause`, `fix`). The web app shows it as **Broken**, with a **Reconnect** button that starts a new approval with the same org type and login address (a My Domain org signs in at its My Domain again):

| `lastError.code`                                                | When                                                                                             | Retried |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------- |
| `refresh_token_invalid`                                         | Salesforce refuses the refresh token: revoked, expired by policy, or the user's login is blocked | No      |
| `user_inactive`                                                 | The connected user is deactivated                                                                | No      |
| `org_inactive`                                                  | The org is inactive or locked                                                                    | No      |
| `api_disabled_for_org`                                          | The org's edition has no API access                                                              | No      |
| `api_disabled_for_user`                                         | The user lacks API Enabled                                                                       | No      |
| `org_mismatch`                                                  | The token signs in to another org than the connection's                                          | No      |
| `connected_app_invalid`                                         | Salesforce doesn't recognise the worker's `SALESFORCE_CLIENT_ID` / secret                        | No      |
| `salesforce_not_configured`                                     | The worker has no `SALESFORCE_CLIENT_ID`                                                         | No      |
| `api_limit_reached`                                             | The org's 24-hour API request limit is used up                                                   | Yes     |
| `salesforce_unreachable`                                        | Network error, timeout or Salesforce 5xx                                                         | Yes     |
| `secret_not_found`, `secret_unreadable`, `tenant_key_destroyed` | The token vault can't read the token ([token vault errors](/modules/token-vault#errors))         | No      |

Retried problems are tried 3 times (10 s, 20 s backoff) before they're recorded. A check's result is written only if the connection still holds the token the check used, so a reconnect during a check is never overwritten by the older result.

### Every job refreshes its own access token

Access tokens are never stored. `openOrgSession` starts every job by exchanging the refresh token for a new access token, so a job never starts with an expired session. If the session expires during a long job (Salesforce answers `401 INVALID_SESSION_ID`), jsforce refreshes it with the same refresh token and retries the call once.

If the connected app rotates refresh tokens, Salesforce returns a new one with the access token. `onRefreshTokenRotated` hands it to the caller, which stores it in the vault right away (`vault.replace`), whether the rotation happened at the start or mid-job.

```ts
import { checkOrgAccess, openOrgSession } from '@sfdh/sf-client';

await reader.withSecret(tenantId, org.refreshTokenSecretId, async (refreshToken) => {
  const session = await openOrgSession(salesforceApp, {
    loginUrl: org.loginUrl,
    instanceUrl: org.instanceUrl,
    refreshToken,
    onRefreshTokenRotated: (rotated) =>
      db.withTenant(tenantId, (tx) =>
        vault.replace(tx, tenantId, org.refreshTokenSecretId, rotated),
      ),
  });
  const access = await checkOrgAccess(session.connection, org.sfUserId);
  await session.rotationsSettled();
});
```

### Scheduled health sweep

The worker registers one BullMQ job scheduler, `health-sweep`, on the `org-connections` queue at `40 */6 * * *` UTC (`ORG_HEALTH_SCHEDULE`). Every worker replica upserts the same scheduler, so it runs once. The sweep:

1. Lists every org with a token across workspaces, least recently checked first, with `jobs_list_org_connections()` (a `SECURITY DEFINER` function returning only IDs and tenant IDs).
2. Queues an ordinary `check` job for each, with the job ID `check-<id>` the API uses, so an org already queued isn't checked twice.
3. Lists tokens still waiting to be revoked (`jobs_list_org_token_revocations()`) and queues a `revoke` job for each.

The checks then run like any other: at most 4 at a time per worker, with the same retries. A token revoked in Salesforce turns the org Broken within 6 hours.

### Disconnecting an org

An admin clicks **Disconnect** on the org and confirms. [`DELETE /v1/org-connections/{id}`](/api/org-connections#disconnect-an-org) then, in one transaction:

1. Moves the refresh token's vault secret from the connection to `org_token_revocations`, the revocation outbox. From this moment, no job can use the token: nothing points at it from the connection.
2. If no project uses the org, deletes the connection. If projects use it (as production org or validation sandbox), keeps it with status `disconnected` and no token, so the projects keep their settings. They can't check or deploy (project settings report `org_disconnected`) until the org is reconnected.
3. Writes the `org_connection.disconnected` audit event, with the projects that use the org.

After the commit, the API queues a `revoke` job. The worker's `OrgTokenRevoker`:

1. Decrypts the token and posts it to `<login host>/services/oauth2/revoke`. Revoking a refresh token also revokes every access token issued with it, so the app has no access left.
2. On success, or when Salesforce no longer knows the token (`400 invalid_token`: already revoked or expired), deletes the revocation row and the vault secret together and writes `org_connection.access_revoked`.
3. On a temporary failure (network, 5xx, 429), the job is retried 5 times (30 s exponential backoff), then the 6-hourly sweep keeps trying. The first failure writes `org_connection.revoke_failed` (`final: false`), so admins can see that access isn't revoked yet.
4. If the token can never be decrypted again (secret missing, unreadable, or the workspace key destroyed), it deletes what is left and writes `org_connection.revoke_failed` (`final: true`), saying a Salesforce admin should revoke the access in **Setup → Connected Apps OAuth Usage**.

If the job can't be queued (Redis down), the disconnect still succeeds and answers `revocation: "retrying"`; the sweep revokes the token within 6 hours.

**Reconnecting** a disconnected org with **Reconnect** (or **Connect org**) updates the same row, because a workspace has one row per Salesforce org: the projects using it work again after its first check.

### Data

`org_connections`, one row per org per workspace (unique on `tenant_id, sf_org_id`):

| Column                                       | Description                                                                                                                 |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `id`, `tenant_id`                            | Connection ID and workspace.                                                                                                |
| `sf_org_id`, `sf_user_id`                    | 18-character Salesforce org ID (`00D…`) and connected user ID (`005…`), checked by constraint.                              |
| `org_type`                                   | `production` or `sandbox`.                                                                                                  |
| `login_url`                                  | The OAuth host used to connect; refreshes go there too.                                                                     |
| `instance_url`                               | The org's API host, from the token response.                                                                                |
| `org_name`, `username`                       | Read by the worker's check.                                                                                                 |
| `refresh_token_secret_id`                    | The [token vault](/modules/token-vault) secret holding the refresh token. Null only when `disconnected` (check constraint). |
| `status`                                     | `checking`, `connected`, `error` or `disconnected`.                                                                         |
| `api_requests_max`, `api_requests_remaining` | `DailyApiRequests` at the last check. Null until read.                                                                      |
| `disconnected_at`, `disconnected_by_id`      | When and by whom it was disconnected; cleared on reconnect.                                                                 |
| `missing_permissions`                        | `PermissionSet` fields the user lacks.                                                                                      |
| `last_error`                                 | `{ code, cause, fix }` of the last failed check.                                                                            |
| `last_checked_at`                            | When the worker last finished a check.                                                                                      |
| `connected_by_id`, `connected_at`            | Who connected (or last reconnected) the org, and when.                                                                      |

`org_token_revocations` is the revocation outbox: one row per refresh token waiting to be revoked, with the vault `secret_id` (unique), the `org_connection_id` it came from (no foreign key, as the connection may be gone), `sf_org_id`, `org_label`, `login_url`, `requested_by_id`, `attempts` and the last attempt's `last_error`.

`org_oauth_flows` holds approvals in progress: the PKCE verifier, the SHA-256 of the browser cookie, the login host and the return path. Each is deleted when its callback arrives; expired ones are cleaned up when someone starts a new one.

All three tables have `tenant_id` and a `tenant_isolation` RLS policy. The app role can delete an org connection (a disconnect of an unused org) but can't change its workspace or org ID. The callback finds an approval's workspace with `auth_find_org_oauth_flow_tenant(state)`, a `SECURITY DEFINER` function that returns only the tenant ID; the approval itself is then read under RLS.

### Security

| Threat                                   | Defence                                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Password exposure                        | OAuth only; the app never sees a Salesforce password.                                                                 |
| Code interception                        | PKCE (S256) on every approval; the code is useless without the verifier stored server-side.                           |
| Login CSRF (someone else's org attached) | `state` is a single-use, 10-minute approval tied to the starting browser's cookie and user.                           |
| Code or secret sent to a fake host       | Login hosts must be `https://` Salesforce hosts; My Domains must match `*.my.salesforce.com`.                         |
| Forged or swapped token response         | Signature checked with the client secret; instance URL must be a Salesforce host; IDs must be valid Salesforce IDs.   |
| Too much access                          | Scopes `api` and `refresh_token` only. A dedicated integration user is recommended in the UI copy.                    |
| Token at rest                            | Only in the token vault, encrypted per workspace; the API can store it but never read it back.                        |
| Token in logs                            | Redacted by the [log redaction](/modules/token-vault#log-redaction); the access token from the callback is discarded. |
| Role change during approval              | The callback re-checks that the user is active and still has `connections.manage`.                                    |
| Access left behind after a disconnect    | The token is revoked at Salesforce, not just deleted here; retried until Salesforce confirms, and audited either way. |

## Setup

### Create the connected app

One connected app serves every customer org; it lives in a Salesforce org we own. The [runbook](/operations/deployment-runbook#one-time-step-salesforce-connected-app) has the steps for staging. For local development:

1. In your own Developer Edition org: **Setup → App Manager → New Connected App** (or **External Client App Manager → New External Client App**).
2. **Enable OAuth Settings**, callback URL `http://localhost:3000/v1/org-connections/oauth/callback`.
3. Scopes: **Manage user data via APIs (api)** and **Perform requests at any time (refresh_token, offline_access)**. Nothing else.
4. Tick **Require Proof Key for Code Exchange (PKCE) Extension**. Keep **Require Secret for Web Server Flow** on.
5. Save, wait up to 10 minutes, then copy the consumer key and secret (**Manage Consumer Details**) into `.env`:

   ```bash
   SALESFORCE_CLIENT_ID=3MVG9...
   SALESFORCE_CLIENT_SECRET=...
   ```

6. Restart the api and worker. Without `SALESFORCE_CLIENT_ID`, **Connect org** answers `503 salesforce_not_configured`.

### Recommend an integration user

Ask customers to connect with a dedicated integration user (for example the Salesforce Integration user license) with a permission set holding API Enabled, Modify Metadata Through Metadata API Functions and View Setup and Configuration. The connection then survives people leaving, and its actions are easy to tell apart in Salesforce's Setup Audit Trail.

### Environment

| Variable                       | Used by     | Description                                                                                                |
| ------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------- |
| `SALESFORCE_CLIENT_ID`         | api, worker | Consumer key of the connected app. Empty: connecting orgs is off.                                          |
| `SALESFORCE_CLIENT_SECRET`     | api, worker | Consumer secret. Optional if the app doesn't require one; when set, token responses are signature-checked. |
| `SALESFORCE_LOGIN_URL`         | api         | Production login host. Default `https://login.salesforce.com`. Must be an https Salesforce host.           |
| `SALESFORCE_SANDBOX_LOGIN_URL` | api         | Sandbox login host. Default `https://test.salesforce.com`.                                                 |

The callback URL is `API_PUBLIC_URL` + `/v1/org-connections/oauth/callback`.

## Usage

| Endpoint                                                                               | Does                                          | Permission           |
| -------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------- |
| [`GET /v1/org-connections`](/api/org-connections#list-connected-orgs)                  | List the workspace's orgs                     | Any signed-in user   |
| [`GET /v1/org-connections/{id}`](/api/org-connections#get-one-org)                     | One org                                       | Any signed-in user   |
| [`POST /v1/org-connections/oauth/start`](/api/org-connections#start-connecting-an-org) | Start connecting (returns the Salesforce URL) | `connections.manage` |
| [`GET /v1/org-connections/oauth/callback`](/api/org-connections#the-oauth-callback)    | Salesforce's redirect back                    | None (browser)       |
| [`POST /v1/org-connections/{id}/check`](/api/org-connections#check-an-org-again)       | Check the org again                           | `connections.manage` |
| [`DELETE /v1/org-connections/{id}`](/api/org-connections#disconnect-an-org)            | Disconnect the org and revoke its token       | `connections.manage` |

In the web app, orgs are listed under **Settings → Salesforce orgs** (`/settings/orgs`). After a connect, the page polls the org until `status` leaves `checking`, then shows the connected user, the API requests left and any warning. Each org has **Check again** and **Disconnect** (with a confirmation); a Broken or Disconnected org also has **Reconnect**.

## Testing

| Suite                                                  | Proves                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/auth/salesforce-oauth.test.ts`           | Login hosts (test.salesforce.com for sandboxes), My Domain checks, authorize URL (scopes, PKCE), code exchange, refusing bad signatures, foreign instance URLs, missing refresh tokens or `api` scope, and readable token errors.                                                                                          |
| `apps/api/src/org-connections/org-connections.test.ts` | End to end against a fake Salesforce login server and the real database: connect, only ciphertext stored, audit events, single-use approvals bound to the browser, deny and bad-signature redirects with cause and fix, reconnect replaces the token, RBAC, re-check, missing-permission warnings and workspace isolation. |
| `packages/sf-client/src/session.test.ts`               | Against a fake Salesforce: every session starts with a refresh, an access token that expires mid-job is refreshed and the call retried, rotated refresh tokens are handed back, revoked tokens are explained, and the permission check across profile and permission sets.                                                 |
| `apps/worker/src/org-connections/checker.test.ts`      | With the real database and vault: the check stores org name, user, missing permissions and API requests, takes the org type from Salesforce, stores rotated tokens, records problems with cause and fix, retries only temporary ones, never overwrites a reconnect and skips disconnected orgs.                            |
| `apps/worker/src/org-connections/revoker.test.ts`      | With the real database and vault: revoking posts the token to the login host, then deletes it and audits; an unknown token counts as revoked; outages are retried and audited once; an undecryptable token is deleted with a next step; the sweep queues checks and revocations but skips disconnected orgs.               |
| `packages/sf-client/src/revoke.test.ts`                | The revoke request, its outcomes (revoked, already invalid, retryable, refused) without the token in errors, and reading `DailyApiRequests`.                                                                                                                                                                               |

The API suite also covers disconnecting: an unused org is removed, an org projects use is kept as `disconnected` and restored by reconnecting, a failed enqueue still disconnects, and only admins of the workspace can do it.

Run them with `pnpm --filter @sfdh/api test`, `pnpm --filter @sfdh/sf-client test` and `pnpm --filter @sfdh/worker test`. Tests against real reference orgs come with the first metadata jobs.

## Limitations and next steps

- **Reconnecting a live org** replaces its token and deletes the old one here, but doesn't revoke the old one at Salesforce yet.
- **No notifications** when an org turns Broken: admins see it on the orgs page and in project settings. Email alerts can build on the 6-hourly sweep.
- **Orgs that block uninstalled connected apps** need a Salesforce admin of that org to install (or pre-authorize) the app first, or the approval fails with `salesforce_refused` / `salesforce_access_refused`.
- **One connected app per deployment.** Customers can't bring their own connected app yet.
- **Org type** is taken from Salesforce after the first check. [Projects](/modules/projects) refuse a sandbox as their production org, and a production org as a validation sandbox.
- **Government Cloud and other Salesforce clouds** (`*.salesforce.mil`, `*.sfcrmproducts.cn`) aren't accepted as hosts yet.
