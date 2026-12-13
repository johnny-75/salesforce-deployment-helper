# Repository connections endpoints

Install the GitHub App on chosen repositories, list installations and repositories, sync them, and receive GitHub's webhooks. **Module:** [GitHub repository connections](/modules/github-repositories)

**Permissions:** listing and reading need any signed-in user. Starting an installation and syncing need `connections.manage` (admins). The callback is called by the browser on its way back from GitHub and needs no session. Webhooks are authenticated by their signature.

## Installation object

```json
{
  "id": "01a27036-a03f-74db-8eda-549b6d29513a",
  "provider": "github",
  "installationId": "58213907",
  "accountLogin": "acme",
  "accountType": "Organization",
  "repositorySelection": "selected",
  "status": "active",
  "missingPermissions": [],
  "warning": null,
  "lastError": null,
  "lastSyncedAt": "2026-12-13T16:22:37.914Z",
  "activeRepositoryCount": 2,
  "manageUrl": "https://github.com/organizations/acme/settings/installations/58213907",
  "installedById": "9d86d460-f96e-4fcf-894f-41da0912c4ed",
  "installedAt": "2026-12-13T16:22:37.870Z",
  "createdAt": "2026-12-13T16:22:37.888Z",
  "updatedAt": "2026-12-13T16:22:37.888Z"
}
```

| Field                   | Type                       | Description                                                                                                                                                          |
| ----------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | string (UUID)              | Installation ID in the app. Use it in the URLs below.                                                                                                                |
| `provider`              | string                     | `github`.                                                                                                                                                            |
| `installationId`        | string                     | GitHub's installation ID.                                                                                                                                            |
| `accountLogin`          | string                     | The GitHub organization or user the app is installed on.                                                                                                             |
| `accountType`           | string                     | `Organization` or `User`.                                                                                                                                            |
| `repositorySelection`   | string                     | `selected` (chosen repositories) or `all` (every repository of the account).                                                                                         |
| `status`                | string                     | `active`; `suspended` (suspended on GitHub, no repository is selectable); `removed` (uninstalled on GitHub, for good).                                               |
| `missingPermissions`    | string[]                   | Required app permissions the account hasn't granted, as `name:level` (`contents:read`, `metadata:read`, `checks:write`, `statuses:write`). Empty when all are there. |
| `warning`               | object \| null             | Something to act on while it works: `code` `permissions_missing` or `all_repositories`, with `cause` and `fix`.                                                      |
| `lastError`             | object \| null             | `{ code, cause, fix }` of the last failed sync. Codes are listed in [Syncing repositories](/modules/github-repositories#syncing-repositories).                       |
| `lastSyncedAt`          | string (date-time) \| null | When the worker last finished a sync. `null` before the first.                                                                                                       |
| `activeRepositoryCount` | number                     | Repositories with `status: active`.                                                                                                                                  |
| `manageUrl`             | string (URL)               | The installation's settings page on GitHub, where repositories are added or removed.                                                                                 |
| `installedById`         | string (UUID) \| null      | The user who installed (or last reinstalled) it.                                                                                                                     |
| `installedAt`           | string (date-time)         | When it was installed or last reinstalled.                                                                                                                           |
| `createdAt`             | string (date-time)         | When it was first installed.                                                                                                                                         |
| `updatedAt`             | string (date-time)         | When the row last changed (installs, syncs and webhooks).                                                                                                            |

## Repository object

A repository the app can read, or could before it was removed. This one was removed from the installation on GitHub.

```json
{
  "id": "000457d6-0ab3-4432-8f2e-0a3dc2449404",
  "gitInstallationId": "01a27036-a03f-74db-8eda-549b6d29513a",
  "provider": "github",
  "repositoryId": "712093345",
  "fullName": "acme/release-scripts",
  "defaultBranch": "develop",
  "private": true,
  "status": "disabled",
  "selectable": false,
  "disabledReason": "removed_from_installation",
  "disabledReasonText": "The repository was removed from the GitHub App installation.",
  "disabledAt": "2026-12-13T16:22:37.951Z",
  "url": "https://github.com/acme/release-scripts",
  "createdAt": "2026-12-13T16:22:37.909Z",
  "updatedAt": "2026-12-13T16:22:37.956Z"
}
```

| Field                | Type                       | Description                                                                                        |
| -------------------- | -------------------------- | -------------------------------------------------------------------------------------------------- |
| `id`                 | string (UUID)              | Repository ID in the app. Projects store this.                                                     |
| `gitInstallationId`  | string (UUID)              | The [installation](#installation-object) it comes from.                                            |
| `provider`           | string                     | `github`.                                                                                          |
| `repositoryId`       | string                     | GitHub's repository ID. Stays the same when the repository is renamed or transferred.              |
| `fullName`           | string                     | `owner/name`, as GitHub last reported it.                                                          |
| `defaultBranch`      | string \| null             | `null` until the first sync after a webhook added the repository.                                  |
| `private`            | boolean                    | Whether the repository is private.                                                                 |
| `status`             | string                     | `active` or `disabled`.                                                                            |
| `selectable`         | boolean                    | `true` when a project can use it now: the repository is `active` and its installation is `active`. |
| `disabledReason`     | string \| null             | `removed_from_installation` or `installation_removed`. `null` when active.                         |
| `disabledReasonText` | string \| null             | The reason in words, safe to show.                                                                 |
| `disabledAt`         | string (date-time) \| null | When it was disabled.                                                                              |
| `url`                | string (URL)               | The repository on GitHub.                                                                          |
| `createdAt`          | string (date-time)         | When it first appeared in the installation.                                                        |
| `updatedAt`          | string (date-time)         | When the row last changed.                                                                         |

## List installations

`GET /v1/git-installations`

Oldest first.

```bash
curl https://staging.felizen.com/api/v1/git-installations -b "sfdh_session=…"
```

```json
{
  "installations": [
    {
      "id": "01a27036-a03f-74db-8eda-549b6d29513a",
      "provider": "github",
      "installationId": "58213907",
      "...": "the installation object"
    }
  ]
}
```

| Field           | Type  | Description                                  |
| --------------- | ----- | -------------------------------------------- |
| `installations` | array | [Installation objects](#installation-object) |

## Get one installation

`GET /v1/git-installations/{id}`

Returns one [installation object](#installation-object). `404 not_found` if it doesn't exist or belongs to another workspace. After an install or a sync, the web app polls this until `lastSyncedAt` changes.

## List repositories

`GET /v1/repo-connections`

Sorted by `fullName`. Projects pick from `?selectable=true`.

```bash
curl "https://staging.felizen.com/api/v1/repo-connections?selectable=true" -b "sfdh_session=…"
```

| Query parameter     | Description                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `selectable`        | `true`: only repositories a project can use now. `false`: only the others (disabled, or installation not active). |
| `status`            | `active` or `disabled`.                                                                                           |
| `gitInstallationId` | Only this installation's repositories.                                                                            |

**200**

```json
{
  "repositories": [
    {
      "id": "c81687bf-cf6b-417f-9342-af8ec60f785f",
      "gitInstallationId": "01a27036-a03f-74db-8eda-549b6d29513a",
      "provider": "github",
      "repositoryId": "712093344",
      "fullName": "acme/salesforce-core",
      "defaultBranch": "main",
      "private": true,
      "status": "active",
      "selectable": true,
      "disabledReason": null,
      "disabledReasonText": null,
      "disabledAt": null,
      "url": "https://github.com/acme/salesforce-core",
      "createdAt": "2026-12-13T16:22:37.909Z",
      "updatedAt": "2026-12-13T16:22:37.909Z"
    }
  ]
}
```

| Field          | Type  | Description                              |
| -------------- | ----- | ---------------------------------------- |
| `repositories` | array | [Repository objects](#repository-object) |

**Errors:** `400 bad_request` for a parameter outside the values above:

```json
{
  "error": {
    "code": "bad_request",
    "cause": "The request was not valid (selectable: must be \"true\" or \"false\").",
    "fix": "Correct the fields listed and try again.",
    "requestId": "de190318-76cc-4bb7-ae20-70ed452ad971"
  }
}
```

## Start installing the GitHub App

`POST /v1/git-installations/github/start` · `connections.manage`

Saves an installation flow for 10 minutes and answers with the GitHub URL to send the browser to (a full-page navigation, not `fetch`). Sets the `sfdh_git_install_flow` cookie, which ties the flow to this browser.

```bash
curl -X POST https://staging.felizen.com/api/v1/git-installations/github/start \
  -H "Content-Type: application/json" -b "sfdh_session=…" \
  -d '{ "returnTo": "/settings/repositories" }'
```

| Field            | Type          | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `returnTo`       | string        | No       | Web app path to come back to. Default `/settings/repositories`. Anything that isn't a plain path in the app becomes the default. Ignored when `projectDraftId` is sent.                                                                                                                                                                                                                                                                 |
| `projectDraftId` | string (UUID) | No       | Installing from the [New project wizard](/modules/projects#connecting-an-org-or-installing-the-app-from-the-wizard): the caller's own open draft. The draft waits for the installation's repositories (`awaitingInstallation`) and selects the only one once synced; a failure is saved as its `lastError`; the browser returns to `/projects/new/{projectDraftId}`. `404 project_draft_not_found` if it isn't the caller's open draft. |

**200**

```http
Set-Cookie: sfdh_git_install_flow=tvQ6CnRclFyKuNgvp4CZcBw13svX8k20AI8gza3rsew; Path=/; HttpOnly; Max-Age=600; Secure; SameSite=Lax
Cache-Control: no-store
```

```json
{
  "installUrl": "https://github.com/apps/felizen-sfdh/installations/new?state=01a27036-9fcb-72cd-b807-c7a7451c7f06",
  "expiresAt": "2026-12-13T16:32:37.666Z"
}
```

| Field        | Type               | Description                                                                                                 |
| ------------ | ------------------ | ----------------------------------------------------------------------------------------------------------- |
| `installUrl` | string (URL)       | Navigate the browser here. The admin chooses the account and **Only select repositories**, then authorizes. |
| `expiresAt`  | string (date-time) | Installing must finish before this (10 minutes).                                                            |

**Errors**

| Status | `code`                  | When                                                                                       |
| ------ | ----------------------- | ------------------------------------------------------------------------------------------ |
| 403    | `forbidden`             | The role lacks `connections.manage`.                                                       |
| 503    | `github_not_configured` | The server has no `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID` or `GITHUB_APP_CLIENT_SECRET`. |

## The installation callback

`GET /v1/git-installations/github/callback`

Set `API_PUBLIC_URL` + `/v1/git-installations/github/callback` as the GitHub App's **Callback URL**, with **Request user authorization (OAuth) during installation** on (on staging, `https://staging.felizen.com/api/v1/git-installations/github/callback`). GitHub sends the browser here; the web app never calls it.

| Query parameter   | Description                                                                          |
| ----------------- | ------------------------------------------------------------------------------------ |
| `installation_id` | GitHub's installation ID. Only accepted if the installing user can see it.           |
| `code`            | OAuth code, exchanged once to verify the installing user, then the token is revoked. |
| `state`           | The flow's ID, from `installUrl`.                                                    |
| `setup_action`    | `install` or `update`.                                                               |
| `error`           | Set by GitHub when the user doesn't authorize.                                       |

It always answers `302` to the web app, on the `returnTo` page from the start (default `/settings/repositories`; `/projects/new/{projectDraftId}` from the wizard), and clears the `sfdh_git_install_flow` cookie. An installation that took longer than 10 minutes in the same browser also returns there, with `git_install_flow_invalid`.

**Installed.** The installation's ID; the worker is listing its repositories.

```text
302 Location: https://staging.felizen.com/settings/repositories?gitInstallationId=01a27036-a03f-74db-8eda-549b6d29513a
```

**Changed on GitHub.** Someone changed the repository selection from GitHub's own settings page, so there's no `state`. The webhook has already applied the change.

```text
302 Location: https://staging.felizen.com/settings/repositories?updated=github
```

**Failed.** `error`, `cause` and `fix`, to show on the page. Other query parameters of `returnTo` are kept.

```text
302 Location: https://staging.felizen.com/settings/repositories?error=installation_not_accessible&cause=Your+GitHub+account+cannot+see+this+installation+of+the+app.&fix=Install+the+app+from+a+GitHub+account+that+owns+or+administers+the+organization%2C+then+try+again.
```

### Callback errors

| `error`                          | When                                                                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `git_install_flow_invalid`       | No or wrong browser cookie, unknown or reused `state`, or more than 10 minutes since the start. Always on `/settings/repositories`. |
| `access_denied`                  | The user didn't authorize the app on GitHub.                                                                                        |
| `installation_missing`           | No (or a malformed) `installation_id`.                                                                                              |
| `github_authorization_missing`   | No `code`: **Request user authorization (OAuth) during installation** is off in the app's settings.                                 |
| `not_allowed`                    | The user who started was deactivated or lost `connections.manage` meanwhile.                                                        |
| `authorization_code_invalid`     | GitHub didn't accept the code (expired or used).                                                                                    |
| `github_app_credentials_invalid` | GitHub didn't recognise `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET`.                                                        |
| `github_token_error`             | Any other error from GitHub's token endpoint.                                                                                       |
| `installation_not_accessible`    | The GitHub user can't see that installation (a typed-in or someone else's installation ID).                                         |
| `installation_in_use`            | The installation is already connected to another workspace.                                                                         |
| `github_response_invalid`        | GitHub's answer couldn't be read.                                                                                                   |
| `github_unreachable`             | GitHub couldn't be reached.                                                                                                         |

Every failure after the flow was found is recorded as `git_installation.connect_failed`, with `metadata.reason` set to the code and `metadata.installationId`.

## Sync an installation

`POST /v1/git-installations/{id}/sync` · `connections.manage`

Queues a sync by the worker: read the installation and list its repositories again. Use it after accepting new permissions on GitHub, after fixing a problem in `lastError`, or where webhooks can't arrive (local development). Asking twice while a sync is queued adds one sync. Re-read the installation until `lastSyncedAt` changes.

```bash
curl -X POST https://staging.felizen.com/api/v1/git-installations/01a27036-a03f-74db-8eda-549b6d29513a/sync \
  -b "sfdh_session=…"
```

**202**

```json
{
  "installation": {
    "id": "01a27036-a03f-74db-8eda-549b6d29513a",
    "provider": "github",
    "installationId": "58213907",
    "accountLogin": "acme",
    "accountType": "Organization",
    "repositorySelection": "selected",
    "status": "active",
    "missingPermissions": [],
    "warning": null,
    "lastError": null,
    "lastSyncedAt": "2026-12-13T16:22:37.914Z",
    "activeRepositoryCount": 1,
    "manageUrl": "https://github.com/organizations/acme/settings/installations/58213907",
    "installedById": "9d86d460-f96e-4fcf-894f-41da0912c4ed",
    "installedAt": "2026-12-13T16:22:37.870Z",
    "createdAt": "2026-12-13T16:22:37.888Z",
    "updatedAt": "2026-12-13T16:22:37.951Z"
  },
  "sync": "queued"
}
```

| Field          | Type   | Description                                                   |
| -------------- | ------ | ------------------------------------------------------------- |
| `installation` | object | The [installation object](#installation-object) as it is now. |
| `sync`         | string | Always `queued`.                                              |

**Errors**

| Status | `code`                 | When                                                                           |
| ------ | ---------------------- | ------------------------------------------------------------------------------ |
| 403    | `forbidden`            | The role lacks `connections.manage`.                                           |
| 404    | `not_found`            | No such installation in this workspace.                                        |
| 409    | `conflict`             | The installation was uninstalled on GitHub (`status: removed`). Install again. |
| 503    | `git_sync_unavailable` | The job queue can't be reached. Try again in a few minutes.                    |

```json
{
  "error": {
    "code": "forbidden",
    "cause": "Your role (developer) cannot manage org and repo connections.",
    "fix": "Ask an admin in your workspace to do this, or to change your role.",
    "requestId": "c7f8116c-4bce-475d-adcc-82b7dfb39cf9"
  }
}
```

## GitHub webhooks

`POST /v1/webhooks/github`

Set `API_PUBLIC_URL` + `/v1/webhooks/github` as the GitHub App's **Webhook URL** (on staging, `https://staging.felizen.com/api/v1/webhooks/github`), content type `application/json` (form-encoded deliveries work too), with the secret in `GITHUB_WEBHOOK_SECRET`. GitHub calls it; nothing else should.

| Header                | Description                                                                |
| --------------------- | -------------------------------------------------------------------------- |
| `X-Hub-Signature-256` | `sha256=` + HMAC-SHA256 of the raw body with the webhook secret. Required. |
| `X-GitHub-Event`      | `installation`, `installation_repositories`, `ping`, …                     |
| `X-GitHub-Delivery`   | Delivery ID, kept on audit events.                                         |

Example delivery (GitHub's payload, shortened):

```json
{
  "action": "removed",
  "installation": { "id": 58213907 },
  "repository_selection": "selected",
  "repositories_added": [],
  "repositories_removed": [
    { "id": 712093345, "full_name": "acme/release-scripts", "private": true }
  ],
  "sender": { "login": "jdoe" }
}
```

**202**

```json
{ "result": "applied" }
```

| Field    | Type   | Description                                                                                                                                                                |
| -------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `result` | string | `applied` (changed an installation of a workspace), `ignored` (another event, or an installation no workspace has) or `pong` (GitHub's `ping` when the webhook is set up). |

What each event does is in [Webhooks](/modules/github-repositories#webhooks).

**Errors**

| Status | `code`                           | When                                       |
| ------ | -------------------------------- | ------------------------------------------ |
| 401    | `webhook_signature_invalid`      | Missing or wrong signature.                |
| 503    | `github_webhooks_not_configured` | The server has no `GITHUB_WEBHOOK_SECRET`. |

```json
{
  "error": {
    "code": "webhook_signature_invalid",
    "cause": "The webhook signature does not match.",
    "fix": "Check that the GitHub App’s webhook secret equals GITHUB_WEBHOOK_SECRET.",
    "requestId": "1690d6f9-4073-4049-bcb6-6cc2841af48d"
  }
}
```
