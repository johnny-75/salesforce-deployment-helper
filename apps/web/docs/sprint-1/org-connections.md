# Org connections endpoints

Connect Salesforce orgs with OAuth, list them and check them again. **Module:** [Salesforce org connections](/modules/salesforce-orgs)

**Permissions:** listing and reading need any signed-in user. Starting a connection and checking again need `connections.manage` (admins). The callback is called by the browser on its way back from Salesforce and needs no session.

## Org connection object

Every endpoint returns orgs in this shape. The refresh token is never returned. This example is an org whose connected user lacks both required permissions.

```json
{
  "id": "01a2700b-7711-74d8-9ef4-fb7eda60349b",
  "orgId": "00D5g000004XyZaEAK",
  "orgType": "production",
  "orgName": "Acme Corporation",
  "instanceUrl": "https://acme.my.salesforce.com",
  "loginUrl": "https://login.salesforce.com",
  "username": "deploy@acme.com",
  "salesforceUserId": "0055g00000AbCdEAAV",
  "status": "connected",
  "missingPermissions": [
    {
      "permission": "PermissionsModifyMetadata",
      "label": "Modify Metadata Through Metadata API Functions"
    },
    {
      "permission": "PermissionsViewSetup",
      "label": "View Setup and Configuration"
    }
  ],
  "warning": {
    "code": "permissions_missing",
    "cause": "deploy@acme.com is missing \"Modify Metadata Through Metadata API Functions\" and \"View Setup and Configuration\", so checks and deploys to this org will fail.",
    "fix": "In Salesforce Setup, give the user these permissions (a permission set is easiest), then click Check again. We recommend a dedicated integration user, so the connection does not depend on one person’s account."
  },
  "lastError": null,
  "lastCheckedAt": "2026-12-13T15:35:29.306Z",
  "maxApiVersion": "64.0",
  "connectedById": "1094a9ee-9329-4cdd-bc4f-d88df6a1f262",
  "connectedAt": "2026-12-13T15:35:29.297Z",
  "createdAt": "2026-12-13T15:35:29.297Z",
  "updatedAt": "2026-12-13T15:35:29.297Z"
}
```

| Field                           | Type                       | Description                                                                                                                              |
| ------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                            | string (UUID)              | Connection ID.                                                                                                                           |
| `orgId`                         | string                     | 18-character Salesforce org ID (`00D…`).                                                                                                 |
| `orgType`                       | string                     | `production` or `sandbox`. Chosen when connecting; the first check sets it from Salesforce (`Organization.IsSandbox`).                   |
| `orgName`                       | string \| null             | The org's name in Salesforce. `null` until the first check.                                                                              |
| `instanceUrl`                   | string (URL)               | The org's API host.                                                                                                                      |
| `loginUrl`                      | string (URL)               | The OAuth host it was connected through: `https://login.salesforce.com`, `https://test.salesforce.com` or a My Domain.                   |
| `username`                      | string \| null             | The connected (integration) user's Salesforce username. `null` until the first check, and after reconnecting as another user.            |
| `salesforceUserId`              | string                     | 18-character ID of the connected user (`005…`).                                                                                          |
| `status`                        | string                     | `checking` (the worker hasn't finished checking yet), `connected` (the worker signed in and read the org) or `error` (see `lastError`).  |
| `missingPermissions`            | array                      | Required permissions the user has on neither their profile nor any permission set. Empty when all are there.                             |
| `missingPermissions.permission` | string                     | The `PermissionSet` field: `PermissionsModifyMetadata` or `PermissionsViewSetup`.                                                        |
| `missingPermissions.label`      | string                     | The permission's name in Salesforce Setup.                                                                                               |
| `warning`                       | object \| null             | Set when the org is `connected` but permissions are missing. `code` is `permissions_missing`; `cause` and `fix` are safe to show.        |
| `lastError`                     | object \| null             | Set when `status` is `error`: `{ code, cause, fix }`. Codes are listed in [Checking an org](/modules/salesforce-orgs#checking-an-org).   |
| `lastCheckedAt`                 | string (date-time) \| null | When the worker last finished a check. `null` before the first.                                                                          |
| `maxApiVersion`                 | string \| null             | Newest API version the org supports, e.g. `64.0`, read by each check. `null` until a check has read it. Projects can't use a higher one. |
| `connectedById`                 | string (UUID) \| null      | The user who connected (or last reconnected) the org.                                                                                    |
| `connectedAt`                   | string (date-time)         | When it was connected or last reconnected.                                                                                               |
| `createdAt`                     | string (date-time)         | When the org was first connected.                                                                                                        |
| `updatedAt`                     | string (date-time)         | When the row last changed.                                                                                                               |

## List connected orgs

`GET /v1/org-connections`

Production orgs first, then sandboxes, oldest first within each.

```bash
curl https://staging.felizen.com/api/v1/org-connections -b "sfdh_session=…"
```

```json
{
  "connections": [
    {
      "id": "01a2700b-7711-74d8-9ef4-fb7eda60349b",
      "orgId": "00D5g000004XyZaEAK",
      "orgType": "production",
      "...": "the org connection object"
    }
  ]
}
```

| Field         | Type  | Description                                      |
| ------------- | ----- | ------------------------------------------------ |
| `connections` | array | [Org connection objects](#org-connection-object) |

## Get one org

`GET /v1/org-connections/{id}`

Returns one [org connection object](#org-connection-object). `404 not_found` if it doesn't exist or belongs to another workspace. The web app polls this after a connect or a check until `lastCheckedAt` changes.

## Start connecting an org

`POST /v1/org-connections/oauth/start` · `connections.manage`

Saves an approval for 10 minutes and answers with the Salesforce URL to send the browser to (a full-page navigation, not `fetch`). Sets the `sfdh_org_connect_flow` cookie, which ties the approval to this browser.

```bash
curl -X POST https://staging.felizen.com/api/v1/org-connections/oauth/start \
  -H "Content-Type: application/json" -b "sfdh_session=…" \
  -d '{ "orgType": "sandbox", "returnTo": "/settings/orgs" }'
```

| Field            | Type          | Required | Description                                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | ------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orgType`        | string        | Yes      | `production` (signs in at login.salesforce.com) or `sandbox` (test.salesforce.com).                                                                                                                                                                                                                                                                                        |
| `myDomain`       | string        | No       | The org's My Domain login host, for orgs that block the standard login hosts, e.g. `acme.my.salesforce.com` or `acme--uat.sandbox.my.salesforce.com`. Must match `orgType`.                                                                                                                                                                                                |
| `returnTo`       | string        | No       | Web app path to come back to. Default `/settings/orgs`. Anything that isn't a plain path in the app becomes the default. Ignored when `projectDraftId` is sent.                                                                                                                                                                                                            |
| `projectDraftId` | string (UUID) | No       | Connecting from the [New project wizard](/modules/projects#connecting-an-org-or-installing-the-app-from-the-wizard): the caller's own open draft. The new org is selected in it (a production org as the production org, a sandbox added to the validation sandboxes), a failure is saved as its `lastError`, and the browser returns to `/projects/new/{projectDraftId}`. |

**200**

```http
Set-Cookie: sfdh_org_connect_flow=QnVgVOMP8Iy7XFmidOp5UjrqK7ut3tytnwo9f-RDdYs; Path=/; HttpOnly; Max-Age=600; Secure; SameSite=Lax
Cache-Control: no-store
```

```json
{
  "authorizeUrl": "https://test.salesforce.com/services/oauth2/authorize?response_type=code&client_id=3MVG9…&redirect_uri=https%3A%2F%2Fstaging.felizen.com%2Fapi%2Fv1%2Forg-connections%2Foauth%2Fcallback&scope=api+refresh_token&state=01a2700b-7503-74d8-9a27-2a73fe732ed4&code_challenge=8oNkfAf7GmAZws_wa4EWeFDFxJfplYlmkhWe1Z3WrWE&code_challenge_method=S256&prompt=login+consent",
  "expiresAt": "2026-12-13T15:45:28.701Z"
}
```

| Field          | Type               | Description                                                                                                                        |
| -------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `authorizeUrl` | string (URL)       | Navigate the browser here. It asks for scopes `api` and `refresh_token` only, with PKCE (S256), and shows Salesforce's login page. |
| `expiresAt`    | string (date-time) | The user must approve before this (10 minutes).                                                                                    |

**Errors**

| Status | `code`                      | When                                                                                    |
| ------ | --------------------------- | --------------------------------------------------------------------------------------- |
| 400    | `bad_request`               | `orgType` missing or not `production` / `sandbox`.                                      |
| 400    | `my_domain_invalid`         | `myDomain` isn't a `*.my.salesforce.com` host.                                          |
| 400    | `my_domain_type_mismatch`   | `myDomain` is a sandbox host for a production org, or the other way round.              |
| 403    | `forbidden`                 | The role lacks `connections.manage`.                                                    |
| 404    | `project_draft_not_found`   | `projectDraftId` isn't the caller's own open draft (expired, finished, someone else's). |
| 503    | `salesforce_not_configured` | The server has no `SALESFORCE_CLIENT_ID`.                                               |

```json
{
  "error": {
    "code": "my_domain_type_mismatch",
    "cause": "acme--uat.sandbox.my.salesforce.com is a sandbox address, but you chose a production org.",
    "fix": "Choose the org type that matches the address, or correct the address.",
    "requestId": "0e94cfdc-b196-43fc-ad6e-d87678d4fe0c"
  }
}
```

```json
{
  "error": {
    "code": "forbidden",
    "cause": "Your role (release manager) cannot manage org and repo connections.",
    "fix": "Ask an admin in your workspace to do this, or to change your role.",
    "requestId": "51f92dbb-5628-4cc2-aa31-9e875321efed"
  }
}
```

## The OAuth callback

`GET /v1/org-connections/oauth/callback`

Register `API_PUBLIC_URL` + `/v1/org-connections/oauth/callback` as the callback URL in the Salesforce connected app (on staging, `https://staging.felizen.com/api/v1/org-connections/oauth/callback`). Salesforce sends the browser here; the web app never calls it.

| Query parameter     | Description                                                             |
| ------------------- | ----------------------------------------------------------------------- |
| `code`              | Authorization code, exchanged once with the PKCE verifier.              |
| `state`             | The approval's ID, from `authorizeUrl`.                                 |
| `error`             | Set by Salesforce instead of `code` when the user denies or it refuses. |
| `error_description` | Salesforce's text for `error`.                                          |

It always answers `302` to the web app, on the `returnTo` page from the start (default `/settings/orgs`; `/projects/new/{projectDraftId}` from the wizard), and clears the `sfdh_org_connect_flow` cookie. An approval that took longer than 10 minutes in the same browser also returns there, with `org_connect_flow_invalid`. If the wizard expired while the user was in Salesforce, the org is still connected and the browser goes to `/settings/orgs`.

**Connected.** The new (or reconnected) org's ID; the worker is checking it.

```text
302 Location: https://staging.felizen.com/settings/orgs?orgConnectionId=01a2700b-7591-75fe-a9e7-85b5b9753a44
```

**Failed.** `error`, `cause` and `fix`, to show on the page. Other query parameters of `returnTo` are kept.

```text
302 Location: https://staging.felizen.com/projects/new/01a27050-0af5-72ab-8c44-fed4418de83d?error=access_denied&cause=The+connection+was+not+approved+in+Salesforce.&fix=Click+Connect+org+again+and+choose+Allow+on+the+Salesforce+page.
```

### Callback errors

| `error`                       | When                                                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `org_connect_flow_invalid`    | No or wrong browser cookie, unknown or reused `state`, or more than 10 minutes since the start. Always on `/settings/orgs`. |
| `access_denied`               | The user clicked Deny in Salesforce.                                                                                        |
| `salesforce_refused`          | Salesforce sent another `error` (the app is blocked in that org, the user may not use it, …).                               |
| `not_allowed`                 | The user who started was deactivated or lost `connections.manage` meanwhile.                                                |
| `authorization_code_invalid`  | Salesforce didn't accept the code (expired or used).                                                                        |
| `connected_app_invalid`       | Salesforce didn't recognise `SALESFORCE_CLIENT_ID` / `SALESFORCE_CLIENT_SECRET`.                                            |
| `salesforce_access_refused`   | The user or org is inactive, or the user may not use the connected app.                                                     |
| `salesforce_token_error`      | Any other token endpoint error.                                                                                             |
| `refresh_token_missing`       | No refresh token issued: the connected app lacks the `refresh_token` scope.                                                 |
| `api_scope_missing`           | The `api` scope wasn't granted.                                                                                             |
| `salesforce_response_invalid` | The token response failed verification (signature, instance URL or identity URL).                                           |
| `salesforce_unreachable`      | Salesforce's token endpoint couldn't be reached.                                                                            |

Every failure after the approval was found is recorded as `org_connection.connect_failed`, with `metadata.reason` set to the code.

## Check an org again

`POST /v1/org-connections/{id}/check` · `connections.manage`

Queues a check by the worker: sign in, read the org and the user, and record missing permissions. Use it after fixing the user's permissions or a problem in `lastError`. Asking twice while a check is queued adds one check. Re-read the org until `lastCheckedAt` changes.

```bash
curl -X POST https://staging.felizen.com/api/v1/org-connections/01a2700b-7738-737c-964c-67d4fa5a5736/check \
  -b "sfdh_session=…"
```

**202**

```json
{
  "connection": {
    "id": "01a2700b-7738-737c-964c-67d4fa5a5736",
    "orgId": "00D5g000004XyZbEAK",
    "orgType": "production",
    "orgName": null,
    "instanceUrl": "https://acme.my.salesforce.com",
    "loginUrl": "https://login.salesforce.com",
    "username": null,
    "salesforceUserId": "0055g00000AbCdFAAV",
    "status": "checking",
    "missingPermissions": [],
    "warning": null,
    "lastError": null,
    "lastCheckedAt": null,
    "connectedById": "1094a9ee-9329-4cdd-bc4f-d88df6a1f262",
    "connectedAt": "2026-12-13T15:35:29.336Z",
    "createdAt": "2026-12-13T15:35:29.336Z",
    "updatedAt": "2026-12-13T15:35:29.336Z"
  },
  "check": "queued"
}
```

| Field        | Type   | Description                                                       |
| ------------ | ------ | ----------------------------------------------------------------- |
| `connection` | object | The [org connection object](#org-connection-object) as it is now. |
| `check`      | string | Always `queued`.                                                  |

**Errors:** `403 forbidden` without `connections.manage`; `404 not_found`; `503 org_check_unavailable` when the job queue can't be reached (try again in a few minutes).
