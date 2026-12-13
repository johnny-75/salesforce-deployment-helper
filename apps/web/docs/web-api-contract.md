# Web app API contract (assumed)

## Sprint 1: documented endpoints

Pulled from `johnny-75/salesforce-deployment-helper` main at `bab130177e1320e6889b68cc8788406e454dd398`. Original API documentation and tickets are in `docs/sprint-1/`. API paths below have the `/api` prefix added by the web client; all requests include session cookies. The API remains responsible for permissions, SSO restrictions, expiry, one-time use, session revocation and audit events.

- `GET /api/v1/me`: `{ user, tenant: { id, name, slug }, permissions: string[], recoveryCodesRemaining: number }` (0–10; 0 for SSO-only users).
- `GET /api/v1/users`: `{ users: User[] }`. User fields consumed: `id`, `email`, nullable `name`, `role`, `status`, `hasPassword`, `mfaEnabled`, nullable `invitedAt`, `inviteExpiresAt`, `lastLoginAt`, and `createdAt`.
- `POST /api/v1/users/{id}/password-reset`, no body: `{ user, resetUrl, expiresAt, mfaRequired }`. Only `users.manage` can issue links; only active users. Links last 1 hour and are shown once. SSO enforcement can refuse issuance; display the API cause and fix.
- `POST /api/v1/users/{id}/deactivate` and `POST /api/v1/users/{id}/reactivate`, no body: the updated `User` (`status` becomes `disabled` / `active`). `DELETE /api/v1/users/{id}/invitation`, no body: `204`, only for `invited` users; drop them from the list. Only `users.manage`. `409` refusals (last active admin, deactivating yourself, wrong status) carry a cause and fix to display.
- `POST /api/v1/auth/password-reset/check`, `{ token }`: `{ email, workspace: { name, slug }, mfaRequired, recoveryCodesAvailable, expiresAt }`.
- `POST /api/v1/auth/password-reset/complete`, `{ token, password, code? , recoveryCode? }`: `{ status: "password_changed", email, workspace }`. Password is 12–1024 characters; MFA requires either a six-digit code or a recovery code, never both. Does not sign the user in.

- `POST /api/v1/auth/login`, `{ email, password, workspace? }`: `{ status: "mfa_setup_required", otpauthUrl, secret }` or `{ status: "mfa_required" }`. `409` asks for the workspace slug.
- `POST /api/v1/auth/mfa/verify`, `{ code }` or `{ recoveryCode }` (exactly one): `{ status: "signed_in", recoveryCodes?: string[10], recoveryCodesRemaining?: number }`. `recoveryCodes` only when the code confirmed MFA setup; `recoveryCodesRemaining` only after a recovery-code sign-in.
- `POST /api/v1/auth/mfa/recovery-codes`, `{ password, code }` (authenticator code only): `201 { recoveryCodes: string[10] }`; every earlier code stops working.

Pages for SFDH-107: `/login` (email and password, then the code step with "Use a recovery code"; first sign-in shows the QR code and then the 10 codes once, with copy, download and an "I've saved these codes" checkbox; a recovery-code sign-in shows how many are left and warns at 3 or fewer) and `/security` (codes left from `GET /api/v1/me`, and "Generate new codes"). Recovery codes are kept only in page state.

- `POST /api/v1/auth/sso/discover`, `{ email }`: `{ sso, enforced, startUrl: string | null }`. The browser navigates (full page) to `startUrl`, with `returnTo` added.
- `POST /api/v1/auth/invitations/accept`, `{ token, name?, password? }`: the same answer as login (continue at the code step), or `{ status: "accepted", workspace, ssoStartUrl }` when no password was sent; the browser then navigates to `ssoStartUrl`. Password is 12–1024 characters, name 1–200.
- `POST /api/v1/auth/logout`, no body: `204`.
- Every error body is `{ error: { code, cause, fix } }`. `401` with `code: "unauthenticated"` on any request opens `/login` with the cause, the fix and `returnTo`; `401` with `code: "mfa_required"` opens `/login` at the code step.

Pages for SFDH-104: `/login` (email, then SSO and/or password as `sso/discover` says; `?error&cause&fix` from a failed SSO sign-in are shown; `?email&workspace` prefill the form; `?returnTo` is a plain path inside the app) and `/invite/{token}`. Every other page except `/reset-password/{token}` needs a session: the app asks `GET /api/v1/me` first and shows the page only when it answers. An unreachable API is not treated as signed out.

The public page is `/reset-password/{token}`. Invalid, expired, used or replaced links and cancelled attempts render the API's cause and next step. Tokens are sent in POST bodies, never API query strings, and reset data is not cached or stored.

## SFDH-111: user management and single sign-on

Current references: `docs/sprint-1/users.md` and `docs/sprint-1/sso-connections.md`, copied from repository main. All mutation responses are validated in `src/lib/users-api.ts` or `src/lib/sso-api.ts`; PATCH and DELETE use the shared browser-only API client. The API authorizes every operation. The UI shows management controls only for `users.manage` from `/api/v1/me`.

- `POST /api/v1/users/invitations`, `{ email, role }`: `201 { user, inviteUrl, expiresAt, email: "queued" | "not_queued" }`. Reinviting the same invited email replaces the old link. Show link only in page memory with copy and dismissal; queued email is not a promise of delivery, and `not_queued` requires manual sharing.
- `PATCH /api/v1/users/{id}`, `{ role }`: updated User. Last-admin refusals display cause and fix at the row.
- `POST /api/v1/users/{id}/sign-out`, no body: `{ revokedSessions }`. Requires confirmation.
- `POST /api/v1/users/{id}/mfa/reset`, no body: updated User. Confirmation explains all sessions end, authenticator and recovery codes stop working, and new setup is required.
- `GET /api/v1/sso-connections`: `{ connections: Connection[] }`. Each connection has `id`, `name`, `protocol`, `enabled`, `enforced`, `domains`, nullable `oidc` and `saml`. Domains include `domain`, `status`, `txtRecord: { name, value }`, nullable `lastCheckedAt`, and nullable `warning: { code, cause, fix }`.
- `POST /api/v1/sso-connections`: `{ protocol, name, domains, enabled, enforced, ...providerFields }` returns Connection. OIDC requires HTTPS `issuer`, `clientId`, `clientSecret`; SAML requires HTTPS `entryPoint`, PEM `idpCert`, optional `idpIssuer`.
- `PATCH /api/v1/sso-connections/{id}`: editable fields without `protocol`, returns Connection. Domains replace the full list. Blank secret/certificate fields are omitted so stored credentials are kept; credentials remain only in form memory and are never cached or returned by the API.
- `DELETE /api/v1/sso-connections/{id}`, no body: `204`. Requires typing the exact name and warns of losing sign-in access.
- `POST /api/v1/sso-connections/{id}/domains/{domain}/verify`, no body: `202 { domain, check: "queued" }`. Re-read the list every two seconds for up to one minute until `lastCheckedAt` changes; render the worker's domain warning cause and fix.
- SSO by workspace: full-page navigation to `/api/v1/auth/sso/start?workspace=<slug>&returnTo=<safe-in-app-path>`; never fetch. Available from `/login` without a verified email domain and as a new-tab Test sign-in action on connections.

Pages: `/users` (read-only without `users.manage`) and `/settings/sso` (admins only).

## SFDH-112: user lifecycle

Reference: `docs/sprint-1/users.md`. All three operations require `users.manage`, have no body, and use validated responses in `src/lib/users-api.ts`.

- `POST /api/v1/users/{id}/deactivate`: 200 updated User with `status: "disabled"`. Ends sessions, blocks password/SSO/reset access and permanently cancels open reset links. Credentials, role and historical references are preserved. The API refuses self-deactivation and last-active-admin deactivation with a cause and fix.
- `POST /api/v1/users/{id}/reactivate`: 200 updated User with `status: "active"`. Preserves credentials and role; does not restore sessions or cancelled reset links.
- `DELETE /api/v1/users/{id}/invitation`: 204, validated with `z.void()`. Invited users only; removes the pending user, invalidates the link and permits a fresh invitation for the same email. Accepted users are never deleted.

The Users page offers Deactivate for active users, Reactivate for disabled users, and Cancel invitation for invited users, each with confirmation. Disabled users have no reset/sign-out/MFA actions until reactivated. API refusals (including concurrent changes, self/last-admin safeguards and reinviting disabled users) retain the API's cause and next step. Successful changes refresh Users, session information and audit events; cancelled/deactivated links are cleared from page memory. The API owns authorization, status transitions, session revocation and audit before/after records.

## SFDH-110: operator console

Current references: `docs/sprint-1/operator.md` (endpoints) and `docs/sprint-1/operator-console.md` (module), copied from repository main at `bfd6adaff0a5e9a4b8093935a3d21fc4b2fe529e`. All calls and schemas are in `src/lib/operator-api.ts`. The console uses the `sfdh_operator_session` cookie only; the API refuses customer sessions, enforces MFA on every sign-in, the 1-hour idle and 12-hour limits, lockouts, emails and both audit logs.

- `POST /api/v1/operator/auth/setup/check`, `{ token }`: `{ email, name | null, expiresAt }`; `404 setup_link_invalid` ends the page with the API's cause and fix.
- `POST /api/v1/operator/auth/setup`, `{ token, password }` (16–1024 characters): `{ status: "mfa_setup_required", otpauthUrl, secret }`.
- `POST /api/v1/operator/auth/login`, `{ email, password }`: `{ status: "mfa_required" }` or `mfa_setup_required` as above.
- `POST /api/v1/operator/auth/mfa/verify`, `{ code }` (authenticator code only; operators have no recovery codes): `{ status: "signed_in" }`.
- `POST /api/v1/operator/auth/logout`, no body: `204`.
- `GET /api/v1/operator/me`: `{ operator: { id, email, name | null }, sessionExpiresAt, idleTimeoutMinutes }`.
- `GET /api/v1/operator/workspaces`: `{ workspaces: Workspace[] }`; Workspace is `{ id, name, slug, createdAt, userCount, firstAdmin: { email, status, accepted, inviteExpiresAt | null } | null }`.
- `POST /api/v1/operator/workspaces`, `{ name, slug, adminEmail }`: `201 { workspace, invitation: { email, inviteUrl, expiresAt, emailDelivery: "queued" | "not_queued" } }`. The UI checks the slug format (3–40 lowercase letters, digits, dashes); reserved and taken slugs are the API's refusals.
- `POST /api/v1/operator/workspaces/{id}/invitation`, no body: `201` invitation as above. Offered only while `firstAdmin.accepted` is false.
- `GET /api/v1/operator/workspaces/{id}/recovery/admins`: `{ admins: [{ id, email, name | null, status, mfaEnabled, lastLoginAt | null }] }`; never cached.
- `POST /api/v1/operator/workspaces/{id}/recovery/password-reset`, `{ userId, confirmation }` (10–1000 characters): `201 { admin: { id, email }, resetUrl, expiresAt, adminsNotified, noticeDelivery }`.
- `POST /api/v1/operator/workspaces/{id}/recovery/admin-invitation`, `{ email, confirmation }`: `201 { invitation, adminsNotified, noticeDelivery }`.
- `GET /api/v1/operator/audit-events?limit=50&cursor=`: `{ events, nextCursor | null }`.
- `401 operator_unauthenticated` on any console request opens `/operator/login` with the cause and fix; `401 mfa_required` opens it at the code step.

Pages: `/operator/setup/{token}`, `/operator/login`, `/operator` (workspace list, Create workspace, Send again, Emergency admin recovery with the required "How did you confirm this request?" note and exactly two actions) and `/operator/audit`. Invitation and reset links are kept in page state and shown once with a copy button. The customer audit log's actor type gains `operator`.

## SFDH-202: Salesforce org connections

References: `docs/sprint-1/org-connections.md` (endpoints) and `docs/sprint-1/salesforce-orgs.md` (module). Put the calls and zod schemas in `src/lib/orgs-api.ts`. The API owns permissions, the OAuth state, PKCE, token storage and audit events; the browser never sees a Salesforce token.

- `GET /api/v1/org-connections`: `{ connections: OrgConnection[] }`. OrgConnection: `id`, `orgId`, `orgType` (`production` | `sandbox`), nullable `orgName`, `instanceUrl`, `loginUrl`, nullable `username`, `salesforceUserId`, `status` (`checking` | `connected` | `error`), `missingPermissions: [{ permission, label }]`, nullable `warning: { code, cause, fix }`, nullable `lastError: { code, cause, fix }`, nullable `lastCheckedAt`, nullable `connectedById`, `connectedAt`, `createdAt`, `updatedAt`. Any signed-in user.
- `GET /api/v1/org-connections/{id}`: one OrgConnection.
- `POST /api/v1/org-connections/oauth/start`, `{ orgType, myDomain?, returnTo? }`: `200 { authorizeUrl, expiresAt }`. Then **navigate the whole page** to `authorizeUrl` (`window.location.assign`), never fetch it. `returnTo` is a plain in-app path (default `/settings/orgs`; the project wizard passes its own step). `400 my_domain_invalid | my_domain_type_mismatch`, `403 forbidden`, `503 salesforce_not_configured`: show cause and fix.
- Salesforce returns the browser to the API, which redirects to `returnTo` with either `?orgConnectionId=<id>` (success) or `?error=<code>&cause=<text>&fix=<text>` (show both; codes in `org-connections.md` → Callback errors). Remove these parameters from the URL once read.
- `POST /api/v1/org-connections/{id}/check`, no body: `202 { connection, check: "queued" }`. `503 org_check_unavailable` keeps cause and fix.
- After a connect (`orgConnectionId` in the URL) or a check, re-read `GET /api/v1/org-connections/{id}` every 2 seconds for up to one minute, until `status` is not `checking` (connect) or `lastCheckedAt` changes (check).

Page: `/settings/orgs` (**Settings → Salesforce orgs**), visible to everyone; **Connect org** and **Check again** only with `connections.manage` from `/api/v1/me`. Connect org opens a small form: org type (Production / Sandbox, required), an optional "My Domain (only if your org blocks login.salesforce.com)" field, and the copy "We recommend connecting as a dedicated integration user with API Enabled, Modify Metadata Through Metadata API Functions and View Setup and Configuration, so the connection doesn't depend on one person's account." Each org shows name (or org ID while checking), a Production/Sandbox badge, org ID, username, status (`checking` spinner, `connected`, `error`), `warning` (amber, with the missing permission labels) and `lastError` (red), each with cause and fix, and "Last checked" time. No disconnect yet (it comes with connection health).

## SFDH-203: GitHub repository connections

References: `docs/sprint-1/git-connections.md` (endpoints) and `docs/sprint-1/github-repositories.md` (module). Put the calls and zod schemas in `src/lib/repos-api.ts`. The API owns permissions, the install state, verifying the installer with GitHub, webhooks and audit events; the browser never sees a GitHub token.

- `GET /api/v1/git-installations`: `{ installations: GitInstallation[] }`. GitInstallation: `id`, `provider` (`github`), `installationId`, `accountLogin`, `accountType` (`Organization` | `User`), `repositorySelection` (`selected` | `all`), `status` (`active` | `suspended` | `removed`), `missingPermissions: string[]`, nullable `warning: { code, cause, fix }`, nullable `lastError: { code, cause, fix }`, nullable `lastSyncedAt`, `activeRepositoryCount`, `manageUrl`, nullable `installedById`, `installedAt`, `createdAt`, `updatedAt`. Any signed-in user.
- `GET /api/v1/git-installations/{id}`: one GitInstallation.
- `GET /api/v1/repo-connections?selectable=true|false&status=active|disabled&gitInstallationId=<id>` (all optional): `{ repositories: Repo[] }`, sorted by `fullName`. Repo: `id`, `gitInstallationId`, `provider`, `repositoryId`, `fullName`, nullable `defaultBranch`, `private`, `status` (`active` | `disabled`), `selectable`, nullable `disabledReason` (`removed_from_installation` | `installation_removed`), nullable `disabledReasonText`, nullable `disabledAt`, `url`, `createdAt`, `updatedAt`. Project pickers use `?selectable=true` only.
- `POST /api/v1/git-installations/github/start`, `{ returnTo? }`: `200 { installUrl, expiresAt }`. Then **navigate the whole page** to `installUrl` (`window.location.assign`), never fetch it. `returnTo` is a plain in-app path (default `/settings/repositories`; the project wizard passes its own step). `403 forbidden`, `503 github_not_configured`: show cause and fix.
- GitHub returns the browser to the API, which redirects to `returnTo` with `?gitInstallationId=<id>` (success), `?updated=github` (repositories changed on GitHub's own page; just refresh the list) or `?error=<code>&cause=<text>&fix=<text>` (show both; codes in `git-connections.md` → Callback errors). Remove these parameters from the URL once read.
- `POST /api/v1/git-installations/{id}/sync`, no body: `202 { installation, sync: "queued" }`. `409 conflict` when `status` is `removed`; `503 git_sync_unavailable` keeps cause and fix.
- After an install (`gitInstallationId` in the URL) or a sync, re-read `GET /api/v1/git-installations/{id}` every 2 seconds for up to one minute, until `lastSyncedAt` changes, then reload the repositories.

Page: `/settings/repositories` (**Settings → Repositories**), visible to everyone; **Install GitHub App** and **Sync** only with `connections.manage` from `/api/v1/me`. Copy next to Install: "Choose **Only select repositories** on GitHub, so the app can read just the repositories your Salesforce projects live in." Each installation shows `accountLogin` with an Organization/User badge, status (`active`, `suspended` amber, `removed` grey), `warning` (amber) and `lastError` (red) with cause and fix, "Last synced" time, a **Manage on GitHub** link to `manageUrl` (opens in a new tab; that's where repositories are added or removed), and its repositories: `fullName` linking to `url`, a Private badge, `defaultBranch`, and for disabled ones a muted row with `disabledReasonText`. A removed installation shows "Uninstalled on GitHub" and no Sync button. No disconnect yet (it comes with connection health).

## SFDH-204: projects and the New project wizard

References: `docs/sprint-1/projects.md` (endpoints) and `docs/sprint-1/projects-module.md` (module). Put the calls and zod schemas in `src/lib/projects-api.ts`. The API owns permissions, validation, the wizard's server-side draft and audit events; the browser keeps no wizard data of its own beyond the draft ID in the URL.

- `GET /api/v1/projects`: `{ projects: Project[] }`, sorted by name. Project: `id`, `name`, `repository: { id, fullName, defaultBranch | null, status, selectable }`, `releaseBranchPattern`, `prodOrg: OrgRef`, `validationOrgs: OrgRef[]`, nullable `apiVersion`, nullable `effectiveApiVersion`, `mode` (`self_deploy` | `ci_gate` | `both`), `policy: { version, defaultTestLevel: "RunLocalTests" | "RunSpecifiedTests", overrideRoles: ("admin" | "release_manager")[] }`, `sharedOrgs: SharedOrg[]`, nullable `createdById`, `createdAt`, `updatedAt`. OrgRef: `id`, `orgId`, nullable `orgName`, `orgType`, `status`, nullable `maxApiVersion`. SharedOrg: `orgConnectionId`, `orgName`, `projects: [{ id, name }]`, `message` (show as is). Any signed-in user.
- `GET /api/v1/projects/{id}`: one Project.
- `PATCH /api/v1/projects/{id}`, any of `{ name, repoConnectionId, releaseBranchPattern, prodOrgConnectionId, validationOrgConnectionIds, apiVersion (string | null), mode, policy: { defaultTestLevel, overrideRoles } }`: the updated Project. Only with `projects.manage`. Refusals are `{ error: { code, cause, fix } }` (400 problem codes, 409 `name_taken`); show them at the field.
- `POST /api/v1/project-drafts`, `{ name? }`: `201` Draft. `GET /api/v1/project-drafts`: `{ drafts: Draft[] }` (the user's unfinished wizards, last changed first). `GET /api/v1/project-drafts/{id}`: Draft. `PATCH /api/v1/project-drafts/{id}`, `{ step?, ...any project field }`: Draft. `DELETE /api/v1/project-drafts/{id}`: `204`. `POST /api/v1/project-drafts/{id}/finish`, no body: `201` Project. All need `projects.manage`; `404 project_draft_not_found` (expired, finished, someone else's) shows the cause and fix with a "Start a new project" button.
- Draft: `id`, `step` (`name` | `repository` | `production_org` | `validation_orgs` | `settings`), `values: { name | null, repoConnectionId | null, releaseBranchPattern, prodOrgConnectionId | null, validationOrgConnectionIds: string[], apiVersion | null, mode, policy: { defaultTestLevel, overrideRoles } }`, `problems: [{ field, code, cause, fix }]`, `sharedOrgs: SharedOrg[]`, nullable `lastError: { code, cause, fix }`, nullable `awaitingInstallation: { id, accountLogin, synced }`, nullable `defaultApiVersion`, `connections: { canManage, admins: [{ id, name | null, email }] }`, `createdAt`, `updatedAt`, `expiresAt`.
- `GET /api/v1/org-connections` gains nullable `maxApiVersion` on each OrgConnection.
- Connecting from the wizard: `POST /api/v1/org-connections/oauth/start` with `{ orgType, projectDraftId }` (no `returnTo`), or `POST /api/v1/git-installations/github/start` with `{ projectDraftId }`; then `window.location.assign` the returned URL. The browser comes back to `/projects/new/{draftId}` with `?orgConnectionId=`, `?gitInstallationId=` or `?error&cause&fix`; remove these parameters once read and re-read the draft. A production org is already the production org, a sandbox is already added to the validation sandboxes. While `awaitingInstallation.synced` is false, re-read the draft every 2 seconds for up to one minute; then the only repository is selected, or with several the picker lists that installation's repositories first.

Pages:

- `/projects` (**Projects**): the list, visible to everyone; **New project** only with `projects.manage` from `/api/v1/me`. An **Unfinished** section lists `GET /api/v1/project-drafts` (name or "Untitled", step, "expires in …") with Continue and Cancel.
- `/projects/new`: creates a draft (`POST /api/v1/project-drafts`) and replaces the URL with `/projects/new/{id}`. `/projects/new/{id}`: the wizard, opened at `draft.step`. Steps: **Name**; **Repository** (radio list from `GET /api/v1/repo-connections?selectable=true`, `fullName`, Private badge, `defaultBranch`); **Production org** (production orgs from `GET /api/v1/org-connections`, with name, org ID, status; orgs still `checking` show a spinner); **Validation sandboxes** (checkboxes over sandboxes, order kept as picked, at least one); **Settings** (release branch pattern, default `release/*`, help "`*` matches any characters except `/`"; API version select from `defaultApiVersion` down to 50.0 plus "Latest the org supports (`defaultApiVersion`)" as the empty default; Mode: Self-deploy (Mode A) / CI gate (Mode B) / Both; Default test level; Who may override: Admins, Release managers, at least one). Next saves with `PATCH` including the next `step`; Back saves the previous `step`. Finish calls `/finish` and opens `/projects/{id}`.
- On the repository and org steps: when `connections.canManage` is true, **Install GitHub App** / **Connect org** (with the same org type and My Domain form as Settings → Salesforce orgs; on the production org step the type is Production, on the sandbox step Sandbox). When false, and nothing suitable is listed, show "Ask an admin to connect an org" (or "…to install the GitHub App on your repository") with `connections.admins` names and emails, and no connect buttons.
- Show `lastError` (red, cause and fix) at the top of the current step; `problems` for the step's fields inline; `sharedOrgs` as an amber note under the chosen org ("… queue behind each other"); a refused `PATCH` or `/finish` keeps the user on the step with the error's cause and fix.
- `/projects/{id}`: the settings. Everyone sees them; with `projects.manage` they are an editable form saved with `PATCH`, otherwise read-only text. Show `sharedOrgs`, a warning when `repository.selectable` is false, and "API version: Latest (`effectiveApiVersion`)" when `apiVersion` is null.

The PRD and architecture define the Mode B endpoints (`/v1/...`) but not the endpoints the web app reads. The web app currently expects the endpoints below. They are an assumption made while building the UI: change this file and `src/lib/releases-api.ts` together when the real API differs.

All fields are camelCase JSON. Fields marked optional may be missing or `null`.

## `GET /api/health`

Returns `{ "status": string }`. Served by the team's API, not by the web app; the home page shows the value or "unreachable".

## `GET /api/releases`

Returns an array of releases, newest first.

| Field         | Type                                                                        | Notes                     |
| ------------- | --------------------------------------------------------------------------- | ------------------------- |
| id            | string                                                                      |                           |
| projectName   | string, optional                                                            |                           |
| branch        | string                                                                      |                           |
| commitSha     | string                                                                      |                           |
| state         | `draft, checking, ready, approved, backing_up, deploying, deployed, failed` |                           |
| createdBy     | string                                                                      | Display name or email     |
| approvedBy    | string, optional                                                            |                           |
| updatedAt     | ISO 8601 string, optional                                                   |                           |
| findingCounts | `{ pass, warning, blocker }` numbers, optional                              | From the latest check run |

## `GET /api/releases/{id}`

Everything above, plus:

| Field                                 | Type                       | Notes                                             |
| ------------------------------------- | -------------------------- | ------------------------------------------------- |
| baseSha                               | string, optional           | Last deployed commit the release is compared with |
| latestCheckRun                        | object, optional           | Absent until checks have run                      |
| latestCheckRun.id                     | string                     |                                                   |
| latestCheckRun.trigger                | `ui` or `api`, optional    |                                                   |
| latestCheckRun.status                 | string                     | Shown as is                                       |
| latestCheckRun.result                 | `pass` or `fail`, optional | Absent while running                              |
| latestCheckRun.startedAt / finishedAt | ISO 8601 string, optional  |                                                   |
| latestCheckRun.findings               | array                      | See below                                         |

Finding: `{ id, check: drift|validation|preflight|backup, severity: pass|warning|blocker, component?, cause, fix, overrideReason? }`.

While a release is `checking`, `backing_up` or `deploying`, the page re-reads this endpoint every 5 seconds. Server-sent events can replace that later.
