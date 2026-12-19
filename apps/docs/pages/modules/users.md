# Users

Admins invite people by email, change their roles, help them back in when they forget their password, and deactivate them when they leave. Everyone in a workspace can see who else is in it.

**Feature area:** Tenancy and access · **Code:** `apps/api/src/users`

## Prerequisites

- [Database and tenancy](/modules/database) set up.
- A signed-in user (see [Authentication and RBAC](/modules/auth-rbac)). Only admins can invite, change roles, deactivate and reactivate.

## How it works

### User lifecycle

| Status     | Meaning                                           | How a user gets here                                               |
| ---------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| `invited`  | Invitation sent, not yet accepted. Can't sign in. | An admin invites them. Cancelling the invitation removes them      |
| `active`   | Can sign in and use the app within their role     | They accept the invitation, or sign in through the workspace's SSO |
| `disabled` | Deactivated: can't sign in. Kept for history      | An admin deactivates them; reactivating makes them `active` again  |

Users who accepted are never deleted, so releases, approvals and audit records always point to a real person. Only an invitation that was never accepted can be removed (cancelled); the database allows nothing else.

### Invitations

1. An admin calls `POST /v1/users/invitations` with an email and a role.
2. The API creates a random 32-byte token and stores only its SHA-256 hash, with an expiry 7 days out.
3. Once the invitation is saved, the API queues an [email](/modules/email) to the person with the workspace name, who invited them, the role and the link. The worker sends it, retrying for about 4 hours if the mail server is down.
4. The response also contains the invitation link `<APP_URL>/invite/<token>`, as a fallback if the email doesn't arrive. It is shown once; the API can't show it again. If the job queue is down the invitation still succeeds, `email` in the response is `not_queued`, and the admin sends the link themselves.
5. Inviting the same email again replaces the old link, so only the newest one works, and sends a new email. The new role applies. An email still waiting in the queue with the old link is dropped, not sent.
6. Inviting an email that is already `active` or `disabled` in the workspace returns `409 conflict`. For a disabled user the fix is "Reactivate the user instead".
7. An admin can [cancel an invitation](/api/users#cancel-an-invitation) that hasn't been accepted. The link stops working, the person leaves the list, and a queued email with the link is dropped. Inviting the same email later starts a new invitation.

The same email can be invited to different workspaces; each workspace gets its own user row.

Accepting: the `/invite/<token>` page calls [`POST /v1/auth/invitations/accept`](/api/auth#accept-an-invitation) with a password (then MFA enrolment), or the user just signs in through the workspace's SSO.

### Sessions and MFA

Admins can [sign a user out everywhere](/api/users#sign-a-user-out-everywhere) and [reset a user's MFA](/api/users#reset-a-user-s-mfa) (lost phone). See [Sign-in, MFA and SSO](/modules/sign-in).

### Password reset

For a user who signs in with email and password and has forgotten it.

1. An admin calls [`POST /v1/users/{id}/password-reset`](/api/users#issue-a-password-reset-link). The API creates a random 32-byte token, stores only its SHA-256 hash with an expiry 1 hour out, and returns the link `<APP_URL>/reset-password/<token>` once.
2. The admin passes the link on, as with invitations. Issuing another link for the same user cancels the earlier one.
3. The user opens the link. The page [checks it](/api/auth#open-a-password-reset-link), then [sets the new password](/api/auth#set-a-new-password-from-a-reset-link) (12–1,024 characters) with a code from the user's authenticator app (or one of their recovery codes), if they have one.
4. The password changes, the lockout clears, and every session of the user ends. The user signs in again with the new password and their MFA code.

Rules:

| Situation                                            | What happens                                                                                                                                                                                                                                                                |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Link used, expired (1 hour) or replaced              | Refused: `404 password_reset_invalid`, "Ask an admin in your workspace for a new link."                                                                                                                                                                                     |
| 5 wrong MFA or recovery codes on one link            | The link is cancelled (`410 password_reset_cancelled`), so the 6-digit code can't be guessed                                                                                                                                                                                |
| Workspace enforces SSO                               | Only admins get a link (they keep a password as a way in if the IdP is down). Others sign in through the IdP.                                                                                                                                                               |
| User has no authenticator app (or an admin reset it) | No code is asked for; the user sets one up at their next sign-in                                                                                                                                                                                                            |
| User lost both password and phone                    | They use a saved recovery code on the link; without one, the admin resets MFA first, then issues the link                                                                                                                                                                   |
| User is `invited` or `disabled`                      | Refused (`409`): send a new invitation, or reactivate the user first                                                                                                                                                                                                        |
| The workspace's only admin is locked out             | An operator uses [emergency admin recovery](/modules/operator-console#emergency-admin-recovery) in the operator console, or `sfdh-db reset-password` if the console is unavailable ([runbook](/operations/deployment-runbook#when-a-workspace-s-admins-are-all-locked-out)) |

Issuing, completing and failed attempts are all written to the [audit log](/modules/audit-log#what-is-recorded). The token never is.

Invitations, invitation emails sent or finally failed, accepted and cancelled invitations, role changes, deactivations, reactivations, forced sign-outs and MFA resets are written to the [audit log](/modules/audit-log#what-is-recorded). The invitation link never is.

### Role changes

- Admins can change anyone's role in their workspace, including their own.
- The last active admin can't be demoted. The check locks the admin rows, so two admins demoting each other at the same moment can't leave the workspace without an admin.
- Users in another workspace are invisible. Trying to change one returns `404`, the same as an ID that doesn't exist.

### Projects and roles

By default a user's role applies in every project. Admins can limit someone to **selected projects** with a role in each, from **Users → ⋯ → Projects and roles** ([`PUT /v1/users/{id}/project-access`](/api/users#choose-a-user-s-projects)). The **Projects** column shows "All projects" or each project with the user's role in it. A project's page lists **People with access**.

- A limited user sees only their projects; the others answer "not found", so their names stay private. In each project their project role decides what they may do; see [Roles per project](/reference/rbac#roles-per-project).
- They keep `users.view` but not the audit log, and can't create projects.
- Admins always have every project; making a limited user an admin removes the limits.
- Saving replaces the user's list and writes `user.project_access.changed` with the projects and roles before and after. Changes apply on the user's next request.

### Deactivation

For someone who leaves the company. An admin calls [`POST /v1/users/{id}/deactivate`](/api/users#deactivate-a-user). In one transaction:

1. The user's status becomes `disabled`.
2. Every session of theirs ends, so their next request gets `401` ("Your account has been deactivated.").
3. Any open password reset link is cancelled, and stays cancelled after a reactivation.

From then on they can't sign in with a password (same answer as a wrong password), through SSO (`account_disabled`), or with a reset link. Their password, authenticator app and recovery codes are kept, so [reactivating](/api/users#reactivate-a-user) lets them sign in again exactly as before; the admin can also issue a new reset link.

Rules:

- The workspace's last active admin can't be deactivated, not even by themselves: make another user an admin first. The same row lock as role changes stops two admins deactivating each other at once.
- Admins can't deactivate themselves; another admin must.
- Invited users can't be deactivated; cancel the invitation instead.
- The user stays in the users list (with `status: "disabled"`) and in history by name.

## API

| Method and path                                                                | Permission     | Description                                   |
| ------------------------------------------------------------------------------ | -------------- | --------------------------------------------- |
| [`GET /v1/me`](/api/me)                                                        | signed in      | The caller, their workspace and permissions   |
| [`GET /v1/users`](/api/users#list-users)                                       | `users.view`   | Everyone in the workspace                     |
| [`POST /v1/users/invitations`](/api/users#invite-a-user)                       | `users.manage` | Invite by email                               |
| [`PATCH /v1/users/{id}`](/api/users#change-a-user-s-role)                      | `users.manage` | Change a role                                 |
| [`PUT /v1/users/{id}/project-access`](/api/users#choose-a-user-s-projects)     | `users.manage` | All projects, or selected projects with roles |
| [`POST /v1/users/{id}/password-reset`](/api/users#issue-a-password-reset-link) | `users.manage` | Issue a one-time password reset link          |
| [`POST /v1/users/{id}/deactivate`](/api/users#deactivate-a-user)               | `users.manage` | Deactivate someone who left                   |
| [`POST /v1/users/{id}/reactivate`](/api/users#reactivate-a-user)               | `users.manage` | Let a deactivated user sign in again          |
| [`DELETE /v1/users/{id}/invitation`](/api/users#cancel-an-invitation)          | `users.manage` | Cancel an invitation that wasn't accepted     |

## Setup

No set-up beyond the database. For working invitation and password reset links, set `APP_URL` to the web app's base URL. Staging sets it to `https://<SITE_DOMAIN>` automatically. For invitation emails, set up [email](/modules/email#setup); locally they land in Mailpit at http://localhost:8025.

## Testing

- `apps/api/src/tenant-isolation.test.ts` covers inviting (and queueing the email with the same link), re-inviting (a new email with the new link), inviting when the email can't be queued, inviting an existing member, invalid input, role changes, and the last-admin rule.
- `apps/api/src/tenant-isolation.test.ts` also covers deactivating and reactivating (including the "Reactivate the user instead" re-invite answer), the last-admin and self-deactivation rules, other workspaces, admin-only access, cancelling an invitation (link dead, person gone, fresh re-invite) and the audit events.
- `apps/api/src/auth/auth.test.ts` covers what deactivation does to sign-in: the session ends, password sign-in and an open reset link are refused, SSO sign-in is refused until reactivation, and reactivation restores the existing password and authenticator.
- `packages/db/src/rls.test.ts` checks that the database lets the app delete only `invited` users, and only in its own tenant.
- `apps/worker/src/email/` tests cover the invitation email itself; see [Email](/modules/email#testing).
- `apps/api/src/auth/password-reset.test.ts` (needs the database) covers password reset: the 1-hour link and stored hash, admin-only issuing, invited users and other workspaces, used, replaced and expired links, the MFA code (missing, wrong, 5 wrong cancels the link), recovery codes instead of the MFA code (wrong one counted against the link, not spent when the link fails, spent on success), users without MFA, clearing the lockout, ending sessions, SSO enforcement (also after the link was issued), the runbook path, and the audit events.
