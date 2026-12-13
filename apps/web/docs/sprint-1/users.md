# Users endpoints

List the people in a workspace, invite new people, change roles, sign people out, reset their MFA and issue password reset links. **Module:** [Users](/modules/users)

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
  "createdAt": "2026-12-12T07:33:30.329Z"
}
```

| Field             | Type                       | Description                                                                                                                             |
| ----------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | string (UUID)              | User ID. Use it in `PATCH /v1/users/{id}`.                                                                                              |
| `email`           | string                     | Lower-case email. Unique within the workspace.                                                                                          |
| `name`            | string \| null             | Display name. `null` until the user finishes sign-up; show the email instead.                                                           |
| `role`            | string                     | `admin`, `release_manager`, `developer` or `viewer`. See [Roles and permissions](/reference/rbac).                                      |
| `status`          | string                     | `invited` (hasn't accepted yet), `active`, or `disabled`.                                                                               |
| `invitedAt`       | string (date-time) \| null | For invited users: when the user record last changed, which is normally when the latest invitation was sent. `null` for other statuses. |
| `inviteExpiresAt` | string (date-time) \| null | When the latest invitation link expires. Only meaningful while `status` is `invited`.                                                   |
| `lastLoginAt`     | string (date-time) \| null | Last successful sign-in (SSO, or email after the MFA code).                                                                             |
| `hasPassword`     | boolean                    | Whether the user can sign in with email and password. `false` for SSO-only users.                                                       |
| `mfaEnabled`      | boolean                    | Whether the user has finished authenticator-app enrolment.                                                                              |
| `createdAt`       | string (date-time)         | When the user was first added to the workspace.                                                                                         |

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
- **Already active or disabled:** returns `409 conflict`. No email.
- **Member of another workspace:** creates a separate user in this workspace. The other workspace isn't affected or revealed.
- **Email can't be queued, or finally fails to send:** the invitation still stands. A final failure is written to the [audit log](/modules/audit-log#what-is-recorded) as `user.invitation.email_failed`.

### Errors

| Status | `code`            | When                                              | Example `cause`                                                                                                                     |
| ------ | ----------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `bad_request`     | Missing or invalid `email` or `role`              | `The request was not valid (email: must be a valid email address; role: must be one of admin, release_manager, developer, viewer).` |
| 401    | `unauthenticated` | Not signed in                                     | `You are not signed in.`                                                                                                            |
| 403    | `forbidden`       | The caller isn't an admin                         | `Your role (viewer) cannot invite users or change roles.`                                                                           |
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
  "createdAt": "2026-12-12T06:35:58.906Z"
}
```

### Behaviour

- Setting the role the user already has changes nothing and returns `200`.
- Admins can change their own role, unless they are the last active admin.
- Changing an invited user's role also changes the role they get when they accept.

### Errors

| Status | `code`            | When                                       | Example `cause`                                                                |
| ------ | ----------------- | ------------------------------------------ | ------------------------------------------------------------------------------ |
| 400    | `bad_request`     | `id` isn't a UUID, or `role` is invalid    | `The request was not valid (must be a user ID).`                               |
| 401    | `unauthenticated` | Not signed in                              | `You are not signed in.`                                                       |
| 403    | `forbidden`       | The caller isn't an admin                  | `Your role (viewer) cannot invite users or change roles.`                      |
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

Admins can sign themselves out this way too. To stop someone signing back in, they must also be disabled (not built yet) or removed from the IdP.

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

| Status | `code`         | When                                                        | Example `cause`                                                                                                              |
| ------ | -------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 400    | `bad_request`  | `id` isn't a UUID                                           | `The request was not valid (must be a user ID).`                                                                             |
| 403    | `forbidden`    | The caller isn't an admin                                   | `Your role (developer) cannot invite users or change roles.`                                                                 |
| 403    | `sso_required` | The workspace enforces SSO and the user isn't an admin      | `Your workspace requires single sign-on, so this user signs in through your identity provider and has no password to reset.` |
| 404    | `not_found`    | No such user in the caller's workspace                      | `The user was not found.`                                                                                                    |
| 409    | `conflict`     | The user is `invited` (send a new invitation) or `disabled` | `invited@acme.test is invited, so their password cannot be reset.`                                                           |
