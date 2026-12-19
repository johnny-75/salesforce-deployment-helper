# Projects endpoints

Read projects, change their settings, and run the New project wizard. **Module:** [Projects](/modules/projects)

**Permissions:** listing and reading projects need any signed-in user (developers and viewers see settings read-only). Changing settings needs `projects.manage` in that project; every wizard endpoint needs `projects.manage` for the workspace (admins, and release managers with all projects). A wizard draft is visible only to the user who started it.

**Roles per project:** a user an admin [limited to selected projects](/api/users#choose-a-user-s-projects) only sees those projects. Every other project, including one that doesn't exist, answers `404 not_found`, so names stay private. In their projects, their project role decides what they may do; each project object says what that is in `permissions`.

## Project object

```json
{
  "id": "01a27050-0b60-77e9-99c9-08fb46879a82",
  "name": "Sales Cloud",
  "repository": {
    "id": "674f9d3c-1201-4cc5-9c89-bc6e1b3196cd",
    "fullName": "acme/salesforce-app",
    "defaultBranch": "main",
    "status": "active",
    "selectable": true
  },
  "releaseBranchPattern": "release/*",
  "prodOrg": {
    "id": "f22bb66f-a2a0-4700-8ebb-a8be79383f86",
    "orgId": "00D4f8a2306cf5edcb",
    "orgName": "Acme Corporation",
    "orgType": "production",
    "status": "connected",
    "maxApiVersion": "64.0"
  },
  "validationOrgs": [
    {
      "id": "3cd66d64-55f3-4957-ba4b-e8f02190e8c7",
      "orgId": "00Df2e66fb5819a670",
      "orgName": "Acme UAT",
      "orgType": "sandbox",
      "status": "connected",
      "maxApiVersion": "64.0"
    }
  ],
  "apiVersion": null,
  "effectiveApiVersion": "64.0",
  "mode": "self_deploy",
  "policy": {
    "version": 1,
    "defaultTestLevel": "RunLocalTests",
    "overrideRoles": ["admin", "release_manager"]
  },
  "sharedOrgs": [
    {
      "orgConnectionId": "f22bb66f-a2a0-4700-8ebb-a8be79383f86",
      "orgName": "Acme Corporation",
      "projects": [{ "id": "01a27050-0abd-75c8-8304-7d3393327298", "name": "Service Cloud" }],
      "message": "Acme Corporation is also used by \"Service Cloud\". Only one deploy or validation runs in an org at a time, so their deploys and validations queue behind each other."
    }
  ],
  "permissions": [
    "connections.manage",
    "projects.manage",
    "releases.create",
    "checks.run",
    "blockers.override",
    "deploys.approve",
    "api_tokens.manage",
    "reports.view",
    "audit.view",
    "users.view",
    "users.manage"
  ],
  "lastDeployedCommitSha": "e4b1c9d27a5f3e8b6c0d2a4f6e8b0c1d3e5f7a9b",
  "lastDeployedAt": "2026-12-12T15:04:00.000Z",
  "createdById": "dd46846a-2eaf-4d86-b935-a639b6b5c942",
  "createdAt": "2026-12-13T16:50:23.713Z",
  "updatedAt": "2026-12-13T16:50:23.713Z"
}
```

| Field                        | Type                  | Description                                                                                                                                                                                                                        |
| ---------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                         | string (UUID)         | Project ID.                                                                                                                                                                                                                        |
| `name`                       | string                | Unique in the workspace, ignoring case.                                                                                                                                                                                            |
| `repository.id`              | string (UUID)         | The [repository connection](/api/git-connections#repository-object).                                                                                                                                                               |
| `repository.fullName`        | string                | `owner/name`.                                                                                                                                                                                                                      |
| `repository.defaultBranch`   | string \| null        | The repository's default branch on GitHub.                                                                                                                                                                                         |
| `repository.status`          | string                | `active` or `disabled` (removed from the GitHub App).                                                                                                                                                                              |
| `repository.selectable`      | boolean               | False when the GitHub App can no longer read it: checks will fail until it is added back.                                                                                                                                          |
| `releaseBranchPattern`       | string                | Branches releases are cut from. `*` matches any characters except `/`.                                                                                                                                                             |
| `prodOrg`                    | object                | The production org. Fields below.                                                                                                                                                                                                  |
| `prodOrg.id`                 | string (UUID)         | The [org connection](/api/org-connections#org-connection-object).                                                                                                                                                                  |
| `prodOrg.orgId`              | string                | 18-character Salesforce org ID.                                                                                                                                                                                                    |
| `prodOrg.orgName`            | string \| null        | The org's name in Salesforce.                                                                                                                                                                                                      |
| `prodOrg.orgType`            | string                | `production` or `sandbox`, as the last check found.                                                                                                                                                                                |
| `prodOrg.status`             | string                | `checking`, `connected` or `error`.                                                                                                                                                                                                |
| `prodOrg.maxApiVersion`      | string \| null        | Newest API version the org supports.                                                                                                                                                                                               |
| `validationOrgs`             | array                 | The validation sandboxes, in order (the first is the default). Same fields as `prodOrg`.                                                                                                                                           |
| `apiVersion`                 | string \| null        | The chosen API version, e.g. `62.0`. `null`: the newest the production org supports.                                                                                                                                               |
| `effectiveApiVersion`        | string \| null        | What checks and deploys use: `apiVersion`, or else `prodOrg.maxApiVersion`. `null` while the org's versions are unknown.                                                                                                           |
| `mode`                       | string                | `self_deploy` (Mode A), `ci_gate` (Mode B) or `both`.                                                                                                                                                                              |
| `policy.version`             | number                | Policy schema version (1).                                                                                                                                                                                                         |
| `policy.defaultTestLevel`    | string                | `RunLocalTests` or `RunSpecifiedTests`.                                                                                                                                                                                            |
| `policy.overrideRoles`       | array of strings      | Roles that may override blockers in this project: `admin`, `release_manager`.                                                                                                                                                      |
| `sharedOrgs`                 | array                 | This project's orgs that other projects use too. Empty when none.                                                                                                                                                                  |
| `sharedOrgs.orgConnectionId` | string (UUID)         | The shared org.                                                                                                                                                                                                                    |
| `sharedOrgs.orgName`         | string                | Its name (or org ID).                                                                                                                                                                                                              |
| `sharedOrgs.projects`        | array                 | The other projects using it: `{ id, name }`. For a user limited to selected projects, only their own projects.                                                                                                                     |
| `sharedOrgs.message`         | string                | Ready to show: who shares it and that deploys queue behind each other. Projects the user can't see are counted, not named ("is also used by 1 other project").                                                                     |
| `permissions`                | array of strings      | What the signed-in user may do in this project: their workspace role's [permissions](/reference/rbac), or for a user limited to selected projects, their project role's. Use it to show or hide actions such as **Edit settings**. |
| `lastDeployedCommitSha`      | string \| null        | The commit production was last deployed from; [new releases](/api/releases) are compared with it. Null before the first deploy through the app.                                                                                    |
| `lastDeployedAt`             | string (ISO) \| null  | When that deploy finished.                                                                                                                                                                                                         |
| `createdById`                | string (UUID) \| null | Who finished the wizard.                                                                                                                                                                                                           |
| `createdAt` / `updatedAt`    | string (date-time)    | When it was created and last changed.                                                                                                                                                                                              |

## List projects

`GET /v1/projects`

Sorted by name. Returns `{ "projects": [ …project objects ] }`: every project, or for a user limited to selected projects, only theirs.

```bash
curl https://staging.felizen.com/api/v1/projects -b "sfdh_session=…"
```

| Field      | Type  | Description                         |
| ---------- | ----- | ----------------------------------- |
| `projects` | array | [Project objects](#project-object). |

## Get one project

`GET /v1/projects/{id}`

One [project object](#project-object). `404 not_found` if it doesn't exist, belongs to another workspace, or the user is limited to other projects.

## Who has access to a project

`GET /v1/projects/{id}/access` · `users.view` (every role)

Everyone who can work in the project, sorted by email: admins and users with all projects (through their workspace role), and users limited to selected projects that include this one (through their project role). Deactivated users are left out.

```http
GET /v1/projects/fd5e8065-2e97-4c37-bd59-452599fbc0d0/access
x-sfdh-user-id: ee089126-ddd5-4fb0-bf8b-5a7ebb2f70d4
```

```json
{
  "users": [
    {
      "id": "ee089126-ddd5-4fb0-bf8b-5a7ebb2f70d4",
      "email": "admin@acme.test",
      "name": null,
      "status": "active",
      "role": "admin",
      "via": "workspace"
    },
    {
      "id": "abfdd81f-cf87-46d1-97f4-ae74b6aaa227",
      "email": "priya.patel@acme.test",
      "name": "Priya Patel",
      "status": "active",
      "role": "developer",
      "via": "project"
    }
  ]
}
```

| Field            | Type           | Description                                                                                        |
| ---------------- | -------------- | -------------------------------------------------------------------------------------------------- |
| `users`          | array          | One entry per person.                                                                              |
| `users[].id`     | string (UUID)  | The user.                                                                                          |
| `users[].email`  | string         | Their email.                                                                                       |
| `users[].name`   | string \| null | Display name; `null` until they finish sign-up.                                                    |
| `users[].status` | string         | `active` or `invited`.                                                                             |
| `users[].role`   | string         | The role that applies in this project: `admin`, `release_manager`, `developer` or `viewer`.        |
| `users[].via`    | string         | `workspace`: their workspace role, in every project. `project`: a role given in this project only. |

Errors: `401 unauthenticated`, `404 not_found` (as for [Get one project](#get-one-project)).

## Change a project's settings

`PATCH /v1/projects/{id}` · `projects.manage`

Send only the settings to change. Each changed setting is checked like in the wizard (see [problem codes](#problem-codes)); the first problem refuses the save. Returns the updated [project object](#project-object) and writes `project.updated` with the changed settings before and after. Saving unchanged values writes nothing.

```bash
curl -X PATCH https://staging.felizen.com/api/v1/projects/01a27050-0b60-77e9-99c9-08fb46879a82 \
  -H "Content-Type: application/json" -b "sfdh_session=…" \
  -d '{ "releaseBranchPattern": "release/v*", "policy": { "defaultTestLevel": "RunSpecifiedTests", "overrideRoles": ["admin"] } }'
```

| Field                        | Type           | Description                                                                                       |
| ---------------------------- | -------------- | ------------------------------------------------------------------------------------------------- |
| `name`                       | string         | 1–100 characters.                                                                                 |
| `repoConnectionId`           | string (UUID)  | A selectable repository.                                                                          |
| `releaseBranchPattern`       | string         | 1–200 characters, e.g. `release/*`.                                                               |
| `prodOrgConnectionId`        | string (UUID)  | A connected production org.                                                                       |
| `validationOrgConnectionIds` | array of UUIDs | 1–10 connected sandboxes, no repeats. Replaces the list.                                          |
| `apiVersion`                 | string \| null | `NN.0`, at most the production org's `maxApiVersion`. `null`: always the newest the org supports. |
| `mode`                       | string         | `self_deploy`, `ci_gate` or `both`.                                                               |
| `policy`                     | object         | Both fields: `defaultTestLevel` and `overrideRoles` (at least one role).                          |

**200** the [project object](#project-object). Errors: `400` a [problem code](#problem-codes) or `bad_request`, `403 forbidden` without `projects.manage` in this project, `404 not_found` (also for a project the user is limited away from), `409 name_taken`.

A user limited to selected projects whose role in this project is too low gets the project role and the role to ask for:

```json
{
  "error": {
    "code": "forbidden",
    "cause": "Your role in this project (developer) cannot create projects and change their settings.",
    "fix": "Ask an admin for the release manager role in this project.",
    "requestId": "32d37dea-ed11-4573-9d54-6657013979a1"
  }
}
```

Everyone else gets their workspace role:

```json
{
  "error": {
    "code": "forbidden",
    "cause": "Your role (developer) cannot create projects and change their settings.",
    "fix": "Ask an admin in your workspace to do this, or to change your role.",
    "requestId": "60c0bf79-2013-4e05-89ca-3aa7891ff7d6"
  }
}
```

## The New project wizard

The wizard keeps its progress in a **draft** on the server: owned by the user who started it and kept for 24 hours after its last change. See [how the wizard works](/modules/projects#the-new-project-wizard).

### Draft object

```json
{
  "id": "01a27050-0af5-72ab-8c44-fed4418de83d",
  "step": "validation_orgs",
  "values": {
    "name": "Sales Cloud",
    "repoConnectionId": "674f9d3c-1201-4cc5-9c89-bc6e1b3196cd",
    "releaseBranchPattern": "release/*",
    "prodOrgConnectionId": "f22bb66f-a2a0-4700-8ebb-a8be79383f86",
    "validationOrgConnectionIds": [],
    "apiVersion": null,
    "mode": "both",
    "policy": { "defaultTestLevel": "RunLocalTests", "overrideRoles": ["admin", "release_manager"] }
  },
  "problems": [],
  "sharedOrgs": [
    {
      "orgConnectionId": "f22bb66f-a2a0-4700-8ebb-a8be79383f86",
      "orgName": "Acme Corporation",
      "projects": [{ "id": "01a27050-0abd-75c8-8304-7d3393327298", "name": "Service Cloud" }],
      "message": "Acme Corporation is also used by \"Service Cloud\". Only one deploy or validation runs in an org at a time, so their deploys and validations queue behind each other."
    }
  ],
  "lastError": null,
  "awaitingInstallation": null,
  "defaultApiVersion": "64.0",
  "connections": {
    "canManage": false,
    "admins": [
      { "id": "c49ea521-b464-4575-b74a-a9645252dc9f", "name": "Ada Admin", "email": "ada@acme.com" }
    ]
  },
  "createdAt": "2026-12-13T16:50:23.605Z",
  "updatedAt": "2026-12-13T16:50:23.632Z",
  "expiresAt": "2026-12-14T16:50:23.631Z"
}
```

| Field                               | Type               | Description                                                                                                                                       |
| ----------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                | string (UUID)      | Draft ID. The wizard's page is `/projects/new/{id}`.                                                                                              |
| `step`                              | string             | Where the user is: `name`, `repository`, `production_org`, `validation_orgs` or `settings`.                                                       |
| `values`                            | object             | Everything entered so far, with defaults for the rest. Same fields as [PATCH](#save-wizard-progress); unset references are `null` (or `[]`).      |
| `problems`                          | array              | What would stop the project being created, for the values chosen so far: `{ field, code, cause, fix }`. See [problem codes](#problem-codes).      |
| `sharedOrgs`                        | array              | Chosen orgs other projects already use. Same shape as on the [project object](#project-object).                                                   |
| `lastError`                         | object \| null     | Why the last org connect or GitHub App install from this wizard failed: `{ code, cause, fix }`. Cleared by the next save or a successful connect. |
| `awaitingInstallation`              | object \| null     | The GitHub App was installed from this wizard and its repository isn't chosen yet.                                                                |
| `awaitingInstallation.id`           | string (UUID)      | The [installation](/api/git-connections#installation-object). List its repositories first.                                                        |
| `awaitingInstallation.accountLogin` | string             | The GitHub account it is installed on.                                                                                                            |
| `awaitingInstallation.synced`       | boolean            | `false` while the worker is still listing its repositories: read the draft again every 2 seconds. Once `true`, the only repository is selected.   |
| `defaultApiVersion`                 | string \| null     | The production org's newest API version: what an empty `apiVersion` means.                                                                        |
| `connections.canManage`             | boolean            | Whether the user can connect orgs and install the GitHub App (`connections.manage`).                                                              |
| `connections.admins`                | array              | When `canManage` is false: the workspace's active admins, `{ id, name, email }`, for "Ask an admin to connect an org". Empty otherwise.           |
| `createdAt` / `updatedAt`           | string (date-time) | When it was started and last changed.                                                                                                             |
| `expiresAt`                         | string (date-time) | 24 hours after the last change. After that the draft is gone (`404 project_draft_not_found`).                                                     |

### Start the wizard

`POST /v1/project-drafts` · `projects.manage`

```bash
curl -X POST https://staging.felizen.com/api/v1/project-drafts \
  -H "Content-Type: application/json" -b "sfdh_session=…" -d '{ "name": "Sales Cloud" }'
```

| Field  | Type   | Required | Description                 |
| ------ | ------ | -------- | --------------------------- |
| `name` | string | No       | The name, if already typed. |

**201** a [draft object](#draft-object) at step `name`. `409 conflict` when the user already has 20 unfinished wizards.

### List the user's unfinished wizards

`GET /v1/project-drafts` · `projects.manage`

The caller's open drafts, last changed first: `{ "drafts": [ …draft objects ] }`. Use it for **Projects → Unfinished**.

| Field    | Type  | Description                     |
| -------- | ----- | ------------------------------- |
| `drafts` | array | [Draft objects](#draft-object). |

### Read a wizard

`GET /v1/project-drafts/{id}` · `projects.manage`

One [draft object](#draft-object). Read it when the wizard opens, and again after returning from Salesforce or GitHub. `404 project_draft_not_found` if it isn't the caller's, has expired or was finished.

### Save wizard progress

`PATCH /v1/project-drafts/{id}` · `projects.manage`

Send what changed on the current step, and the step to show next. A changed value that can never work is refused at once with its [problem code](#problem-codes); values that are only incomplete (no sandbox yet, an org still being checked) are accepted and listed in `problems`. Every save keeps the draft for another 24 hours and clears `lastError`.

```bash
curl -X PATCH https://staging.felizen.com/api/v1/project-drafts/01a27050-0af5-72ab-8c44-fed4418de83d \
  -H "Content-Type: application/json" -b "sfdh_session=…" \
  -d '{ "step": "validation_orgs", "repoConnectionId": "674f9d3c-1201-4cc5-9c89-bc6e1b3196cd", "prodOrgConnectionId": "f22bb66f-a2a0-4700-8ebb-a8be79383f86" }'
```

| Field                        | Type           | Description                                                                       |
| ---------------------------- | -------------- | --------------------------------------------------------------------------------- |
| `step`                       | string         | `name`, `repository`, `production_org`, `validation_orgs` or `settings`.          |
| `name`                       | string         | 1–100 characters.                                                                 |
| `repoConnectionId`           | string (UUID)  | From `GET /v1/repo-connections?selectable=true`. Ends any `awaitingInstallation`. |
| `releaseBranchPattern`       | string         | 1–200 characters.                                                                 |
| `prodOrgConnectionId`        | string (UUID)  | From `GET /v1/org-connections`, a production org.                                 |
| `validationOrgConnectionIds` | array of UUIDs | Sandboxes, up to 10, no repeats. Replaces the list.                               |
| `apiVersion`                 | string \| null | `NN.0`, or `null` for the newest the production org supports.                     |
| `mode`                       | string         | `self_deploy`, `ci_gate` or `both`.                                               |
| `policy`                     | object         | `{ defaultTestLevel, overrideRoles }`.                                            |

**200** the [draft object](#draft-object).

```json
{
  "error": {
    "code": "org_not_production",
    "cause": "Acme UAT is a sandbox. A project's production org must be a production org.",
    "fix": "Pick a production org, or connect one with org type Production.",
    "requestId": "9a7e6157-09ce-45ef-8f46-cfbcca539970"
  }
}
```

```json
{
  "error": {
    "code": "api_version_unsupported",
    "cause": "API version 65.0 is above what Acme Corporation supports (64.0).",
    "fix": "Choose 64.0 or lower, or leave it empty to always use the newest version the org supports.",
    "requestId": "5b5d864c-707c-4f5b-a5e6-125f208f35f2"
  }
}
```

### Connect an org or install the GitHub App from the wizard

Send `projectDraftId` to [`POST /v1/org-connections/oauth/start`](/api/org-connections#start-connecting-an-org) or [`POST /v1/git-installations/github/start`](/api/git-connections#start-installing-the-github-app), then navigate the whole page to the URL it returns. The browser comes back to `/projects/new/{draftId}` with `orgConnectionId`, `gitInstallationId`, or `error`, `cause` and `fix`. Read the draft again: the new org is already selected, or `awaitingInstallation` is set, or `lastError` holds the failure.

### Finish the wizard

`POST /v1/project-drafts/{id}/finish` · `projects.manage`

Checks every setting again, creates the project, deletes the draft and writes `project.created`, in one transaction. No body.

```bash
curl -X POST https://staging.felizen.com/api/v1/project-drafts/01a27050-0af5-72ab-8c44-fed4418de83d/finish -b "sfdh_session=…"
```

**201** the new [project object](#project-object). On any problem nothing is created and the first [problem](#problem-codes) is the error; `GET` the draft to show them all.

```json
{
  "error": {
    "code": "validation_org_required",
    "cause": "No validation sandbox is chosen.",
    "fix": "Pick at least one sandbox to validate releases in.",
    "requestId": "0fc58377-b41a-4d32-abfd-b64ec9a723b1"
  }
}
```

### Cancel the wizard

`DELETE /v1/project-drafts/{id}` · `projects.manage`

**204**. `404 project_draft_not_found` if it isn't the caller's open draft.

```json
{
  "error": {
    "code": "project_draft_not_found",
    "cause": "This New project wizard was not found. Wizards are kept for 24 hours after their last change, and only for the person who started them.",
    "fix": "Start a new project from Projects → New project.",
    "requestId": "70dcfe7f-1cfa-4325-b8a8-d8170f2731bb"
  }
}
```

## Problem codes

Returned as `problems` on a draft, and as the error `code` (HTTP 400, `name_taken` 409) when a save or finish is refused. Each comes with its own `cause` and `fix`.

| Code                      | Field                        | When                                                                                                    | Refused on save?    |
| ------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------- |
| `name_required`           | `name`                       | No name.                                                                                                | Finish only         |
| `name_taken`              | `name`                       | Another project has this name, ignoring case.                                                           | Yes (409)           |
| `repository_required`     | `repoConnectionId`           | No repository.                                                                                          | Finish only         |
| `repository_not_found`    | `repoConnectionId`           | Not a repository of this workspace.                                                                     | Yes                 |
| `repository_unavailable`  | `repoConnectionId`           | The GitHub App can no longer read it (removed from the installation, or the app suspended/uninstalled). | Yes                 |
| `branch_pattern_invalid`  | `releaseBranchPattern`       | Not a valid branch name pattern.                                                                        | Yes                 |
| `production_org_required` | `prodOrgConnectionId`        | No production org.                                                                                      | Finish only         |
| `org_not_found`           | either org field             | Not an org of this workspace.                                                                           | Yes                 |
| `org_not_production`      | `prodOrgConnectionId`        | The org is a sandbox.                                                                                   | Yes                 |
| `org_not_sandbox`         | `validationOrgConnectionIds` | A validation org is a production org.                                                                   | Yes                 |
| `org_used_twice`          | `validationOrgConnectionIds` | The production org is also listed as a validation sandbox.                                              | Yes                 |
| `org_checking`            | either org field             | The org is still being checked, so its type isn't known yet. Wait a few seconds.                        | Finish only         |
| `org_connection_error`    | either org field             | The org's last check failed; `cause` and `fix` are the check's.                                         | Finish and settings |
| `validation_org_required` | `validationOrgConnectionIds` | No validation sandbox.                                                                                  | Finish only         |
| `api_version_unsupported` | `apiVersion`                 | Above the production org's `maxApiVersion`.                                                             | Yes                 |
| `api_version_unknown`     | `apiVersion`                 | A version is chosen but the production org's versions aren't known yet (check the org again).           | Finish and settings |

Saving project settings (`PATCH /v1/projects/{id}`) applies the "finish" rules to the settings it changes.
