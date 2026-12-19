# Users endpoints

List the people in a workspace, invite new people, change roles, choose which projects someone works in, sign people out, reset their MFA, issue password reset links, deactivate and reactivate people, and cancel invitations. **Module:** [Users](/modules/users)

## User object

Every endpoint on this page returns users in this shape. The invitation token and its hash are never returned.

```json
{
  "id": "01a2692b-d659-7692-81a2-68dab27453a8",
  "email": "jane.doe@acme.test",
  "name": null,
  "role": "developer",
  "status": "invited",
  "invitedAt": "2026-12-12T07:33:30.329Z",
  "inviteExpiresAt": "2026-12-19T07:33:30.311Z",
  "lastLoginAt": null,
  "hasPassword": false,
  "mfaEnabled": false,
  "projectAccess": "all",
  "projects": [],
  "createdAt": "2026-12-12T07:33:30.329Z"
}
```

| Field             | Type                       | Description                                                                                                                                                                                                                                          |
| ----------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | string (UUID)              | User ID. Use it in `PATCH /v1/users/{id}`.                                                                                                                                                                                                           |
| `email`           | string                     | Lower-case email. Unique within the workspace.                                                                                                                                                                                                       |
| `name`            | string \| null             | Display name. `null` until the user finishes sign-up; show the email instead.                                                                                                                                                                        |
| `role`            | string                     | `admin`, `release_manager`, `developer` or `viewer`. See [Roles and permissions](/reference/rbac).                                                                                                                                                   |
| `status`          | string                     | `invited` (hasn't accepted yet), `active`, or `disabled` (deactivated by an admin; can't sign in).                                                                                                                                                   |
| `invitedAt`       | string (date-time) \| null | For invited users: when the user record last changed, which is normally when the latest invitation was sent. `null` for other statuses.                                                                                                              |
| `inviteExpiresAt` | string (date-time) \| null | When the latest invitation link expires. Only meaningful while `status` is `invited`.                                                                                                                                                                |
| `lastLoginAt`     | string (date-time) \| null | Last successful sign-in (SSO, or email after the MFA code).                                                                                                                                                                                          |
| `hasPassword`     | boolean                    | Whether the user can sign in with email and password. `false` for SSO-only users.                                                                                                                                                                    |
| `mfaEnabled`      | boolean                    | Whether the user has finished authenticator-app enrolment.                                                                                                                                                                                           |
| `projectAccess`   | string                     | `all`: their `role` applies in every project. `selected`: they only see the projects in `projects`, with the role given there. See [Choose a user's projects](#choose-a-user-s-projects).                                                            |
| `projects`        | array                      | With `selected`: `{ id, name, role }` per project, sorted by name; `role` is `release_manager`, `developer` or `viewer`. Empty with `all`. A caller who is limited to selected projects themselves only sees the projects they share with this user. |
| `projects[].id`   | string (UUID)              | The project.                                                                                                                                                                                                                                         |
| `projects[].name` | string                     | The project's name.                                                                                                                                                                                                                                  |
| `projects[].role` | string                     | The user's role in that project.                                                                                                                                                                                                                     |
| `createdAt`       | string (date-time)         | When the user was first added to the workspace.                                                                                                                                                                                                      |

## List users

`GET /v1/users` returns everyone in the caller's workspace, including invited and disabled users, oldest first.

**Permission:** `users.view` (all roles)

### Request

```http
GET /v1/users
x-sfdh-user-id: 01970000-0000-7000-8000-00000000a001
```

No parameters and no body.

### Response: 200 OK

```json
{
  "users": [
    {
      "id": "01970000-0000-7000-8000-00000000a001",
      "email": "admin@acme.test",
      "name": "Ada Admin",
      "role": "admin",
      "status": "active",
      "invitedAt": null,
      "inviteExpiresAt": null,
      "lastLoginAt": null,
      "hasPassword": true,
      "mfaEnabled": true,
      "projectAccess": "all",
      "projects": [],
      "createdAt": "2026-12-12T06:35:58.906Z"
    },
    {
      "id": "01970000-0000-7000-8000-00000000a003",
      "email": "dev@acme.test",
      "name": "Dev Developer",
      "role": "developer",
      "status": "active",
      "invitedAt": null,
      "inviteExpiresAt": null,
      "lastLoginAt": null,
      "hasPassword": true,
      "mfaEnabled": true,
      "projectAccess": "all",
      "projects": [],
      "createdAt": "2026-12-12T06:35:58.906Z"
    }
  ]
}
```

| Field   | Type  | Description                                                                       |
| ------- | ----- | --------------------------------------------------------------------------------- |
| `users` | array | [User objects](#user-object), sorted by `createdAt`, then `email`. Not paged yet. |

### Errors

| Status | `code`            | When          |
| ------ | ----------------- | ------------- |
| 401    | `unauthenticated` | Not signed in |

## Invite a user

`POST /v1/users/invitations` adds a person to the workspace as `invited` and returns a one-time invitation link.

**Permission:** `users.manage` (admins only)

### Request

```http
POST /v1/users/invitations
Content-Type: application/json
x-sfdh-user-id: 01970000-0000-7000-8000-00000000a001

{
  "email": "Jane.Doe@acme.test",
  "role": "developer"
}
```

| Field   | Type   | Required | Rules                                                                       | Description                         |
| ------- | ------ | -------- | --------------------------------------------------------------------------- | ----------------------------------- |
| `email` | string | Yes      | Valid email, at most 254 characters. Trimmed and lower-cased before saving. | The person to invite.               |
| `role`  | string | Yes      | `admin`, `release_manager`, `developer` or `viewer`                         | The role they get once they accept. |

### Response: 201 Created

```json
{
  "user": {
    "id": "01a2692b-d659-7692-81a2-68dab27453a8",
    "email": "jane.doe@acme.test",
    "name": null,
    "role": "developer",
    "status": "invited",
    "invitedAt": "2026-12-13T08:26:26.503Z",
    "inviteExpiresAt": "2026-12-20T08:26:26.436Z",
    "lastLoginAt": null,
    "hasPassword": false,
    "mfaEnabled": false,
    "projectAccess": "all",
    "projects": [],
    "createdAt": "2026-12-12T07:33:30.329Z"
  },
  "inviteUrl": "http://localhost:8080/invite/2ouyDTaRM-TWAhHmY6aihIXW1rYQ79GE4FmasUFEhS4",
  "expiresAt": "2026-12-20T08:26:26.436Z",
  "email": "queued"
}
```

| Field       | Type               | Description                                                                                                                                                                                                                           |
| ----------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user`      | object             | The invited [user](#user-object), with `status: "invited"`.                                                                                                                                                                           |
| `inviteUrl` | string (URL)       | The invitation link, `<APP_URL>/invite/<token>`. The same link is emailed to the person; keep this one as a fallback if the email doesn't arrive. **Shown only once**: the server keeps only a hash.                                  |
| `expiresAt` | string (date-time) | When the link stops working, 7 days after sending. Same as `user.inviteExpiresAt`.                                                                                                                                                    |
| `email`     | string             | `queued`: the worker emails the link, retrying for about 4 hours if the mail server is down. `not_queued`: the job queue wasn't reachable, so no email goes out; send `inviteUrl` to the person yourself, or invite them again later. |

### Behaviour

- **New email:** creates the user with `status: "invited"` and emails them the link.
- **Already invited:** replaces the old link with a new one, applies the new `role` and sends a new email. The old link stops working, including in the earlier email; an email with the old link that hasn't been sent yet is dropped.
- **Already active or disabled:** returns `409 conflict`. No email. For a disabled user the fix is to [reactivate them](#reactivate-a-user) instead.
- **Member of another workspace:** creates a separate user in this workspace. The other workspace isn't affected or revealed.
- **Email can't be queued, or finally fails to send:** the invitation still stands. A final failure is written to the [audit log](/modules/audit-log#what-is-recorded) as `user.invitation.email_failed`.

### Errors

| Status | `code`            | When                                              | Example `cause`                                                                                                                     |
| ------ | ----------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `bad_request`     | Missing or invalid `email` or `role`              | `The request was not valid (email: must be a valid email address; role: must be one of admin, release_manager, developer, viewer).` |
| 401    | `unauthenticated` | Not signed in                                     | `You are not signed in.`                                                                                                            |
| 403    | `forbidden`       | The caller isn't an admin                         | `Your role (viewer) cannot invite, change or deactivate users.`                                                                     |
| 409    | `conflict`        | The email is already an active or disabled member | `dev@acme.test is already a member of this workspace.`                                                                              |

## Change a user's role

`PATCH /v1/users/{id}` changes one user's role.

**Permission:** `users.manage` (admins only)

### Request

```http
PATCH /v1/users/01970000-0000-7000-8000-00000000a003
Content-Type: application/json
x-sfdh-user-id: 01970000-0000-7000-8000-00000000a001

{
  "role": "release_manager"
}
```

| Parameter | In   | Type          | Required | Description                                                    |
| --------- | ---- | ------------- | -------- | -------------------------------------------------------------- |
| `id`      | path | string (UUID) | Yes      | The user to change. Must be in the caller's workspace.         |
| `role`    | body | string        | Yes      | New role: `admin`, `release_manager`, `developer` or `viewer`. |

### Response: 200 OK

The updated [user](#user-object).

```json
{
  "id": "01970000-0000-7000-8000-00000000a003",
  "email": "dev@acme.test",
  "name": "Dev Developer",
  "role": "release_manager",
  "status": "active",
  "invitedAt": null,
  "inviteExpiresAt": null,
  "lastLoginAt": null,
  "hasPassword": false,
  "mfaEnabled": false,
  "projectAccess": "all",
  "projects": [],
  "createdAt": "2026-12-12T06:35:58.906Z"
}
```

### Behaviour

- Setting the role the user already has changes nothing and returns `200`.
- Admins can change their own role, unless they are the last active admin.
- Changing an invited user's role also changes the role they get when they accept.
- Making a user limited to selected projects an `admin` removes their project limits (`projectAccess` becomes `all`), because admins always have access to every project. The audit event records `projectAccess` before and after.

## Choose a user's projects

`PUT /v1/users/{id}/project-access` sets whether a user works in **all projects** (their workspace role everywhere, as before) or only in **selected projects**, with a role in each. It replaces the user's whole list.

**Permission:** `users.manage` (admins only)

### Request

```http
PUT /v1/users/abfdd81f-cf87-46d1-97f4-ae74b6aaa227/project-access
Content-Type: application/json
x-sfdh-user-id: ee089126-ddd5-4fb0-bf8b-5a7ebb2f70d4

{
  "access": "selected",
  "projects": [
    { "projectId": "1269c79d-a9ec-4fa1-b6d7-8e7c16a98d39", "role": "release_manager" },
    { "projectId": "fd5e8065-2e97-4c37-bd59-452599fbc0d0", "role": "developer" }
  ]
}
```

| Parameter              | In   | Type          | Required             | Rules                                                | Description                                                              |
| ---------------------- | ---- | ------------- | -------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| `id`                   | path | string (UUID) | Yes                  | A user in the caller's workspace                     | The user to change.                                                      |
| `access`               | body | string        | Yes                  | `all` or `selected`                                  | `all`: the workspace role in every project. `selected`: only `projects`. |
| `projects`             | body | array         | With `selected` only | At most 500 entries, each project once; may be empty | The projects and the role in each. Empty: the user sees no projects.     |
| `projects[].projectId` | body | string (UUID) | Yes                  | A project in the caller's workspace                  | The project.                                                             |
| `projects[].role`      | body | string        | Yes                  | `release_manager`, `developer` or `viewer`           | The user's role in that project.                                         |

To give the user back their workspace role everywhere, send `{ "access": "all" }`.

### Response: 200 OK

The updated [user](#user-object).

```json
{
  "id": "abfdd81f-cf87-46d1-97f4-ae74b6aaa227",
  "email": "priya.patel@acme.test",
  "name": "Priya Patel",
  "role": "viewer",
  "status": "active",
  "invitedAt": null,
  "inviteExpiresAt": null,
  "lastLoginAt": null,
  "hasPassword": false,
  "mfaEnabled": false,
  "projectAccess": "selected",
  "projects": [
    {
      "id": "1269c79d-a9ec-4fa1-b6d7-8e7c16a98d39",
      "name": "Sales Cloud",
      "role": "release_manager"
    },
    { "id": "fd5e8065-2e97-4c37-bd59-452599fbc0d0", "name": "Service Cloud", "role": "developer" }
  ],
  "createdAt": "2026-12-19T09:06:33.489Z"
}
```

### Behaviour

- **What a limited user can do:** in their projects, what their project role allows (see [Roles per project](/reference/rbac#roles-per-project)). Other projects don't exist for them: listing leaves them out and reading one returns `404 not_found`, so their names stay private. Outside projects they keep their workspace-wide permissions except the audit log, and can't create projects.
- **Admins** always have access to every project, so they can't be limited (`409`). Change their workspace role first.
- **Audit:** every change writes `user.project_access.changed` with `before` and `after`: `{ projectAccess, projects: [{ id, name, role }] }`. Saving the same list again changes nothing and writes no event.
- **Deleted projects:** a user's role in a project goes with the project. A user limited to it keeps their other projects only; if it was their last one, they see no projects (never all of them).
- **Takes effect** on the user's next request; there's no need to sign them out.

### Errors

| Status | `code`            | When                                                           | Example `cause`                                                                      |
| ------ | ----------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 400    | `bad_request`     | Invalid body: unknown `access` or role, a project listed twice | `The request was not valid (projects: must list each project once).`                 |
| 400    | `bad_request`     | A project doesn't exist in the workspace                       | `One or more of the chosen projects no longer exist.`                                |
| 401    | `unauthenticated` | Not signed in                                                  | `You are not signed in.`                                                             |
| 403    | `forbidden`       | The caller isn't an admin                                      | `Your role (release manager) cannot invite, change or deactivate users.`             |
| 404    | `not_found`       | No such user in the caller's workspace                         | `The user was not found.`                                                            |
| 409    | `conflict`        | The user is an admin                                           | `priya.patel@acme.test is an admin, and admins always have access to every project.` |

### Errors

| Status | `code`            | When                                       | Example `cause`                                                                |
| ------ | ----------------- | ------------------------------------------ | ------------------------------------------------------------------------------ |
| 400    | `bad_request`     | `id` isn't a UUID, or `role` is invalid    | `The request was not valid (must be a user ID).`                               |
| 401    | `unauthenticated` | Not signed in                              | `You are not signed in.`                                                       |
| 403    | `forbidden`       | The caller isn't an admin                  | `Your role (viewer) cannot invite, change or deactivate users.`                |
| 404    | `not_found`       | No such user in the caller's workspace     | `The user was not found.`                                                      |
| 409    | `conflict`        | Demoting the workspace's only active admin | `This is the only active admin in the workspace, so their role cannot change.` |

## Sign a user out everywhere

`POST /v1/users/{id}/sign-out` ends every session of the user, in every browser. Their next request gets `401`, and they must sign in again.

**Permission:** `users.manage` (admins only)

### Request

```http
POST /v1/users/01970000-0000-7000-8000-00000000a003/sign-out
Cookie: sfdh_session=…
```

| Parameter | In   | Type          | Required | Description                                              |
| --------- | ---- | ------------- | -------- | -------------------------------------------------------- |
| `id`      | path | string (UUID) | Yes      | The user to sign out. Must be in the caller's workspace. |

No body.

### Response: 200 OK

```json
{ "revokedSessions": 1 }
```

| Field             | Type    | Description                                                       |
| ----------------- | ------- | ----------------------------------------------------------------- |
| `revokedSessions` | integer | How many live sessions were ended. `0` if they weren't signed in. |

The signed-out user's next request returns:

```json
{
  "error": {
    "code": "unauthenticated",
    "cause": "You were signed out, either by you or by an admin in your workspace.",
    "fix": "Sign in and try again.",
    "requestId": "ca4431a4-f2e5-44fb-a9d4-3a0964735784"
  }
}
```

Admins can sign themselves out this way too. To stop someone signing back in, [deactivate them](#deactivate-a-user) instead.

### Errors

| Status | `code`        | When                                   |
| ------ | ------------- | -------------------------------------- |
| 400    | `bad_request` | `id` isn't a UUID                      |
| 403    | `forbidden`   | The caller isn't an admin              |
| 404    | `not_found`   | No such user in the caller's workspace |

## Reset a user's MFA

`POST /v1/users/{id}/mfa/reset` is for a lost or replaced phone. It removes the user's authenticator enrolment, deletes their [recovery codes](/modules/sign-in#recovery-codes), unlocks the account and signs them out everywhere. Their next email sign-in shows a new QR code, and confirming it issues a new set of recovery codes.

**Permission:** `users.manage` (admins only)

### Request

```http
POST /v1/users/01970000-0000-7000-8000-00000000a003/mfa/reset
Cookie: sfdh_session=…
```

No body.

### Response: 200 OK

The updated [user](#user-object), with `mfaEnabled: false`.

```json
{
  "id": "01970000-0000-7000-8000-00000000a003",
  "email": "dev@acme.test",
  "name": "Dev Developer",
  "role": "developer",
  "status": "active",
  "invitedAt": null,
  "inviteExpiresAt": null,
  "lastLoginAt": "2026-12-12T09:11:38.057Z",
  "hasPassword": true,
  "mfaEnabled": false,
  "projectAccess": "all",
  "projects": [],
  "createdAt": "2026-12-12T06:35:58.906Z"
}
```

Anyone who knows the user's password can enrol a new authenticator until the user does, so tell the user to sign in straight away.

### Errors

| Status | `code`        | When                                   |
| ------ | ------------- | -------------------------------------- |
| 400    | `bad_request` | `id` isn't a UUID                      |
| 403    | `forbidden`   | The caller isn't an admin              |
| 404    | `not_found`   | No such user in the caller's workspace |

## Issue a password reset link

`POST /v1/users/{id}/password-reset` creates a one-time link that lets a user who signs in with email and password choose a new password. The admin passes the link on, the same way as an invitation link. The link works for 1 hour and only once. Issuing a new link for the same user cancels the previous one.

The user opens the link and sets a new password with [`POST /v1/auth/password-reset/complete`](/api/auth#set-a-new-password-from-a-reset-link). If they have set up an authenticator app, they must also enter a code from it.

**Permission:** `users.manage` (admins only)

### Request

```http
POST /v1/users/01970000-0000-7000-8000-00000000a003/password-reset
Cookie: sfdh_session=…
```

| Parameter | In   | Type          | Required | Description                                                          |
| --------- | ---- | ------------- | -------- | -------------------------------------------------------------------- |
| `id`      | path | string (UUID) | Yes      | The user whose password to reset. Must be in the caller's workspace. |

No body.

### Response: 201 Created

```json
{
  "user": {
    "id": "01970000-0000-7000-8000-00000000a003",
    "email": "dev@acme.test",
    "name": "Dev Developer",
    "role": "developer",
    "status": "active",
    "invitedAt": null,
    "inviteExpiresAt": null,
    "lastLoginAt": "2026-12-12T09:11:38.057Z",
    "hasPassword": true,
    "mfaEnabled": false,
    "projectAccess": "all",
    "projects": [],
    "createdAt": "2026-12-12T06:35:58.906Z"
  },
  "resetUrl": "http://localhost:8080/reset-password/mW3fLm5NLBur6YgIVAxOyeth_sG83Gwaxm0nrs2sGGY",
  "expiresAt": "2026-12-13T03:04:37.711Z",
  "mfaRequired": false
}
```

| Field         | Type                 | Description                                                                                                                                                           |
| ------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user`        | [User](#user-object) | The user the link is for.                                                                                                                                             |
| `resetUrl`    | string               | `<APP_URL>/reset-password/<token>`. Shown once: only the token's SHA-256 is stored, so the API can't show it again. Send it to the user only, over a trusted channel. |
| `expiresAt`   | string (ISO 8601)    | When the link stops working: 1 hour after it was issued.                                                                                                              |
| `mfaRequired` | boolean              | `true` if the user must also enter a code from their authenticator app. `false` if they haven't set one up; they then set one up at their next sign-in.               |

### Behaviour

- Works for any `active` user, including SSO-only users (who then get a password) and admins (including the caller).
- A user who is locked out after too many failed sign-ins can still use the link. Setting the new password clears the lockout.
- In a workspace that **enforces** SSO, only admins can get a link. Everyone else signs in through the identity provider.
- If the user lost their phone as well as their password, first [reset their MFA](#reset-a-user-s-mfa), then issue the link. `mfaRequired` is then `false`.
- If the workspace's only admin is locked out, nobody can call this endpoint. An operator issues the link with the [runbook command](/operations/deployment-runbook#when-the-only-admin-forgets-their-password).

### Errors

| Status | `code`         | When                                                                           | Example `cause`                                                                                                              |
| ------ | -------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 400    | `bad_request`  | `id` isn't a UUID                                                              | `The request was not valid (must be a user ID).`                                                                             |
| 403    | `forbidden`    | The caller isn't an admin                                                      | `Your role (developer) cannot invite, change or deactivate users.`                                                           |
| 403    | `sso_required` | The workspace enforces SSO and the user isn't an admin                         | `Your workspace requires single sign-on, so this user signs in through your identity provider and has no password to reset.` |
| 404    | `not_found`    | No such user in the caller's workspace                                         | `The user was not found.`                                                                                                    |
| 409    | `conflict`     | The user is `invited` (send a new invitation) or `disabled` (reactivate first) | `invited@acme.test is invited, so their password cannot be reset.`                                                           |

## Deactivate a user

`POST /v1/users/{id}/deactivate` ends access for someone who has left. The user's status becomes `disabled`, every session ends (their next request gets `401`), and they can't sign in with a password, through SSO or with a password reset link. Any open reset link is cancelled for good.

The user is not deleted. Their releases, approvals and audit history keep pointing at them, and they still show by name in the users list and in history.

**Permission:** `users.manage` (admins only)

### Request

```http
POST /v1/users/01970000-0000-7000-8000-00000000a0a3/deactivate
Cookie: sfdh_session=…
```

| Parameter | In   | Type          | Required | Description                                                |
| --------- | ---- | ------------- | -------- | ---------------------------------------------------------- |
| `id`      | path | string (UUID) | Yes      | The user to deactivate. Must be in the caller's workspace. |

No body.

### Response: 200 OK

The updated [user](#user-object), with `status: "disabled"`.

```json
{
  "id": "01970000-0000-7000-8000-00000000a0a3",
  "email": "dev@acme.test",
  "name": "Dev Developer",
  "role": "developer",
  "status": "disabled",
  "invitedAt": null,
  "inviteExpiresAt": null,
  "lastLoginAt": "2026-12-13T09:50:46.750Z",
  "hasPassword": false,
  "mfaEnabled": false,
  "projectAccess": "all",
  "projects": [],
  "createdAt": "2026-12-13T09:50:46.750Z"
}
```

The deactivated user's next request returns:

```json
{
  "error": {
    "code": "unauthenticated",
    "cause": "Your account has been deactivated.",
    "fix": "Ask an admin in your workspace to reactivate your account.",
    "requestId": "5f050536-e58e-4b69-a1b4-3ea6e4e44ffb"
  }
}
```

### Behaviour

- Deactivating a user who is already `disabled` changes nothing and returns `200`.
- The workspace's **last active admin** can never be deactivated, not even by themselves. Make another user an admin first. The check locks the admin rows, so two admins deactivating each other at the same moment can't leave the workspace without an admin.
- Admins can't deactivate **themselves**; another admin must do it.
- An `invited` user has nothing to deactivate: [cancel the invitation](#cancel-an-invitation) instead.
- Password sign-in for a deactivated user fails with the same `invalid_credentials` answer as a wrong password, so the response doesn't reveal the account exists. SSO sign-in is sent back to the login page with `error=account_disabled`.
- Their password, authenticator app and recovery codes are kept, so reactivating restores them.

### Errors

| Status | `code`            | When                                              | Example `cause`                                                                                |
| ------ | ----------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 400    | `bad_request`     | `id` isn't a UUID                                 | `The request was not valid (must be a user ID).`                                               |
| 401    | `unauthenticated` | Not signed in                                     | `You are not signed in.`                                                                       |
| 403    | `forbidden`       | The caller isn't an admin                         | `Your role (developer) cannot invite, change or deactivate users.`                             |
| 404    | `not_found`       | No such user in the caller's workspace            | `The user was not found.`                                                                      |
| 409    | `conflict`        | The user is the workspace's only active admin     | `This is the only active admin in the workspace, so they cannot be deactivated.`               |
| 409    | `conflict`        | The caller is deactivating themselves             | `You cannot deactivate your own account.`                                                      |
| 409    | `conflict`        | The user is still `invited`                       | `jane.doe@acme.test has not accepted their invitation yet, so there is nothing to deactivate.` |
| 409    | `conflict`        | Another admin changed the user at the same moment | `dev@acme.test was changed by someone else at the same time.`                                  |

Sample `409` for the last admin:

```json
{
  "error": {
    "code": "conflict",
    "cause": "This is the only active admin in the workspace, so they cannot be deactivated.",
    "fix": "Make another user an admin first, then deactivate them.",
    "requestId": "f7c35e1c-793b-4345-886b-73bc519db9c8"
  }
}
```

## Reactivate a user

`POST /v1/users/{id}/reactivate` lets a deactivated user sign in again: with their existing password and authenticator app, or through SSO. Nothing about their sign-in methods changes. Sessions ended by deactivation stay ended, and a reset link cancelled by deactivation stays cancelled; if they have forgotten their password, [issue a new reset link](#issue-a-password-reset-link).

**Permission:** `users.manage` (admins only)

### Request

```http
POST /v1/users/01970000-0000-7000-8000-00000000a0a3/reactivate
Cookie: sfdh_session=…
```

| Parameter | In   | Type          | Required | Description                                                |
| --------- | ---- | ------------- | -------- | ---------------------------------------------------------- |
| `id`      | path | string (UUID) | Yes      | The user to reactivate. Must be in the caller's workspace. |

No body.

### Response: 200 OK

The updated [user](#user-object), with `status: "active"`.

```json
{
  "id": "01970000-0000-7000-8000-00000000a0a3",
  "email": "dev@acme.test",
  "name": "Dev Developer",
  "role": "developer",
  "status": "active",
  "invitedAt": null,
  "inviteExpiresAt": null,
  "lastLoginAt": "2026-12-13T09:50:46.750Z",
  "hasPassword": false,
  "mfaEnabled": false,
  "projectAccess": "all",
  "projects": [],
  "createdAt": "2026-12-13T09:50:46.750Z"
}
```

### Behaviour

- Reactivating a user who is already `active` changes nothing and returns `200`.
- The user keeps the role they had when deactivated.
- An `invited` user can't be reactivated; send them a new invitation if their link has expired.

### Errors

| Status | `code`            | When                                              | Example `cause`                                                                                |
| ------ | ----------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 400    | `bad_request`     | `id` isn't a UUID                                 | `The request was not valid (must be a user ID).`                                               |
| 401    | `unauthenticated` | Not signed in                                     | `You are not signed in.`                                                                       |
| 403    | `forbidden`       | The caller isn't an admin                         | `Your role (developer) cannot invite, change or deactivate users.`                             |
| 404    | `not_found`       | No such user in the caller's workspace            | `The user was not found.`                                                                      |
| 409    | `conflict`        | The user is still `invited`                       | `jane.doe@acme.test has not accepted their invitation yet, so there is nothing to reactivate.` |
| 409    | `conflict`        | Another admin changed the user at the same moment | `dev@acme.test was changed by someone else at the same time.`                                  |

## Cancel an invitation

`DELETE /v1/users/{id}/invitation` cancels an invitation that hasn't been accepted, for example one sent to the wrong address. The link stops working (opening it shows "This invitation link is not valid"), and the person disappears from the users list. Inviting the same email later works as a brand-new invitation, with a new user ID.

Only `invited` users can be cancelled. Anyone who ever accepted stays in the workspace for good; [deactivate them](#deactivate-a-user) instead. The database enforces this too: the app can delete only rows that are still `invited`.

**Permission:** `users.manage` (admins only)

### Request

```http
DELETE /v1/users/01a26ecf-ea05-7128-b657-7068a29b1d16/invitation
Cookie: sfdh_session=…
```

| Parameter | In   | Type          | Required | Description                                                                               |
| --------- | ---- | ------------- | -------- | ----------------------------------------------------------------------------------------- |
| `id`      | path | string (UUID) | Yes      | The invited user (`user.id` from the invite response). Must be in the caller's workspace. |

No body.

### Response: 204 No Content

No body.

### Behaviour

- An invitation email still waiting in the queue is dropped, not sent.
- The audit log keeps the cancelled invitation's email and role (`user.invitation.cancelled`).

### Errors

| Status | `code`            | When                                                   | Example `cause`                                                                   |
| ------ | ----------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| 400    | `bad_request`     | `id` isn't a UUID                                      | `The request was not valid (must be a user ID).`                                  |
| 401    | `unauthenticated` | Not signed in                                          | `You are not signed in.`                                                          |
| 403    | `forbidden`       | The caller isn't an admin                              | `Your role (developer) cannot invite, change or deactivate users.`                |
| 404    | `not_found`       | No such user in the caller's workspace                 | `The invitation was not found.`                                                   |
| 409    | `conflict`        | The user has already accepted (`active` or `disabled`) | `dev@acme.test has already accepted their invitation, so it cannot be cancelled.` |
| 409    | `conflict`        | The invitation was accepted at the same moment         | `jane.doe@acme.test was changed by someone else at the same time.`                |
