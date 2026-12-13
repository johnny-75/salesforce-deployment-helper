# GitHub repository connections

Connects a workspace's GitHub repositories through a GitHub App installed on **chosen repositories only**, so the app can't read the rest of the company's code. An admin clicks **Install GitHub App**, picks repositories on GitHub, and comes back to see exactly those repositories, ready for projects to use. When someone adds or removes a repository from the installation on GitHub, a webhook updates the list. No GitHub token is ever stored: the worker mints a short-lived installation token for each job.

**Feature area:** Connections · **Code:** `apps/api/src/git-connections`, `apps/api/src/auth/github-app.ts`, `packages/git-client`, `apps/worker/src/git-installations`

## Prerequisites

- [Sign-in and RBAC](/modules/auth-rbac): installing and syncing need `connections.manage` (admins). Everyone in the workspace can see installations and repositories.
- A GitHub App registered for this deployment, with **Request user authorization (OAuth) during installation** turned on. See [Setup](#setup).
- Redis and the worker running (the `git-installations` queue).

## How it works

### Installing the app

```text
web app ──POST /v1/git-installations/github/start──▶ api   (state saved, cookie set)
browser ──── github.com/apps/<slug>/installations/new?state=… ────▶ GitHub
           (admin picks "Only select repositories", installs, authorizes)
GitHub ──redirect with code, installation_id, state──▶ api /v1/git-installations/github/callback
api ── code ──▶ GitHub: user token ──▶ GET /user/installations: can this user see installation_id?
api: revoke the user token; git_installations row, audit event, queue "sync"
api ──redirect──▶ web app /settings/repositories?gitInstallationId=…
worker: app JWT ──▶ installation token (memory only) ──▶ list repositories ──▶ repo_connections
```

1. **Start.** [`POST /v1/git-installations/github/start`](/api/git-connections#start-installing-the-github-app) saves an installation flow (`git_install_flows`, 10 minutes) and sets the `sfdh_git_install_flow` cookie (HttpOnly, SameSite=Lax), whose hash ties the flow to this browser. It answers with the app's install URL with the flow ID as `state`; the web app navigates there.
2. **Install on GitHub.** The admin picks the account, chooses **Only select repositories** and the repositories, and installs. Because the app asks for user authorization during installation, GitHub then asks them to authorize it, and redirects to the callback with `installation_id`, `code` and `state`.
3. **Callback.** The API deletes the flow (single use), and checks it hasn't expired and that the cookie matches. It checks the user who started it is still active with `connections.manage`.
4. **Verify the installer.** An installation ID in a URL proves nothing: anyone could type another company's ID. So the API exchanges `code` for a short-lived user token and asks GitHub which installations of this app that user can see (`GET /user/installations`). Only an installation on the list is accepted, with the account name and repository selection GitHub reports. The user token is then revoked (`DELETE /applications/{client_id}/token`) and dropped. It's never stored or logged.
5. **Store.** In one transaction: the `git_installations` row (status `active`) and a `git_installation.connected` audit event. Installing again on the same account updates the row (`git_installation.reconnected`). An installation another workspace already has is refused (`installation_in_use`).
6. **Sync.** The API queues a sync and redirects to the page the user started from with `gitInstallationId`. Problems redirect there too, with `error`, `cause` and `fix` (see [callback errors](/api/git-connections#callback-errors)), and are audited as `git_installation.connect_failed`.

Exchanging the code and checking the installer is the auth module's job (it's in `apps/api/src/auth/`), like the Salesforce code exchange. It only proves who came back from GitHub. Everything that reads repositories runs in the worker.

### Syncing repositories

The worker's `GitInstallationSyncer` runs after every install, after webhooks, and when an admin asks with [Sync](/api/git-connections#sync-an-installation):

1. Reads the installation as the app (`GET /app/installations/{id}`, signed with an RS256 JWT from the app's private key): account, repository selection, granted permissions, suspension.
2. Unless it's suspended, mints an installation token and lists every repository the installation can read (`GET /installation/repositories`, 100 per page). The token lives inside the Octokit client made for this call and is gone with it. The next job mints a new one.
3. Makes `repo_connections` match, in one transaction: new repositories are added; renamed ones and changed default branches are updated; repositories no longer listed are **disabled** (`removed_from_installation`), never deleted, so projects that used them keep pointing at them. A repository added back is re-enabled on its old row.
4. Records the installation's account, selection and missing permissions, and `lastSyncedAt`.

| Result          | When                                    | Effect                                                                      |
| --------------- | --------------------------------------- | --------------------------------------------------------------------------- |
| Synced          | GitHub answered                         | Repositories reconciled, `status: active`                                   |
| Suspended       | The installation is suspended on GitHub | `status: suspended`; repositories left as they are, but none are selectable |
| Removed         | GitHub no longer knows the installation | `status: removed`; every repository disabled (`installation_removed`)       |
| `lastError` set | GitHub couldn't be used                 | See the table below; the repository list is unchanged                       |

| `lastError.code`                 | When                                                                                   | Retried |
| -------------------------------- | -------------------------------------------------------------------------------------- | ------- |
| `github_unreachable`             | Network error, timeout (20 s per request) or GitHub 5xx                                | Yes     |
| `github_rate_limited`            | GitHub's API rate limit                                                                | Yes     |
| `installation_busy`              | The installation kept changing (webhooks) while it was being read                      | Yes     |
| `github_app_credentials_invalid` | GitHub refused the app's JWT: `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` don't match | No      |
| `installation_suspended`         | Suspended between reading the installation and listing its repositories                | No      |
| `github_not_configured`          | The worker has no `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY`                           | No      |
| `github_error`                   | Any other GitHub error                                                                 | No      |

Retried problems are tried 3 times (10 s, 20 s backoff) before they're recorded.

**Sync and webhooks at the same time.** A sync writes its list only if the installation hasn't changed since the sync read it (it compares `updated_at`). Every webhook that changes repositories moves `updated_at`. So a sync that read GitHub just before a repository was removed can't re-enable it: it notices and reads GitHub again (up to 3 times, then the queue retries later).

### Permissions the app asks for

| Permission      | Access | Why                                                                              |
| --------------- | ------ | -------------------------------------------------------------------------------- |
| Contents        | Read   | Read the release's metadata and the last deployed commit for drift and manifests |
| Metadata        | Read   | Required by GitHub for every app; repository names and default branches          |
| Checks          | Write  | Mode B: show check results on pull requests                                      |
| Commit statuses | Write  | Mode B: pass or fail the commit                                                  |

Nothing else: the app can't push code, open pull requests, or read issues or secrets. If an account owner hasn't accepted a permission (for example after the app asks for a new one), the installation's `missingPermissions` lists it (as `contents:read`) and `warning` says what to do. An installation on **All repositories** gets a warning too, recommending **Only select repositories**.

### Webhooks

GitHub sends the app's events to [`POST /v1/webhooks/github`](/api/git-connections#github-webhooks). Every delivery must carry a valid `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `GITHUB_WEBHOOK_SECRET`); anything else gets `401`. Events for installations no workspace has are ignored.

| Event                       | Action                     | Effect                                                                                          | Audit                          |
| --------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------ |
| `installation_repositories` | `removed`                  | Those repositories are disabled at once (`removed_from_installation`) and stop being selectable | `repo_connection.disabled`     |
| `installation_repositories` | `added`                    | Added (or re-enabled) at once; the sync fills in the default branch                             | `repo_connection.added`        |
| `installation`              | `suspend`                  | `status: suspended`; no repository is selectable                                                | `git_installation.suspended`   |
| `installation`              | `unsuspend`                | `status: active`                                                                                | `git_installation.unsuspended` |
| `installation`              | `deleted`                  | `status: removed` for good; every repository disabled (`installation_removed`)                  | `git_installation.removed`     |
| `installation`              | `new_permissions_accepted` | Sync, to update `missingPermissions`                                                            | —                              |
| `ping`, anything else       |                            | Answered, nothing changes                                                                       | —                              |

Every repository change also queues a sync, which reconciles with what GitHub reports. Webhook audit events are by the system; `metadata` holds the GitHub user who made the change (`githubSender`), the event, the action and the delivery ID. Once an installation is removed, late deliveries for it change nothing.

### Data

`git_installations`, one row per GitHub App installation. Unique on `(provider, external_id)` across all workspaces, so an installation belongs to one workspace at most:

| Column                            | Description                                               |
| --------------------------------- | --------------------------------------------------------- |
| `id`, `tenant_id`                 | Installation ID in the app, and workspace.                |
| `provider`                        | `github`.                                                 |
| `external_id`                     | GitHub's installation ID (digits, checked by constraint). |
| `account_login`                   | The GitHub organization or user it's installed on.        |
| `account_type`                    | `Organization` or `User`.                                 |
| `repository_selection`            | `selected` or `all`.                                      |
| `status`                          | `active`, `suspended` or `removed`.                       |
| `missing_permissions`             | Required permissions not granted, as `name:level`.        |
| `last_error`                      | `{ code, cause, fix }` of the last failed sync.           |
| `last_synced_at`                  | When the worker last finished a sync.                     |
| `installed_by_id`, `installed_at` | Who installed (or last reinstalled) it, and when.         |

`repo_connections`, one row per repository per installation (unique on `installation_id, external_id`):

| Column                                     | Description                                                                                                                               |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `tenant_id`, `installation_id`       | Repository ID in the app, workspace, installation. The foreign key includes `tenant_id`, so it can't cross workspaces.                    |
| `external_id`                              | GitHub's repository ID, stable across renames and transfers.                                                                              |
| `full_name`, `default_branch`, `private`   | As GitHub last reported them. `default_branch` is null until the first sync after a webhook added it.                                     |
| `status`, `disabled_reason`, `disabled_at` | `active`, or `disabled` with a reason (`removed_from_installation`, `installation_removed`) and time. A constraint keeps them consistent. |

`git_install_flows` holds installations in progress: the SHA-256 of the browser cookie and the return path. Each is deleted when its callback arrives; expired ones are cleaned up when someone starts a new one.

All three tables have `tenant_id` and a `tenant_isolation` RLS policy. The app role can't delete an installation or a repository, or change their workspace or GitHub IDs. Two `SECURITY DEFINER` functions are the only cross-tenant lookups: `auth_find_git_install_flow_tenant(state)` for the callback, and `webhook_find_git_installation(provider, external_id)` for verified webhooks. Each returns only the workspace (and row) ID; everything else is read under RLS.

### Security

| Threat                                            | Defence                                                                                                                                         |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading code nobody chose                         | The app is installed on selected repositories; "All repositories" gets a warning. Read-only Contents.                                           |
| Claiming someone else's installation              | The installer is verified with GitHub (OAuth code → `/user/installations`) before an installation is tied to a workspace.                       |
| Login CSRF (someone else's installation attached) | `state` is a single-use, 10-minute flow tied to the starting browser's cookie and user.                                                         |
| One installation in two workspaces                | Unique index across workspaces; the second gets `installation_in_use`.                                                                          |
| Forged webhooks                                   | HMAC-SHA256 signature over the raw body, compared in constant time; unsigned deliveries are refused before anything is read.                    |
| Stale sync undoing a removal                      | Optimistic check on `updated_at`; the sync re-reads GitHub.                                                                                     |
| Token at rest                                     | None stored. Installation tokens (1 hour) are minted per job and held in memory; the installer's user token is revoked right after use.         |
| Token in logs                                     | `ghs_`, `ghu_` and other GitHub token shapes, and the PEM private key, are redacted by the [log redaction](/modules/token-vault#log-redaction). |
| Private key exposure                              | Only the worker has `GITHUB_APP_PRIVATE_KEY` (Secrets Manager on AWS, the server's `.env` on staging). The API never sees it.                   |

## Setup

### Register the GitHub App

One GitHub App serves every customer. The [runbook](/operations/deployment-runbook#one-time-step-github-app) has the steps for staging. For local development, register your own app the same way under **GitHub → Settings → Developer settings → GitHub Apps → New GitHub App**:

1. **Callback URL** `http://localhost:3000/v1/git-installations/github/callback`, and tick **Request user authorization (OAuth) during installation**. Leave **Expire user authorization tokens** on.
2. **Webhook**: active, URL `https://<your tunnel>/v1/webhooks/github` (GitHub can't reach localhost; use a tunnel such as smee.io or ngrok, or untick **Active** and use **Sync** instead), a random secret (`openssl rand -hex 32`).
3. **Repository permissions**: Contents read, Metadata read, Checks read and write, Commit statuses read and write. No organization or account permissions.
4. **Subscribe to events**: none are needed; installation events are always sent.
5. **Where can this GitHub App be installed?** Any account.
6. Create it, then **Generate a private key** and a **client secret**. Put everything in `.env`:

   ```bash
   GITHUB_APP_SLUG=sfdh-local-jdoe        # from the app's public URL github.com/apps/<slug>
   GITHUB_APP_ID=1234567
   GITHUB_APP_CLIENT_ID=Iv23li...
   GITHUB_APP_CLIENT_SECRET=...
   GITHUB_WEBHOOK_SECRET=...
   GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----\n"
   ```

7. Restart the api and worker. Without the slug, client ID and secret, **Install GitHub App** answers `503 github_not_configured`.

### Environment

| Variable                   | Used by     | Description                                                                              |
| -------------------------- | ----------- | ---------------------------------------------------------------------------------------- |
| `GITHUB_APP_SLUG`          | api         | The app's URL name (`github.com/apps/<slug>`). Empty: installing is off.                 |
| `GITHUB_APP_CLIENT_ID`     | api         | The app's OAuth client ID, used once per install to verify the installer.                |
| `GITHUB_APP_CLIENT_SECRET` | api         | Its client secret.                                                                       |
| `GITHUB_WEBHOOK_SECRET`    | api         | The app's webhook secret. Empty: webhooks are refused (`503`).                           |
| `GITHUB_APP_ID`            | worker      | The App ID.                                                                              |
| `GITHUB_APP_PRIVATE_KEY`   | worker      | The app's PEM private key (literal `\n` accepted). In AWS it comes from Secrets Manager. |
| `GITHUB_URL`               | api         | Default `https://github.com`. GitHub Enterprise Server: `https://<host>`.                |
| `GITHUB_API_URL`           | api, worker | Default `https://api.github.com`. GitHub Enterprise Server: `https://<host>/api/v3`.     |

The callback URL is `API_PUBLIC_URL` + `/v1/git-installations/github/callback`; the webhook URL is `API_PUBLIC_URL` + `/v1/webhooks/github`.

## Usage

| Endpoint                                                                                          | Does                                                | Permission           |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------- | -------------------- |
| [`GET /v1/git-installations`](/api/git-connections#list-installations)                            | List the workspace's installations                  | Any signed-in user   |
| [`GET /v1/git-installations/{id}`](/api/git-connections#get-one-installation)                     | One installation                                    | Any signed-in user   |
| [`POST /v1/git-installations/github/start`](/api/git-connections#start-installing-the-github-app) | Start installing (returns the GitHub URL)           | `connections.manage` |
| [`GET /v1/git-installations/github/callback`](/api/git-connections#the-installation-callback)     | GitHub's redirect back                              | None (browser)       |
| [`POST /v1/git-installations/{id}/sync`](/api/git-connections#sync-an-installation)               | List the repositories again                         | `connections.manage` |
| [`GET /v1/repo-connections`](/api/git-connections#list-repositories)                              | List repositories (`?selectable=true` for projects) | Any signed-in user   |
| [`POST /v1/webhooks/github`](/api/git-connections#github-webhooks)                                | GitHub's webhook deliveries                         | Webhook signature    |

In the web app, repositories are listed under **Settings → Repositories** (`/settings/repositories`), with a link to each installation's settings on GitHub (`manageUrl`), where admins add or remove repositories. Projects pick from `GET /v1/repo-connections?selectable=true`.

## Testing

| Suite                                                  | Proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/git-connections/git-connections.test.ts` | End to end against a fake GitHub and the real database: install on two repositories and only those are selectable; a repository removed on GitHub is disabled when the webhook arrives; the installer is verified and their token revoked; typed-in installation IDs, other browsers, reused states and installations of another workspace are refused with cause and fix; suspend, unsuspend, uninstall; bad signatures; RBAC; and no GitHub token anywhere in the database. |
| `apps/api/src/auth/github-app.test.ts`                 | Config defaults and GitHub Enterprise URLs, refusing plain-http hosts and odd slugs, and webhook signature checks.                                                                                                                                                                                                                                                                                                                                                            |
| `packages/git-client/src/github.test.ts`               | Against a fake GitHub API: RS256 app JWTs from a PKCS#1 key, installation details, suspension and uninstall, paging through repositories, a new installation token for every listing, and readable errors that never contain a token.                                                                                                                                                                                                                                         |
| `apps/worker/src/git-installations/syncer.test.ts`     | With the real database: adding, renaming, disabling and re-enabling repositories on the same rows, missing permissions, uninstall and suspension, retrying only temporary problems, and a webhook during a sync never being undone.                                                                                                                                                                                                                                           |

Run them with `pnpm --filter @sfdh/api test`, `pnpm --filter @sfdh/git-client test` and `pnpm --filter @sfdh/worker test`.

### From the New project wizard

The [New project wizard](/modules/projects#connecting-an-org-or-installing-the-app-from-the-wizard) starts the installation with its draft's ID (`projectDraftId`) instead of `returnTo`. The callback then returns to the wizard, and the draft waits for the installation's repositories; once the sync has listed them, the only one is selected. A failed installation is saved on the draft, so the wizard shows the cause and fix even if the user comes back later.

## Limitations and next steps

- **GitLab and Bitbucket** come after the MVP, behind the same `GitProvider` interface in `packages/git-client`.
- **Disconnecting from the app** comes with connection health. Today an installation is removed by uninstalling the app on GitHub.
- **Reading code** (release manifests from a Git diff, the last deployed commit for drift) comes with drift detection, using the same per-job installation tokens.
- **Webhooks need a public URL.** Locally, use a tunnel or **Sync**.
- **The private key** is an environment variable. In AWS it's injected from Secrets Manager; rotating it means generating a new key on GitHub, updating the secret and restarting the worker, then deleting the old key.
