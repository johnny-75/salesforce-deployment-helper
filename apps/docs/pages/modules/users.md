# Users

Admins invite people by email, change their roles and help them back in when they forget their password. Everyone in a workspace can see who else is in it.

**Feature area:** Tenancy and access · **Code:** `apps/api/src/users`

## Prerequisites

- [Database and tenancy](/modules/database) set up.
- A signed-in user (see [Authentication and RBAC](/modules/auth-rbac)). Only admins can invite and change roles.

## How it works

### User lifecycle

| Status     | Meaning                                           | How a user gets here                                               |
| ---------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| `invited`  | Invitation sent, not yet accepted. Can't sign in. | An admin invites them                                              |
| `active`   | Can sign in and use the app within their role     | They accept the invitation, or sign in through the workspace's SSO |
| `disabled` | Can't sign in. Kept for audit history             | An admin disables them (not built yet)                             |

Users are never deleted, so audit records always point to a real person.

### Invitations

1. An admin calls `POST /v1/users/invitations` with an email and a role.
2. The API creates a random 32-byte token and stores only its SHA-256 hash, with an expiry 7 days out.
3. The response contains the invitation link `<APP_URL>/invite/<token>`. It is shown once; the API can't show it again.
4. Inviting the same email again replaces the old link, so only the newest one works. The new role applies.
5. Inviting an email that is already `active` or `disabled` in the workspace returns `409 conflict`.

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

| Situation                                            | What happens                                                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Link used, expired (1 hour) or replaced              | Refused: `404 password_reset_invalid`, "Ask an admin in your workspace for a new link."                                          |
| 5 wrong MFA or recovery codes on one link            | The link is cancelled (`410 password_reset_cancelled`), so the 6-digit code can't be guessed                                     |
| Workspace enforces SSO                               | Only admins get a link (they keep a password as a way in if the IdP is down). Others sign in through the IdP.                    |
| User has no authenticator app (or an admin reset it) | No code is asked for; the user sets one up at their next sign-in                                                                 |
| User lost both password and phone                    | They use a saved recovery code on the link; without one, the admin resets MFA first, then issues the link                        |
| User is `invited` or `disabled`                      | Refused (`409`): send a new invitation, or re-enable the account first                                                           |
| The workspace's only admin is locked out             | An operator runs `sfdh-db reset-password` ([runbook](/operations/deployment-runbook#when-the-only-admin-forgets-their-password)) |

Issuing, completing and failed attempts are all written to the [audit log](/modules/audit-log#what-is-recorded). The token never is.

::: warning Not built yet

- **Sending emails.** The admin copies the link from the response and sends it themselves.
- **Audit events.** Invitations, accepted invitations, role changes, forced sign-outs and MFA resets are written to the [audit log](/modules/audit-log#what-is-recorded).
  :::

### Role changes

- Admins can change anyone's role in their workspace, including their own.
- The last active admin can't be demoted. The check locks the admin rows, so two admins demoting each other at the same moment can't leave the workspace without an admin.
- Users in another workspace are invisible. Trying to change one returns `404`, the same as an ID that doesn't exist.

## API

| Method and path                                                                | Permission     | Description                                 |
| ------------------------------------------------------------------------------ | -------------- | ------------------------------------------- |
| [`GET /v1/me`](/api/me)                                                        | signed in      | The caller, their workspace and permissions |
| [`GET /v1/users`](/api/users#list-users)                                       | `users.view`   | Everyone in the workspace                   |
| [`POST /v1/users/invitations`](/api/users#invite-a-user)                       | `users.manage` | Invite by email                             |
| [`PATCH /v1/users/{id}`](/api/users#change-a-user-s-role)                      | `users.manage` | Change a role                               |
| [`POST /v1/users/{id}/password-reset`](/api/users#issue-a-password-reset-link) | `users.manage` | Issue a one-time password reset link        |

## Setup

No set-up beyond the database. For working invitation and password reset links, set `APP_URL` to the web app's base URL. Staging sets it to `https://<SITE_DOMAIN>` automatically.

## Testing

- `apps/api/src/tenant-isolation.test.ts` covers inviting, re-inviting, inviting an existing member, invalid input, role changes, and the last-admin rule.
- `apps/api/src/auth/password-reset.test.ts` (needs the database) covers password reset: the 1-hour link and stored hash, admin-only issuing, invited users and other workspaces, used, replaced and expired links, the MFA code (missing, wrong, 5 wrong cancels the link), recovery codes instead of the MFA code (wrong one counted against the link, not spent when the link fails, spent on success), users without MFA, clearing the lockout, ending sessions, SSO enforcement (also after the link was issued), the runbook path, and the audit events.
