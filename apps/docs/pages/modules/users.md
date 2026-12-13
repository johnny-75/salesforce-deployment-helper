# Users

Admins invite people by email and change their roles. Everyone in a workspace can see who else is in it.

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

::: warning Not built yet

- **Sending emails.** The admin copies the link from the response and sends it themselves.
- **Audit events.** Invitations, accepted invitations, role changes, forced sign-outs and MFA resets are written to the [audit log](/modules/audit-log#what-is-recorded).
  :::

### Role changes

- Admins can change anyone's role in their workspace, including their own.
- The last active admin can't be demoted. The check locks the admin rows, so two admins demoting each other at the same moment can't leave the workspace without an admin.
- Users in another workspace are invisible. Trying to change one returns `404`, the same as an ID that doesn't exist.

## API

| Method and path                                           | Permission     | Description                                 |
| --------------------------------------------------------- | -------------- | ------------------------------------------- |
| [`GET /v1/me`](/api/me)                                   | signed in      | The caller, their workspace and permissions |
| [`GET /v1/users`](/api/users#list-users)                  | `users.view`   | Everyone in the workspace                   |
| [`POST /v1/users/invitations`](/api/users#invite-a-user)  | `users.manage` | Invite by email                             |
| [`PATCH /v1/users/{id}`](/api/users#change-a-user-s-role) | `users.manage` | Change a role                               |

## Setup

No set-up beyond the database. For working invitation links, set `APP_URL` to the web app's base URL. Staging sets it to `https://<SITE_DOMAIN>` automatically.

## Testing

`apps/api/src/tenant-isolation.test.ts` covers inviting, re-inviting, inviting an existing member, invalid input, role changes, and the last-admin rule.
