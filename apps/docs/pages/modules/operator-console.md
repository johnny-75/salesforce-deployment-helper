# Operator console

Customers can't sign themselves up. The operator console is where our own staff (platform operators) create a workspace for a new customer and invite its first admin. That admin then invites the rest of their company from the Users page. Operators see a workspace's details only (name, slug, user count, first admin), never its releases, findings, connections or audit log. They can't manage a workspace's users, with one exception: **emergency admin recovery**, when no admin of a workspace can sign in.

**Feature area:** Tenancy and access · **Code:** `apps/api/src/operator`, `packages/db/src/operator-cli.ts`, migration `20261213170000_operator_console`

## Prerequisites

- [Database and tenancy](/modules/database): tenants, users and row-level security.
- [Sign-in, MFA and SSO](/modules/sign-in): operators use the same password hashing and authenticator codes.
- [Email](/modules/email): invitations and the recovery notice are sent by the worker.
- [Audit log](/modules/audit-log): every operator action is written to the workspace's log too.

## How it works

### Operators are not workspace users

Operators live in their own `operators` table, which has no `tenant_id`. They aren't a fifth role, so no workspace admin can ever become one, and an operator is never a member of any workspace.

- **No signup.** The app's database role can read `operators` but can't insert into it. Operators are created only by `sfdh-db create-operator`, which runs as the schema owner and prints a one-time setup link (24 hours).
- **Separate sign-in.** The console lives at `/operator` in the web app. It calls `/v1/operator/...` with its own cookie, `sfdh_operator_session` (HttpOnly, Secure, `SameSite=Strict`). The customer `sfdh_session` cookie and the development `x-sfdh-user-id` header are never accepted on operator routes, and the operator cookie is never accepted on customer routes. Any customer, admins included, gets `401` from every operator endpoint.
- **Always MFA.** A password (at least 16 characters) is followed by a code from an authenticator app on every sign-in. A password alone never opens a session. There are no recovery codes and no SSO: an operator who loses their phone gets a new setup link from another operator (`create-operator --reset`).
- **Short sessions.** A session ends after **1 hour without activity**, and 12 hours after sign-in however active. Ten wrong passwords or codes in a row lock the operator out for 15 minutes.
- **Disabling.** `sfdh-db disable-operator <email>` ends every session at the next request and blocks sign-in. Running `create-operator --reset` for the same email re-enables them.

### Creating a workspace

`POST /v1/operator/workspaces` takes a name, a slug and the first admin's email.

1. The slug is checked: 3–40 lowercase letters, digits and dashes, starting and ending with a letter or digit (`slug_invalid`); not a reserved word such as `admin`, `api`, `operator`, `www` or `support` (`slug_reserved`, list in `packages/db/src/operators.ts`); not used by another workspace (`slug_taken`). Each refusal has its own cause and fix.
2. One transaction, scoped to the new tenant's ID, creates the tenant, the first admin (`role: admin`, `status: invited`, 7-day link) and the audit events. The app role has no `INSERT` on `tenants`. The only way in is `operator_create_tenant(id, name, slug)`, a `SECURITY DEFINER` function owned by the migration role. It only creates the tenant the transaction is already scoped to (`app.tenant_id`), and it checks the slug again. Everything else in the transaction runs under row-level security as usual.
3. After the commit, the invitation email is queued for the worker. The response shows the invitation link **once**, as a fallback if the email doesn't arrive (`emailDelivery: not_queued` means the queue was down).

Once org connections ship (token vault), creating a workspace will also create its KMS key.

### Sending the invitation again

Until the first admin accepts, `POST /v1/operator/workspaces/{id}/invitation` issues a new link and emails it. The old link stops working at once: only the newest link's hash is stored. If an email for the old link is still queued, the worker skips it. Once the admin has accepted, this is refused; from then on the workspace's admins invite everyone themselves.

The "first admin" is the workspace's earliest admin user, which is the one the console invited.

### Workspace list

`GET /v1/operator/workspaces` returns each workspace's name, slug, created date, user count and first admin (email, status, whether they've accepted, when their link expires). It reads through `operator_list_tenants()`, a `SECURITY DEFINER` function that returns only those columns, so the console can't read anything else from inside a workspace.

### Emergency admin recovery

For when every admin of a workspace is locked out (forgotten password, lost phone, the only admin left the company). It replaces the runbook command `sfdh-db reset-password … --reset-mfa` with the same rules; the command stays for when the console itself is unavailable.

The operator must enter **how they confirmed the request** (`confirmation`, at least 10 characters), for example a ticket number from the company's known contact. They can then do exactly one of two things:

| Action                                                                               | What happens                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Reset an admin's password and MFA](/api/operator#reset-an-admin-s-password-and-mfa) | For an existing **active admin** only. Their authenticator app and recovery codes are cleared, and a 1-hour password reset link is shown once. The operator passes it on over the confirmed channel. Completing the reset clears any lockout and ends the admin's sessions, as an admin-issued reset does. |
| [Invite a replacement admin](/api/operator#invite-a-replacement-admin)               | Invites a new email as `admin`, or sends a new link to someone already invited as admin. The email is sent and the link shown once. An existing member is refused, so a developer can't be promoted this way and a deactivated admin can't be reactivated.                                                 |

Nothing else about a workspace's users can be changed: no other invites, role changes, sign-outs or MFA resets. Those endpoints don't exist under `/v1/operator`, and the customer endpoints never accept an operator session.

Each recovery:

- writes `workspace.admin_recovery` to the **workspace's audit log**, with actor type `operator`, the operator's email, the admin concerned and the confirmation note. The underlying events (`user.mfa.reset`, `user.password_reset.requested` or `user.invited`) carry `via: operator_console` and the note too;
- writes `workspace.admin_recovery.password_reset` or `workspace.admin_recovery.admin_invited` to the **operator audit log**;
- **emails every active admin** of the workspace (including the one being recovered) what was done, by which operator, and the confirmation note, with a link to the Users page and what to do if nobody asked for it. Each delivery is audited (`workspace.admin_recovery.notice_sent`). A retry after a partial failure skips the admins who already got it.

### Operator audit log

`operator_audit_events` records what operators do across all workspaces: sign-ins (successful and failed, including unknown emails), lockouts, sign-outs, setup, MFA enrolment, workspace creation, resent invitations, recoveries, and the `create-operator` / `disable-operator` commands. Like the workspace audit log, it is append-only: the app role has `SELECT` and `INSERT` only, and triggers refuse `UPDATE`, `DELETE` and `TRUNCATE` for every role, and set the time from the database clock. Actions on a workspace are written to both logs in the same transaction as the change.

| Action                                    | When                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `operator.created`                        | `sfdh-db create-operator` made an operator, or a new setup link before first use                                               |
| `operator.setup_reset`                    | `create-operator --reset`: password and authenticator cleared, sessions ended                                                  |
| `operator.disabled`                       | `sfdh-db disable-operator`                                                                                                     |
| `operator.setup_completed`                | The operator chose a password from their setup link                                                                            |
| `operator.mfa.enrolled`                   | The first accepted authenticator code                                                                                          |
| `operator.login.succeeded`                | Password and code accepted                                                                                                     |
| `operator.login.failed`                   | `metadata.reason`: `invalid_password`, `invalid_mfa_code`, `account_locked`, `unknown_email`, `account_disabled_or_not_set_up` |
| `operator.account.locked`                 | The 10th failed attempt in a row                                                                                               |
| `operator.logout`                         | The operator signed out                                                                                                        |
| `workspace.created`                       | A workspace was created                                                                                                        |
| `workspace.invitation.resent`             | The first admin's invitation was sent again                                                                                    |
| `workspace.admin_recovery.password_reset` | Emergency recovery: an admin's password and MFA were reset                                                                     |
| `workspace.admin_recovery.admin_invited`  | Emergency recovery: a replacement admin was invited                                                                            |

### Data

| Table                   | What it holds                                                                                                                               | App role rights                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `operators`             | Email (unique, lower-case), name, scrypt password hash, encrypted TOTP secret, lockout counters, setup token hash and expiry, `disabled_at` | `SELECT`; `UPDATE` of credential, MFA, lockout, setup and `last_login_at` columns. No `INSERT`.     |
| `operator_sessions`     | One row per signed-in operator browser: token hash, `mfa_pending`, IP, user agent, `last_seen_at`, `expires_at`, `revoked_at`               | `SELECT`, `INSERT`; `UPDATE` of `last_seen_at`, `mfa_pending`, `revoked_at`. Revoked, never deleted |
| `operator_audit_events` | The operator audit log (above)                                                                                                              | `SELECT`, `INSERT` only; append-only triggers                                                       |

The workspace audit log's actor type gains `operator` (`audit_actor_type` enum).

## Setup

1. Deploy: the migration runs with the usual `sfdh-db migrate`.
2. Create the first operator on the server (see the [runbook](/operations/deployment-runbook#one-time-step-first-operator)):
   ```bash
   dc run --rm migrate node node_modules/@sfdh/db/dist/cli.js create-operator you@felizen.com --name "Your Name"
   ```
3. Open the printed link, choose a password and scan the QR code with an authenticator app.
4. Add more operators the same way. There is no other way to create one.

Locally: `pnpm db:create-operator you@example.test --name "Your Name"`, then open the link (the web app's `/operator` pages call the endpoints below).

## Usage / API

All endpoints are in [Operator console endpoints](/api/operator). The web app's console (built in Lovable) has:

- **`/operator/setup/<token>`**: [check the link](/api/operator#open-a-setup-link), then [choose a password](/api/operator#choose-a-password) (at least 16 characters), show the QR code from `otpauthUrl` and the `secret` for typing in, and [confirm a code](/api/operator#verify-the-authenticator-code).
- **`/operator/login`**: [password](/api/operator#sign-in), then always the [code](/api/operator#verify-the-authenticator-code).
- **`/operator`**: the [workspace list](/api/operator#list-workspaces), a **Create workspace** form, **Send again** for workspaces whose first admin hasn't accepted, and **Emergency admin recovery** per workspace: [the admin list](/api/operator#list-a-workspace-s-admins-for-recovery), a required "How did you confirm this request?" field, and the two actions. Show links from responses once, with a copy button and a note that they can't be shown again.
- **`/operator/audit`**: the [operator audit log](/api/operator#operator-audit-log).

Send requests with `credentials: 'include'`. On `401`, go to `/operator/login`; on `401 mfa_required`, to the code step. Every error shows `cause` and `fix`.

## Testing

- `apps/api/src/operator/operator.test.ts` (integration, needs Postgres): setup link use and reuse, MFA always required, the idle timeout, customer admins refused by cookie and header, the operator cookie refused on customer routes, slug rules, workspace creation and its audit events in both logs, the invitation email and resend (old link refused), recovery for admins only with a confirmation note, the notice job, replacement admin invitation refusing existing members, the operator audit log, and disabled operators.
- `packages/db/src/rls.test.ts`: the app role can't insert operators or tenants; `operator_create_tenant` refuses an ID the transaction isn't scoped to and a bad slug.
- `apps/worker/src/email/sender.test.ts`: the recovery notice reaches every active admin once, even when a retry follows a partial failure.

## Limitations and next steps

- Suspending or deleting a workspace, plans and billing, and operators viewing inside a workspace with the customer's permission are post-MVP.
- Operators are managed only from the server (`create-operator`, `disable-operator`); there is no operator list in the console.
- The workspace list is not paginated; fine for the first hundreds of customers.
- "Contact support" in the recovery notice has no address yet; it should link to the support page once there is one.
