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

## Sprint 2: connections and projects (SFDH-202, 203, 204)

Source: `docs/sprint-2/` (copied from `apps/docs/pages` at repository main `6bb1a95`). Schemas: `src/lib/connections-api.ts`, `src/lib/projects-api.ts`.

| Call                                                | Used by                                                  | Notes                                                                                                                        |
| --------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/org-connections`                       | Salesforce orgs, wizard, project edit                    | Re-read every 2 s while an org is `checking` or a requested check has not changed `lastCheckedAt` (60 s at most).            |
| `POST /api/v1/org-connections/oauth/start`          | Salesforce orgs (`returnTo`), wizard (`projectDraftId`)  | Body `{ orgType, myDomain?, returnTo? \| projectDraftId? }`. The page then navigates to `authorizeUrl`; it never fetches it. |
| `POST /api/v1/org-connections/{id}/check`           | Salesforce orgs                                          | `connections.manage`.                                                                                                        |
| `GET /api/v1/git-installations`                     | Repositories                                             | Re-read while a requested sync has not changed `lastSyncedAt`.                                                               |
| `GET /api/v1/repo-connections[?selectable=true]`    | Repositories (all), wizard and project edit (selectable) | Projects pick only from `selectable=true`.                                                                                   |
| `POST /api/v1/git-installations/github/start`       | Repositories, wizard                                     | Body `{ returnTo }` or `{ projectDraftId }`; navigate to `installUrl`.                                                       |
| `POST /api/v1/git-installations/{id}/sync`          | Repositories                                             | `connections.manage`.                                                                                                        |
| `GET /api/v1/projects`, `GET /api/v1/projects/{id}` | Projects, project page                                   | Everyone signed in; read-only without `projects.manage`.                                                                     |
| `PATCH /api/v1/projects/{id}`                       | Project page → Edit settings                             | Only the settings that changed are sent.                                                                                     |
| `POST/GET /api/v1/project-drafts`                   | New project, Projects → Unfinished                       | The draft is started when the name is saved (`POST {}` then `PATCH { name, step }`).                                         |
| `GET/PATCH/DELETE /api/v1/project-drafts/{id}`      | `/projects/new/{id}`                                     | Every choice is saved as it is made; re-read every 2 s while `awaitingInstallation.synced` is false.                         |
| `POST /api/v1/project-drafts/{id}/finish`           | Wizard, last step                                        | Settings are saved first; on refusal the draft is re-read to list every problem.                                             |

Pages the API redirects back to, with `orgConnectionId`, `gitInstallationId`, `updated=github` or `error`+`cause`+`fix` in the address: `/settings/orgs`, `/settings/repositories`, `/projects/new/{draftId}`.
