# Operator console endpoints

For platform operators (our own staff) only: sign in to the operator console, create workspaces, send a first admin's invitation again, emergency admin recovery, and the operator audit log. **Module:** [Operator console](/modules/operator-console)

## Authentication

Every endpoint except the sign-in steps needs the `sfdh_operator_session` cookie from a completed sign-in (password, then authenticator code). Customer sessions (any role, including admin) and the development `x-sfdh-user-id` header are never accepted here.

| Situation                                         | Response                                                                                             |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| No operator cookie, or a customer session only    | `401 operator_unauthenticated`: "You are not signed in to the operator console."                     |
| Password accepted, code not entered yet           | `401 mfa_required`, except on `POST /v1/operator/auth/mfa/verify` and `/logout`                      |
| 1 hour without a request                          | `401 operator_unauthenticated`: "…signed out of the operator console after 1 hour without activity." |
| 12 hours after sign-in                            | `401 operator_unauthenticated`: "Your operator session has ended…"                                   |
| Operator disabled with `sfdh-db disable-operator` | `401 operator_unauthenticated`: "Your operator account has been disabled."                           |

The cookie is `HttpOnly; Secure; SameSite=Strict`. Browsers send it with `fetch(..., { credentials: 'include' })`. Errors use the [usual shape](/api/errors) with `cause` and `fix`.

## Open a setup link

`POST /v1/operator/auth/setup/check` tells the setup page (`<APP_URL>/operator/setup/<token>`) whose link it is. It changes nothing. Links are printed by `sfdh-db create-operator` and work for 24 hours.

### Request

```http
POST /v1/operator/auth/setup/check
Content-Type: application/json

{ "token": "6xwQSv09AGDA78LycLmMw8CWDcXU0NdJa5XeWnBa0Nw" }
```

| Field   | Type   | Required | Description                                    |
| ------- | ------ | -------- | ---------------------------------------------- |
| `token` | string | Yes      | The part of the link after `/operator/setup/`. |

### Response: 200 OK

```json
{
  "email": "olive@sfdh.local",
  "name": "Olive Operator",
  "expiresAt": "2026-12-14T10:27:14.530Z"
}
```

| Field       | Type               | Description                        |
| ----------- | ------------------ | ---------------------------------- |
| `email`     | string             | The operator the link is for.      |
| `name`      | string \| null     | Their name, if `--name` was given. |
| `expiresAt` | string (date-time) | When the link stops working.       |

**404 `setup_link_invalid`:** expired, replaced by a newer link, already used, or the operator is disabled. Fix: ask another operator to run `sfdh-db create-operator <your email>`.

## Choose a password

`POST /v1/operator/auth/setup` sets the first password and uses up the link. It continues straight into authenticator setup: the response has the QR code data and sets a session cookie that only reaches `mfa/verify` (10 minutes).

### Request

```http
POST /v1/operator/auth/setup
Content-Type: application/json

{ "token": "6xwQSv09AGDA78LycLmMw8CWDcXU0NdJa5XeWnBa0Nw", "password": "a long operator password" }
```

| Field      | Type   | Required | Rules                 | Description              |
| ---------- | ------ | -------- | --------------------- | ------------------------ |
| `token`    | string | Yes      | From the setup link   | As for the check above.  |
| `password` | string | Yes      | 16 to 1024 characters | The operator's password. |

### Response: 200 OK

```http
Set-Cookie: sfdh_operator_session=TLeFQTOH…; Path=/; HttpOnly; Max-Age=599; Secure; SameSite=Strict
```

```json
{
  "status": "mfa_setup_required",
  "otpauthUrl": "otpauth://totp/SFDH%20Operator%20Console%3Aolive%40sfdh.local?secret=WTUNWCNRWNVBIHCOO5BKN2J4MAS46V7L&issuer=SFDH+Operator+Console&algorithm=SHA1&digits=6&period=30",
  "secret": "WTUNWCNRWNVBIHCOO5BKN2J4MAS46V7L"
}
```

| Field        | Type   | Description                                                  |
| ------------ | ------ | ------------------------------------------------------------ |
| `status`     | string | `mfa_setup_required`: show the QR code, then ask for a code. |
| `otpauthUrl` | string | Render as a QR code for the authenticator app.               |
| `secret`     | string | The same secret in base32, for typing in by hand.            |

**404 `setup_link_invalid`** as above. **400** if the password is shorter than 16 characters.

## Sign in

`POST /v1/operator/auth/login` checks the email and password. It is always followed by [the code](#verify-the-authenticator-code).

### Request

```http
POST /v1/operator/auth/login
Content-Type: application/json

{ "email": "olive@sfdh.local", "password": "a long operator password" }
```

| Field      | Type   | Required | Description              |
| ---------- | ------ | -------- | ------------------------ |
| `email`    | string | Yes      | Case doesn't matter.     |
| `password` | string | Yes      | The operator's password. |

### Response: 200 OK

```http
Set-Cookie: sfdh_operator_session=TRqg6q5H…; Path=/; HttpOnly; Max-Age=599; Secure; SameSite=Strict
```

```json
{ "status": "mfa_required" }
```

| Field    | Type   | Description                                                                                                                                 |
| -------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `status` | string | `mfa_required`: ask for the code. `mfa_setup_required` (with `otpauthUrl` and `secret`, as above) if the authenticator was never confirmed. |

**401 `invalid_credentials`:** wrong email or password; an unknown email gets the same answer and takes the same time. **429 `account_locked`:** 10 failed attempts in a row lock the operator out for 15 minutes.

## Verify the authenticator code

`POST /v1/operator/auth/mfa/verify` with the pending cookie from setup or sign-in. Swaps it for a full session (new token) of up to 12 hours, ending after 1 hour without activity.

### Request

```http
POST /v1/operator/auth/mfa/verify
Cookie: sfdh_operator_session=TLeFQTOH…
Content-Type: application/json

{ "code": "408995" }
```

| Field  | Type   | Required | Description                                     |
| ------ | ------ | -------- | ----------------------------------------------- |
| `code` | string | Yes      | The current 6-digit code. Each code works once. |

### Response: 200 OK

```http
Set-Cookie: sfdh_operator_session=F5E2R4xq…; Path=/; HttpOnly; Max-Age=43199; Secure; SameSite=Strict
```

```json
{ "status": "signed_in" }
```

| Field    | Type   | Description         |
| -------- | ------ | ------------------- |
| `status` | string | Always `signed_in`. |

**401 `invalid_mfa_code`:** wrong or reused code; counts toward the lockout. **429 `account_locked`:** the pending session is ended too.

## Sign out

`POST /v1/operator/auth/logout` ends the session and clears the cookie. No body. **204 No Content**:

```http
Set-Cookie: sfdh_operator_session=; Path=/; HttpOnly; Max-Age=0; Secure; SameSite=Strict
```

## The signed-in operator

`GET /v1/operator/me`

### Response: 200 OK

```json
{
  "operator": {
    "id": "01a26ef1-4201-7881-8044-c58100486d21",
    "email": "olive@sfdh.local",
    "name": "Olive Operator"
  },
  "sessionExpiresAt": "2026-12-13T22:27:15.544Z",
  "idleTimeoutMinutes": 60
}
```

| Field                | Type               | Description                                               |
| -------------------- | ------------------ | --------------------------------------------------------- |
| `operator.id`        | string (UUID)      | Operator ID.                                              |
| `operator.email`     | string             | Operator email.                                           |
| `operator.name`      | string \| null     | Operator name.                                            |
| `sessionExpiresAt`   | string (date-time) | The latest the session can last (12 hours after sign-in). |
| `idleTimeoutMinutes` | number             | Minutes without a request before the session ends (60).   |

## Workspace object

The list and the create response describe workspaces this way. Nothing from inside a workspace is ever returned.

```json
{
  "id": "01a26ef1-4621-7beb-8917-8e3bfb767748",
  "name": "Northwind Traders",
  "slug": "northwind",
  "createdAt": "2026-12-13T10:27:15.619Z",
  "userCount": 1,
  "firstAdmin": {
    "email": "olivia@northwind.test",
    "status": "invited",
    "accepted": false,
    "inviteExpiresAt": "2026-12-20T10:27:15.617Z"
  }
}
```

| Field                        | Type                       | Description                                                                              |
| ---------------------------- | -------------------------- | ---------------------------------------------------------------------------------------- |
| `id`                         | string (UUID)              | Workspace ID, for the endpoints below.                                                   |
| `name`                       | string                     | Display name.                                                                            |
| `slug`                       | string                     | Short name used at sign-in.                                                              |
| `createdAt`                  | string (date-time)         | When the workspace was created.                                                          |
| `userCount`                  | number                     | Users of every status, including invited.                                                |
| `firstAdmin`                 | object \| null             | The workspace's earliest admin (the one the console invited). `null` if it has no admin. |
| `firstAdmin.email`           | string                     | Their email.                                                                             |
| `firstAdmin.status`          | string                     | `invited`, `active` or `disabled`.                                                       |
| `firstAdmin.accepted`        | boolean                    | `false` while `status` is `invited`. Offer **Send again** only then.                     |
| `firstAdmin.inviteExpiresAt` | string (date-time) \| null | When their current link expires; `null` once accepted.                                   |

## List workspaces

`GET /v1/operator/workspaces`, newest first. No parameters.

### Response: 200 OK

```json
{
  "workspaces": [
    {
      "id": "01a26ef1-4621-7beb-8917-8e3bfb767748",
      "name": "Northwind Traders",
      "slug": "northwind",
      "createdAt": "2026-12-13T10:27:15.619Z",
      "userCount": 1,
      "firstAdmin": {
        "email": "olivia@northwind.test",
        "status": "invited",
        "accepted": false,
        "inviteExpiresAt": "2026-12-20T10:27:15.617Z"
      }
    },
    {
      "id": "01970000-0000-7000-8000-00000000a000",
      "name": "Acme Corp",
      "slug": "acme",
      "createdAt": "2026-12-12T06:35:58.906Z",
      "userCount": 7,
      "firstAdmin": {
        "email": "admin@acme.test",
        "status": "active",
        "accepted": true,
        "inviteExpiresAt": null
      }
    }
  ]
}
```

| Field        | Type  | Description                             |
| ------------ | ----- | --------------------------------------- |
| `workspaces` | array | [Workspace objects](#workspace-object). |

## Create a workspace

`POST /v1/operator/workspaces` creates the workspace and invites its first admin with role `admin`. The invitation is emailed, and the link is in the response once as a fallback.

### Request

```http
POST /v1/operator/workspaces
Cookie: sfdh_operator_session=F5E2R4xq…
Content-Type: application/json

{ "name": "Northwind Traders", "slug": "northwind", "adminEmail": "olivia@northwind.test" }
```

| Field        | Type   | Required | Rules                                                                                                       | Description                     |
| ------------ | ------ | -------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `name`       | string | Yes      | 1 to 100 characters, trimmed                                                                                | Company name as users see it.   |
| `slug`       | string | Yes      | 3–40 lowercase letters, digits and dashes, starting and ending with a letter or digit; not reserved; unused | Workspace name used at sign-in. |
| `adminEmail` | string | Yes      | A valid email, stored lower-case                                                                            | The first admin.                |

### Response: 201 Created

```json
{
  "workspace": {
    "id": "01a26ef1-4621-7beb-8917-8e3bfb767748",
    "name": "Northwind Traders",
    "slug": "northwind",
    "createdAt": "2026-12-13T10:27:15.619Z",
    "userCount": 1,
    "firstAdmin": {
      "email": "olivia@northwind.test",
      "status": "invited",
      "accepted": false,
      "inviteExpiresAt": "2026-12-20T10:27:15.617Z"
    }
  },
  "invitation": {
    "email": "olivia@northwind.test",
    "inviteUrl": "http://localhost:8080/invite/VTigUSVK9cfIY5qRRy9yPbpBGWGlKKdziHus2MJT5nc",
    "expiresAt": "2026-12-20T10:27:15.617Z",
    "emailDelivery": "queued"
  }
}
```

| Field                      | Type               | Description                                                                                                                        |
| -------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `workspace`                | object             | The new [workspace](#workspace-object).                                                                                            |
| `invitation.email`         | string             | Who was invited.                                                                                                                   |
| `invitation.inviteUrl`     | string             | `<APP_URL>/invite/<token>`. Shown once: only its hash is stored. Pass it on yourself only if the email doesn't arrive.             |
| `invitation.expiresAt`     | string (date-time) | 7 days from now.                                                                                                                   |
| `invitation.emailDelivery` | string             | `queued`: the worker emails it (with retries). `not_queued`: the job queue was down, so no email goes out; send the link yourself. |

### Errors

```json
{
  "error": {
    "code": "slug_invalid",
    "cause": "\"Northwind\" is not a valid workspace slug: it must be 3–40 characters of lowercase letters, digits and dashes, starting and ending with a letter or digit.",
    "fix": "Use the company’s name in lowercase, with dashes instead of spaces, e.g. \"acme-corp\".",
    "requestId": "b3a86bac-1f31-431a-aac2-c0b623cad4ca"
  }
}
```

| Status | `code`          | When                                                                                         |
| ------ | --------------- | -------------------------------------------------------------------------------------------- |
| 400    | `slug_invalid`  | The slug breaks the format rules above.                                                      |
| 400    | `slug_reserved` | The slug is reserved for the product, e.g. `admin`, `api`, `operator`, `www`, `support`.     |
| 409    | `slug_taken`    | Another workspace uses it. The fix suggests a variant and checking the list for a duplicate. |
| 400    | `bad_request`   | A missing field, or an invalid email.                                                        |

## Send the invitation again

`POST /v1/operator/workspaces/{id}/invitation` issues a new link for the first admin and emails it, until they accept. The old link stops working. No body.

### Response: 201 Created

```json
{
  "email": "olivia@northwind.test",
  "inviteUrl": "http://localhost:8080/invite/vDjL-QuOD3KzvKjG_I5IOUbyy-hwhj2BbyTNTJytVqE",
  "expiresAt": "2026-12-20T10:27:15.695Z",
  "emailDelivery": "queued"
}
```

Fields as `invitation` in [Create a workspace](#create-a-workspace).

**409 `conflict`** once accepted:

```json
{
  "error": {
    "code": "conflict",
    "cause": "admin@acme.test has already accepted their invitation to acme.",
    "fix": "Nothing to send. The workspace’s admins invite everyone else from their Users page.",
    "requestId": "7210cb6c-8eb5-4e54-a33c-e21b018dea26"
  }
}
```

**404 `not_found`:** no workspace with that ID.

## List a workspace's admins, for recovery

`GET /v1/operator/workspaces/{id}/recovery/admins` lists the workspace's admins only, so the operator can choose whom to recover. Nobody else is listed.

### Response: 200 OK

```json
{
  "admins": [
    {
      "id": "01970000-0000-7000-8000-00000000a001",
      "email": "admin@acme.test",
      "name": "Ada Admin",
      "status": "active",
      "mfaEnabled": false,
      "lastLoginAt": null
    }
  ]
}
```

| Field                  | Type                       | Description                                                           |
| ---------------------- | -------------------------- | --------------------------------------------------------------------- |
| `admins[].id`          | string (UUID)              | Use as `userId` below.                                                |
| `admins[].email`       | string                     | Admin email.                                                          |
| `admins[].name`        | string \| null             | Admin name.                                                           |
| `admins[].status`      | string                     | `invited`, `active` or `disabled`. Only `active` admins can be reset. |
| `admins[].mfaEnabled`  | boolean                    | Whether they have an authenticator app set up.                        |
| `admins[].lastLoginAt` | string (date-time) \| null | Last successful sign-in.                                              |

## Reset an admin's password and MFA

`POST /v1/operator/workspaces/{id}/recovery/password-reset`: emergency admin recovery for an existing active admin. Clears their authenticator app and recovery codes, and returns a 1-hour password reset link once. Every active admin is emailed about it.

### Request

```http
POST /v1/operator/workspaces/01970000-0000-7000-8000-00000000a000/recovery/password-reset
Cookie: sfdh_operator_session=F5E2R4xq…
Content-Type: application/json

{
  "userId": "01970000-0000-7000-8000-00000000a001",
  "confirmation": "Support ticket SUP-1042; called back Acme’s CTO on the number in the contract"
}
```

| Field          | Type          | Required | Rules                 | Description                                                                                                                  |
| -------------- | ------------- | -------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `userId`       | string (UUID) | Yes      | An active admin       | From [the admin list](#list-a-workspace-s-admins-for-recovery).                                                              |
| `confirmation` | string        | Yes      | 10 to 1000 characters | How you confirmed the request is genuine. Stored in both audit logs and shown to the workspace's admins in the notice email. |

### Response: 201 Created

```json
{
  "admin": {
    "id": "01970000-0000-7000-8000-00000000a001",
    "email": "admin@acme.test"
  },
  "resetUrl": "http://localhost:8080/reset-password/26cdt2iIK6GkuyNP09RajmQL_09olHG-o-tVMEfBPws",
  "expiresAt": "2026-12-13T11:27:15.830Z",
  "adminsNotified": 1,
  "noticeDelivery": "queued"
}
```

| Field            | Type               | Description                                                                                                                                                                                                         |
| ---------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin.id`       | string (UUID)      | The admin.                                                                                                                                                                                                          |
| `admin.email`    | string             | Their email.                                                                                                                                                                                                        |
| `resetUrl`       | string             | `<APP_URL>/reset-password/<token>`. Shown once. Give it to the admin only, over the channel you confirmed. No code is needed: their MFA was cleared, and they set up a new authenticator app at their next sign-in. |
| `expiresAt`      | string (date-time) | 1 hour from now.                                                                                                                                                                                                    |
| `adminsNotified` | number             | Active admins who will get the recovery notice email (including this one).                                                                                                                                          |
| `noticeDelivery` | string             | `queued` or `not_queued` (the job queue was down; tell the company's contact yourself).                                                                                                                             |

### Errors

```json
{
  "error": {
    "code": "bad_request",
    "cause": "The request was not valid (confirmation: must say how you confirmed the request (at least 10 characters), e.g. a support ticket number).",
    "fix": "Correct the fields listed and try again.",
    "requestId": "2f02968c-e23f-4c97-a3a8-98d75cfb47c2"
  }
}
```

| Status | `code`        | When                                                                                                                 |
| ------ | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| 400    | `bad_request` | `confirmation` missing or shorter than 10 characters; `userId` not a UUID.                                           |
| 404    | `not_found`   | No such workspace, or the user isn't an admin of it. Emergency recovery only reaches admins.                         |
| 409    | `conflict`    | The admin is `invited` (send the invitation again) or `disabled` (invite a replacement; operators can't reactivate). |

## Invite a replacement admin

`POST /v1/operator/workspaces/{id}/recovery/admin-invitation`: emergency admin recovery by inviting a new admin. The invitation is emailed and the link returned once. Every active admin is emailed about it.

### Request

```http
POST /v1/operator/workspaces/01970000-0000-7000-8000-00000000a000/recovery/admin-invitation
Cookie: sfdh_operator_session=F5E2R4xq…
Content-Type: application/json

{
  "email": "new.admin@acme.test",
  "confirmation": "Support ticket SUP-1042; called back Acme’s CTO on the number in the contract"
}
```

| Field          | Type   | Required | Rules                                                                   | Description                                                      |
| -------------- | ------ | -------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `email`        | string | Yes      | Not a member of the workspace, unless their open invitation is as admin | The replacement admin. Stored lower-case.                        |
| `confirmation` | string | Yes      | 10 to 1000 characters                                                   | As for [the password reset](#reset-an-admin-s-password-and-mfa). |

### Response: 201 Created

```json
{
  "invitation": {
    "email": "new.admin@acme.test",
    "inviteUrl": "http://localhost:8080/invite/lWEkJvqFBn9Xxt8oMKQr3qPWaq_vEWFEbzKbU1p6AuM",
    "expiresAt": "2026-12-20T10:27:15.894Z",
    "emailDelivery": "queued"
  },
  "adminsNotified": 1,
  "noticeDelivery": "queued"
}
```

| Field            | Type   | Description                                           |
| ---------------- | ------ | ----------------------------------------------------- |
| `invitation`     | object | As in [Create a workspace](#create-a-workspace).      |
| `adminsNotified` | number | Active admins who will get the recovery notice email. |
| `noticeDelivery` | string | `queued` or `not_queued`.                             |

### Errors

**409 `conflict`** when the email already belongs to someone in the workspace. Operators can't change an existing member's role or status:

```json
{
  "error": {
    "code": "conflict",
    "cause": "dev@acme.test is already a member of this workspace (active, developer).",
    "fix": "Operators cannot change an existing member’s role or status. Invite a different email as the replacement admin.",
    "requestId": "c71e3747-a402-427f-b87f-5c492b266a4f"
  }
}
```

For an active admin the fix is "Reset their password and MFA instead." **400** and **404** as for the password reset.

## Operator audit log

`GET /v1/operator/audit-events`: what operators did, newest first. Actions are listed in [Operator console](/modules/operator-console#operator-audit-log).

### Request

```http
GET /v1/operator/audit-events?limit=2
Cookie: sfdh_operator_session=F5E2R4xq…
```

| Parameter | Type          | Required | Description                                                     |
| --------- | ------------- | -------- | --------------------------------------------------------------- |
| `limit`   | number        | No       | 1 to 200, default 50.                                           |
| `cursor`  | string (UUID) | No       | `nextCursor` from the previous page, for the next (older) page. |

### Response: 200 OK

```json
{
  "events": [
    {
      "id": "01a26ef1-4747-7255-9c81-c36512377bf7",
      "occurredAt": "2026-12-13T10:27:15.896Z",
      "action": "workspace.admin_recovery.admin_invited",
      "label": "Emergency recovery: invited a replacement admin",
      "operator": {
        "id": "01a26ef1-4201-7881-8044-c58100486d21",
        "email": "olive@sfdh.local"
      },
      "target": {
        "type": "tenant",
        "id": "01970000-0000-7000-8000-00000000a000",
        "label": "acme"
      },
      "metadata": {
        "admin": "new.admin@acme.test",
        "confirmation": "Support ticket SUP-1042; called back Acme’s CTO on the number in the contract",
        "inviteExpiresAt": "2026-12-20T10:27:15.894Z",
        "workspaceAuditEventId": "01a26ef1-4744-75a4-926b-7df8d82242f1"
      },
      "ip": "127.0.0.1",
      "userAgent": "node",
      "requestId": "3701eee5-c0e3-455a-908b-94e82d1b2bd2"
    }
  ],
  "nextCursor": "01a26ef1-4704-7170-9f40-e2d1dfc99d5b"
}
```

| Field                                   | Type               | Description                                                                                          |
| --------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| `events[].id`                           | string (UUID)      | Event ID.                                                                                            |
| `events[].occurredAt`                   | string (date-time) | Set by the database clock.                                                                           |
| `events[].action`                       | string             | From the catalogue (`OPERATOR_AUDIT_ACTIONS` in `@sfdh/types`).                                      |
| `events[].label`                        | string             | Readable label for the action.                                                                       |
| `events[].operator.id`                  | string \| null     | The operator; `null` for failed sign-ins by an unknown email and for `sfdh-db` commands.             |
| `events[].operator.email`               | string \| null     | Snapshot of their email, or the email typed at a failed sign-in.                                     |
| `events[].target`                       | object \| null     | `type` (`tenant` or `operator`), `id` and `label` (a workspace slug or an operator email).           |
| `events[].metadata`                     | object \| null     | Details: the admin concerned, the confirmation note, the workspace audit event ID, a failure reason. |
| `events[].ip`, `userAgent`, `requestId` | string \| null     | Where the request came from.                                                                         |
| `nextCursor`                            | string \| null     | Pass as `cursor` for older events; `null` on the last page.                                          |
