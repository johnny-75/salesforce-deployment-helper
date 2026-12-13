# Web app API contract (assumed)

## Sprint 1: documented endpoints

Pulled from `johnny-75/salesforce-deployment-helper` main at `bab130177e1320e6889b68cc8788406e454dd398`. Original API documentation and tickets are in `docs/sprint-1/`. API paths below have the `/api` prefix added by the web client; all requests include session cookies. The API remains responsible for permissions, SSO restrictions, expiry, one-time use, session revocation and audit events.

- `GET /api/v1/me`: `{ user, tenant: { id, name, slug }, permissions: string[], recoveryCodesRemaining: number }` (0–10; 0 for SSO-only users).
- `GET /api/v1/users`: `{ users: User[] }`. User fields consumed: `id`, `email`, nullable `name`, `role`, `status`, `hasPassword`, `mfaEnabled`.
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
