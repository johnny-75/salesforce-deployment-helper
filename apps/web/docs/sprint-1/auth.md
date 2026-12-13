# Sign-in endpoints

Email + MFA sign-in, sign-out, accepting invitations, password reset and single sign-on. **Module:** [Sign-in, MFA and SSO](/modules/sign-in)

All endpoints on this page are public (no session needed), except `POST /v1/auth/mfa/verify`, which needs the session from `POST /v1/auth/login`, and `POST /v1/auth/mfa/recovery-codes`, which needs a signed-in session. Browsers must send requests with `credentials: 'include'`.

## The session cookie

Endpoints that sign someone in set this cookie:

```http
Set-Cookie: sfdh_session=0Eog-5rGXcJrnNqaTlYVQjexoavkBB0EoJGwWN2javg; Path=/; HttpOnly; Max-Age=599; Secure; SameSite=Lax
```

| Attribute  | Value                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name       | `sfdh_session`                                                                                                                                                      |
| Value      | Opaque random token. Not readable by JavaScript (`HttpOnly`).                                                                                                       |
| `Max-Age`  | 600 seconds for a session still waiting for its MFA code; 7 days (`SESSION_MAX_AGE_HOURS`) once signed in. The server also ends it after 12 hours without activity. |
| `Secure`   | Always, unless `SESSION_COOKIE_SECURE=false`                                                                                                                        |
| `SameSite` | `Lax`                                                                                                                                                               |

## Sign in with email and password

`POST /v1/auth/login` is step 1 of email sign-in. It always needs step 2, [`POST /v1/auth/mfa/verify`](#verify-the-mfa-code).

### Request

```http
POST /v1/auth/login
Content-Type: application/json

{
  "email": "dev@acme.test",
  "password": "local-demo-password"
}
```

| Field       | Type   | Required | Rules                                 | Description                                                                                              |
| ----------- | ------ | -------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `email`     | string | Yes      | Valid email. Trimmed and lower-cased. | The user's email.                                                                                        |
| `password`  | string | Yes      | 1–1024 characters                     | The user's password.                                                                                     |
| `workspace` | string | No       | Workspace slug, e.g. `acme`           | Only needed when the same email and password work in more than one workspace (`409 workspace_required`). |

### Response: 200 OK (first sign-in: set up MFA)

Sets a session cookie that only works for `POST /v1/auth/mfa/verify`, for 10 minutes.

```json
{
  "status": "mfa_setup_required",
  "otpauthUrl": "otpauth://totp/Salesforce%20Deployment%20Helper%3Adev%40acme.test?secret=I6RVCLZJBVKTLCXFN4NJVVLPH7VLIK4U&issuer=Salesforce+Deployment+Helper&algorithm=SHA1&digits=6&period=30",
  "secret": "I6RVCLZJBVKTLCXFN4NJVVLPH7VLIK4U"
}
```

### Response: 200 OK (MFA already set up)

```json
{ "status": "mfa_required" }
```

| Field        | Type   | Description                                                                                                                                        |
| ------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`     | string | `mfa_setup_required`: show the QR code, then ask for a code. `mfa_required`: ask for a code.                                                       |
| `otpauthUrl` | string | Only with `mfa_setup_required`. Render as a QR code for the authenticator app.                                                                     |
| `secret`     | string | Only with `mfa_setup_required`. The same secret (base32), for typing in by hand. A new one is issued at each sign-in until enrolment is confirmed. |

### Errors

| Status | `code`                | When                                                                                 | `cause`                                                                      |
| ------ | --------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 400    | `bad_request`         | Missing or invalid fields                                                            | `The request was not valid (email: must be a valid email address).`          |
| 401    | `invalid_credentials` | Wrong password, unknown email, or a user without a password (SSO-only or not active) | `The email or password is not correct.`                                      |
| 403    | `sso_required`        | The workspace enforces SSO and the user isn't an admin                               | `Your workspace requires single sign-on.`                                    |
| 403    | `forbidden`           | The browser's `Origin` isn't allowed                                                 | `Requests from https://evil.example are not allowed.`                        |
| 409    | `workspace_required`  | The email and password match users in several workspaces                             | `This email and password belong to more than one workspace.`                 |
| 429    | `account_locked`      | 10 failed attempts in a row; locked for 15 minutes                                   | `Too many failed sign-in attempts, so the account is locked for 15 minutes.` |

```json
{
  "error": {
    "code": "invalid_credentials",
    "cause": "The email or password is not correct.",
    "fix": "Check them and try again. If your workspace uses single sign-on, choose \"Sign in with SSO\".",
    "requestId": "d8d8252e-486d-49db-8ba9-e1f8b8c899c5"
  }
}
```

## Verify the MFA code

`POST /v1/auth/mfa/verify` is step 2 of email sign-in. Send either the code from the authenticator app or one of the user's [recovery codes](/modules/sign-in#recovery-codes). The first successful authenticator code confirms MFA enrolment and returns the user's 10 recovery codes, once.

**Authentication:** the session cookie from `POST /v1/auth/login`.

### Request: authenticator code

```http
POST /v1/auth/mfa/verify
Content-Type: application/json
Cookie: sfdh_session=0Eog-5rGXcJrnNqaTlYVQjexoavkBB0EoJGwWN2javg

{ "code": "492039" }
```

### Request: recovery code

```http
POST /v1/auth/mfa/verify
Content-Type: application/json
Cookie: sfdh_session=0Eog-5rGXcJrnNqaTlYVQjexoavkBB0EoJGwWN2javg

{ "recoveryCode": "m4kft-ndfz3" }
```

Send exactly one of the two fields.

| Field          | Type   | Required                       | Rules                                                                                   | Description                                                                                                          |
| -------------- | ------ | ------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `code`         | string | One of `code` / `recoveryCode` | 6 digits; one space in the middle is allowed                                            | The current code from the user's authenticator app. Codes 30 seconds either side are accepted; each code works once. |
| `recoveryCode` | string | One of `code` / `recoveryCode` | 10 letters and digits, with or without the dash, any case (`m4kft-ndfz3`, `M4KFTNDFZ3`) | One of the user's unused recovery codes. Each code works once. Only accepted once MFA setup is confirmed.            |

### Response: 200 OK

Ends the MFA-step session and sets a **new** `sfdh_session` cookie for the signed-in session.

Usual sign-in with the authenticator app:

```json
{ "status": "signed_in" }
```

The first sign-in, which confirms MFA setup. Show the codes once, with copy and download buttons, and ask the user to store them safely; they are never shown again:

```json
{
  "status": "signed_in",
  "recoveryCodes": [
    "m4kft-ndfz3",
    "v764b-pwhed",
    "mtmcp-2rvf5",
    "dc3wz-rwzz3",
    "xvzy4-7cxdn",
    "hnydz-s86d7",
    "z7zqd-zyct6",
    "dtd5p-6gtpz",
    "z2cg6-rganx",
    "sq67s-m8rfv"
  ]
}
```

Signed in with a recovery code:

```json
{ "status": "signed_in", "recoveryCodesRemaining": 9 }
```

| Field                    | Type     | Description                                                                                                                                                   |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`                 | string   | Always `signed_in` on success.                                                                                                                                |
| `recoveryCodes`          | string[] | Only when this code confirmed MFA setup. 10 single-use codes, format `xxxxx-xxxxx`. Only their hashes are stored, so this is the only time they can be shown. |
| `recoveryCodesRemaining` | number   | Only when the user signed in with a recovery code. Unused codes left; suggest [generating a new set](#generate-new-recovery-codes) when it gets low.          |

### Errors

| Status | `code`                  | When                                                                 | `cause`                                                                                                 |
| ------ | ----------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 400    | `bad_request`           | `code` isn't 6 digits                                                | `The request was not valid (code: must be the 6-digit code from your authenticator app).`               |
| 400    | `bad_request`           | `recoveryCode` can't be a recovery code (wrong length or characters) | `The request was not valid (recoveryCode: must be a recovery code like abcde-fghjk).`                   |
| 400    | `bad_request`           | Both fields, or neither                                              | `The request was not valid (give either code (from your authenticator app) or recoveryCode, not both).` |
| 401    | `invalid_mfa_code`      | Wrong code, or a code that was already used                          | `The code is not correct or has already been used.`                                                     |
| 401    | `invalid_recovery_code` | Wrong recovery code, one already used, or one from a replaced set    | `The recovery code is not correct or has already been used.`                                            |
| 401    | `unauthenticated`       | No session, or the 10 minutes ran out                                | `You are not signed in.`                                                                                |
| 409    | `conflict`              | The session has already passed MFA                                   | `You have already entered your code for this sign-in.`                                                  |
| 429    | `account_locked`        | Too many failed attempts; the MFA-step session is also ended         | `Too many failed sign-in attempts, so the account is locked for 15 minutes.`                            |

Wrong authenticator codes and wrong recovery codes both count toward the lockout (10 in a row, 15 minutes).

```json
{
  "error": {
    "code": "invalid_recovery_code",
    "cause": "The recovery code is not correct or has already been used.",
    "fix": "Check it against the codes you saved; each one works only once. If you have none left, ask an admin in your workspace to reset your MFA.",
    "requestId": "d113b51a-4f53-418a-b143-2206e86458bb"
  }
}
```

## Generate new recovery codes

`POST /v1/auth/mfa/recovery-codes` replaces the signed-in user's recovery codes with a new set of 10. Every earlier code, used or not, stops working. The user confirms with their password and a current authenticator code.

**Authentication:** a signed-in session (not one still at the MFA step). Only for users who sign in with email, password and an authenticator app.

### Request

```http
POST /v1/auth/mfa/recovery-codes
Content-Type: application/json
Cookie: sfdh_session=…

{
  "password": "local-demo-password",
  "code": "492039"
}
```

| Field      | Type   | Required | Rules                                        | Description                                                                                             |
| ---------- | ------ | -------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `password` | string | Yes      | 1–1024 characters                            | The user's current password.                                                                            |
| `code`     | string | Yes      | 6 digits; one space in the middle is allowed | The current code from the authenticator app. A recovery code isn't accepted here. Each code works once. |

### Response: 201 Created

```json
{
  "recoveryCodes": [
    "fvcut-wv2xj",
    "t5xyp-v5b93",
    "gzhk7-5bemq",
    "kf87n-c3h5t",
    "4um54-e9y47",
    "rxhf4-yxh3a",
    "dhg6c-xpq8c",
    "tj8kv-6n6uu",
    "9gg2d-6y6gx",
    "y8ed2-7wf8b"
  ]
}
```

| Field           | Type     | Description                                                                           |
| --------------- | -------- | ------------------------------------------------------------------------------------- |
| `recoveryCodes` | string[] | The new set: 10 single-use codes, format `xxxxx-xxxxx`. Shown this once, never again. |

### Errors

| Status | `code`                    | When                                                                                      | `cause`                                                                                                              |
| ------ | ------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 400    | `bad_request`             | Missing field, or `code` isn't 6 digits                                                   | `The request was not valid (code: must be the 6-digit code from your authenticator app).`                            |
| 401    | `unauthenticated`         | Not signed in                                                                             | `You are not signed in.`                                                                                             |
| 401    | `mfa_required`            | The session hasn't passed the MFA step                                                    | —                                                                                                                    |
| 403    | `reauthentication_failed` | Wrong password, or a wrong or already-used authenticator code. Counts toward the lockout. | `The password or authenticator code is not correct, so no new recovery codes were made.`                             |
| 409    | `conflict`                | The user signs in through SSO only (no password or authenticator app)                     | `Recovery codes are only for email and password sign-in with an authenticator app, which this account does not use.` |
| 429    | `account_locked`          | The account is locked, or this attempt was the 10th failure in a row                      | `Too many failed sign-in attempts, so the account is locked for 15 minutes.`                                         |

```json
{
  "error": {
    "code": "reauthentication_failed",
    "cause": "The password or authenticator code is not correct, so no new recovery codes were made.",
    "fix": "Enter your current password and the current 6-digit code from your authenticator app. After 10 wrong attempts the account locks for 15 minutes.",
    "requestId": "9d73b769-e04d-470d-a878-839fc75b6604"
  }
}
```

## Sign out

`POST /v1/auth/logout` ends the current session and clears the cookie. Safe to call when already signed out.

### Request

```http
POST /v1/auth/logout
Cookie: sfdh_session=0Eog-5rGXcJrnNqaTlYVQjexoavkBB0EoJGwWN2javg
```

No body.

### Response: 204 No Content

```http
HTTP/1.1 204 No Content
set-cookie: sfdh_session=; Path=/; HttpOnly; Max-Age=0; Secure; SameSite=Lax
```

Any later request with the old cookie gets:

```json
{
  "error": {
    "code": "unauthenticated",
    "cause": "You were signed out, either by you or by an admin in your workspace.",
    "fix": "Sign in and try again.",
    "requestId": "9d0a5d74-8e5a-4fc9-90b3-c5b1d8628de7"
  }
}
```

## Accept an invitation

`POST /v1/auth/invitations/accept` activates an invited user from the token in their invitation link (`<APP_URL>/invite/<token>`).

- **With a password:** the user becomes `active` and goes straight to MFA enrolment (same response and cookie as `POST /v1/auth/login`).
- **Without a password:** only allowed when the workspace has SSO. The user becomes `active` and signs in through SSO. (A user can also skip this endpoint: signing in through the workspace's IdP accepts the invitation automatically.)

### Request

```http
POST /v1/auth/invitations/accept
Content-Type: application/json

{
  "token": "6fpzDGbEoD_o9Ngdhq7tuKf08PZk7wjbe0x1hfe2bg4",
  "name": "Jane Doe",
  "password": "a long passphrase"
}
```

| Field      | Type   | Required                      | Rules                   | Description                                                                      |
| ---------- | ------ | ----------------------------- | ----------------------- | -------------------------------------------------------------------------------- |
| `token`    | string | Yes                           | From the invitation URL | The part after `/invite/`.                                                       |
| `name`     | string | No                            | 1–200 characters        | Display name. Leave out to keep it empty.                                        |
| `password` | string | Unless the workspace uses SSO | 12–1024 characters      | The password for email sign-in. Not allowed for non-admins when SSO is enforced. |

### Response: 200 OK (with a password)

```json
{
  "status": "mfa_setup_required",
  "otpauthUrl": "otpauth://totp/Salesforce%20Deployment%20Helper%3Ajane.doe%40acme.test?secret=…",
  "secret": "…"
}
```

The fields are the same as for [`POST /v1/auth/login`](#sign-in-with-email-and-password).

### Response: 200 OK (SSO, no password)

```json
{
  "status": "accepted",
  "workspace": "acme",
  "ssoStartUrl": "https://staging.felizen.com/api/v1/auth/sso/start?workspace=acme"
}
```

| Field         | Type   | Description                                       |
| ------------- | ------ | ------------------------------------------------- |
| `status`      | string | `accepted`                                        |
| `workspace`   | string | The workspace slug.                               |
| `ssoStartUrl` | string | Navigate the browser here to sign in through SSO. |

### Errors

| Status | `code`               | When                                                                          | `cause`                                                                                         |
| ------ | -------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 400    | `bad_request`        | Password shorter than 12 characters, or missing when the workspace has no SSO | `A password is required because your workspace does not use single sign-on.`                    |
| 403    | `sso_required`       | A password was given, SSO is enforced and the user isn't an admin             | `Your workspace requires single sign-on.`                                                       |
| 404    | `invitation_invalid` | Unknown, expired, cancelled or already used token                             | `This invitation link is not valid. It may have expired, been cancelled, or already been used.` |

## Open a password reset link

`POST /v1/auth/password-reset/check` tells the reset page (`<APP_URL>/reset-password/<token>`) whether the link still works, who it is for, and whether to ask for an MFA code. It changes nothing. Admins issue links with [`POST /v1/users/{id}/password-reset`](/api/users#issue-a-password-reset-link).

The token is sent in the body, not the URL, so it doesn't end up in access logs.

### Request

```http
POST /v1/auth/password-reset/check
Content-Type: application/json

{ "token": "mW3fLm5NLBur6YgIVAxOyeth_sG83Gwaxm0nrs2sGGY" }
```

| Field   | Type   | Required | Rules              | Description                        |
| ------- | ------ | -------- | ------------------ | ---------------------------------- |
| `token` | string | Yes      | From the reset URL | The part after `/reset-password/`. |

### Response: 200 OK

```json
{
  "email": "dev@acme.test",
  "workspace": { "name": "Acme Corp", "slug": "acme" },
  "mfaRequired": true,
  "recoveryCodesAvailable": true,
  "expiresAt": "2026-12-13T03:04:37.711Z"
}
```

| Field                    | Type              | Description                                                                                                                                                                         |
| ------------------------ | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `email`                  | string            | The account whose password will change. Show it so the user can check it.                                                                                                           |
| `workspace.name`         | string            | The workspace's display name.                                                                                                                                                       |
| `workspace.slug`         | string            | The workspace slug.                                                                                                                                                                 |
| `mfaRequired`            | boolean           | Show a field for the 6-digit code from the authenticator app.                                                                                                                       |
| `recoveryCodesAvailable` | boolean           | The user has unused [recovery codes](/modules/sign-in#recovery-codes): offer "Use a recovery code" instead of the authenticator code. Always `false` when `mfaRequired` is `false`. |
| `expiresAt`              | string (ISO 8601) | When the link stops working.                                                                                                                                                        |

### Errors

| Status | `code`                   | When                                                                                       | `cause`                                                                                                            |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| 403    | `sso_required`           | The workspace started enforcing SSO after the link was issued, and the user isn't an admin | `Your workspace requires single sign-on, so you sign in through your identity provider and have no password here.` |
| 404    | `password_reset_invalid` | Unknown, expired, already used or replaced link, or the account is no longer active        | `This password reset link is not valid. It has expired, has already been used, or was replaced by a newer link.`   |

The `fix` for `password_reset_invalid` is `Ask an admin in your workspace for a new link.`

## Set a new password from a reset link

`POST /v1/auth/password-reset/complete` sets the new password. On success:

- the link stops working;
- the account's lockout and failed-attempt count are cleared;
- every session of the user is ended, in every browser;
- an `auth.password_reset.completed` [audit event](/modules/audit-log#what-is-recorded) is written.

When the user has an authenticator app, they confirm it's them with either a current authenticator `code` or one of their `recoveryCode`s. A recovery code used here is spent, as at sign-in, and an `auth.mfa.recovery_code.used` audit event is written. If the request fails (wrong code, expired link), the recovery code isn't spent.

It doesn't sign the user in and sets no cookie. Send them to the login page (prefill `email` and `workspace`) to sign in with the new password and their MFA code.

### Request

```http
POST /v1/auth/password-reset/complete
Content-Type: application/json

{
  "token": "mW3fLm5NLBur6YgIVAxOyeth_sG83Gwaxm0nrs2sGGY",
  "password": "a brand new passphrase 42",
  "code": "123456"
}
```

Or, with a recovery code:

```json
{
  "token": "mW3fLm5NLBur6YgIVAxOyeth_sG83Gwaxm0nrs2sGGY",
  "password": "a brand new passphrase 42",
  "recoveryCode": "m4kft-ndfz3"
}
```

| Field          | Type   | Required                                             | Rules                                                     | Description                                                                                                |
| -------------- | ------ | ---------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `token`        | string | Yes                                                  | From the reset URL                                        | The part after `/reset-password/`.                                                                         |
| `password`     | string | Yes                                                  | 12–1024 characters                                        | The new password. Same rules as when accepting an invitation.                                              |
| `code`         | string | When `mfaRequired` is `true`, this or `recoveryCode` | 6 digits, an optional space in the middle                 | The current code from the user's authenticator app. Each code works once, as at sign-in.                   |
| `recoveryCode` | string | When `mfaRequired` is `true`, this or `code`         | 10 letters and digits, with or without the dash, any case | One of the user's unused recovery codes. Spent on success. Ignored for users without an authenticator app. |

### Response: 200 OK

```json
{ "status": "password_changed", "email": "dev@acme.test", "workspace": "acme" }
```

| Field       | Type   | Description                                    |
| ----------- | ------ | ---------------------------------------------- |
| `status`    | string | `password_changed`                             |
| `email`     | string | The account, to prefill the login form.        |
| `workspace` | string | The workspace slug, to prefill the login form. |

### Errors

| Status | `code`                     | When                                                                                                                            | `cause`                                                                                                            |
| ------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 400    | `bad_request`              | Password shorter than 12 characters, the code isn't 6 digits, the recovery code can't be one, or both `code` and `recoveryCode` | `The request was not valid (password: must be at least 12 characters).`                                            |
| 400    | `mfa_code_required`        | The user has an authenticator app and both `code` and `recoveryCode` are missing                                                | `A code from your authenticator app, or one of your recovery codes, is needed to confirm it is you.`               |
| 401    | `invalid_mfa_code`         | Wrong or already-used code. The link keeps working.                                                                             | `The code is not correct or has already been used.`                                                                |
| 401    | `invalid_recovery_code`    | Wrong, already-used or replaced recovery code. The link keeps working.                                                          | `The recovery code is not correct or has already been used.`                                                       |
| 403    | `sso_required`             | As for [opening the link](#open-a-password-reset-link)                                                                          | `Your workspace requires single sign-on, so you sign in through your identity provider and have no password here.` |
| 404    | `password_reset_invalid`   | As for [opening the link](#open-a-password-reset-link)                                                                          | `This password reset link is not valid. It has expired, has already been used, or was replaced by a newer link.`   |
| 410    | `password_reset_cancelled` | The 5th wrong code (authenticator or recovery) on this link. The link is cancelled, so codes can't be guessed.                  | `A wrong code was entered 5 times, so this password reset link no longer works.`                                   |

Wrong codes (authenticator or recovery) on a reset link don't count towards the sign-in lockout; the link has its own limit of 5.

## Find out whether an email uses SSO

`POST /v1/auth/sso/discover` tells the login page whether to offer "Sign in with SSO" for an email.

### Request

```http
POST /v1/auth/sso/discover
Content-Type: application/json

{ "email": "jane@acme.com" }
```

| Field   | Type   | Required | Description               |
| ------- | ------ | -------- | ------------------------- |
| `email` | string | Yes      | The email the user typed. |

### Response: 200 OK

```json
{
  "sso": true,
  "enforced": false,
  "startUrl": "http://localhost:3000/v1/auth/sso/start?email=jane%40acme.com"
}
```

| Field      | Type           | Description                                                                                                                                |
| ---------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `sso`      | boolean        | `true` when the email's domain is a **verified** domain of an enabled SSO connection. Pending domains answer `false`.                      |
| `enforced` | boolean        | `true` when that connection has password sign-in turned off for non-admins.                                                                |
| `startUrl` | string \| null | Navigate the browser here (full page, not `fetch`) to sign in. Add `&returnTo=/path` to come back to a page. `null` when `sso` is `false`. |

The response only depends on the domain, never on whether the email is a user, so it reveals nothing about accounts.

## Start SSO sign-in

`GET /v1/auth/sso/start` is a browser navigation. It redirects to the identity provider.

### Request

```http
GET /v1/auth/sso/start?email=jane%40acme.co.uk&returnTo=%2Freleases
```

| Parameter   | In    | Required       | Description                                                                                                  |
| ----------- | ----- | -------------- | ------------------------------------------------------------------------------------------------------------ |
| `email`     | query | One of the two | Picks the connection by email domain, and is passed to the IdP as a login hint (OIDC).                       |
| `workspace` | query | One of the two | Picks the workspace's first enabled connection, by workspace slug.                                           |
| `returnTo`  | query | No             | A path in the web app to land on afterwards, e.g. `/releases`. Anything that isn't a plain path becomes `/`. |

### Response: 302 Found

```http
HTTP/1.1 302 Found
location: https://login.microsoftonline.com/0f1e2d3c/saml2?SAMLRequest=rZJbT…&RelayState=14cac89a-bd9d-4901-b54c-5f456a062dcb
set-cookie: sfdh_sso_flow=rQ_tO2Q9zLMubZJtAq6U-RcrGZ4kI67K0h4QFSlf1BI; Path=/; HttpOnly; Max-Age=600; Secure; SameSite=None
```

The `sfdh_sso_flow` cookie ties the sign-in to this browser for 10 minutes. If no connection matches, the redirect goes to the login page with `error=sso_not_configured`.

## SSO callbacks

These are called by the identity provider through the browser, never by the web app.

| Endpoint                                        | Protocol | Register in the IdP as                          |
| ----------------------------------------------- | -------- | ----------------------------------------------- |
| `GET /v1/auth/sso/oidc/callback`                | OIDC     | Redirect URI (same for every OIDC connection)   |
| `POST /v1/auth/sso/saml/{connectionId}/acs`     | SAML     | Assertion consumer service (ACS) URL, HTTP-POST |
| `GET /v1/auth/sso/saml/{connectionId}/metadata` | SAML     | SP entity ID, and metadata URL to import        |

On success, the callbacks set the `sfdh_session` cookie, clear `sfdh_sso_flow` and redirect (`302`) to `<APP_URL><returnTo>`. On failure they redirect to the login page:

```http
HTTP/1.1 302 Found
location: https://staging.felizen.com/login?error=sso_not_configured&cause=Single+sign-on+is+not+set+up+for+this+email+domain+or+workspace.&fix=Sign+in+with+your+email+and+password%2C+or+ask+an+admin+in+your+workspace+to+set+up+SSO.
```

| Query parameter | Description                                  |
| --------------- | -------------------------------------------- |
| `error`         | Machine-readable code, from the table below. |
| `cause`         | What went wrong, in plain language. Show it. |
| `fix`           | What the user can do next. Show it.          |

### SSO error codes

| `error`                | When                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `sso_not_configured`   | No enabled connection for the email domain or workspace.                                       |
| `sso_flow_invalid`     | The sign-in expired (10 minutes), was already used, or was started in another browser.         |
| `sso_idp_error`        | The IdP returned an error (for example, the user isn't assigned to the app).                   |
| `sso_idp_unreachable`  | OIDC discovery failed: wrong issuer URL or the IdP is down.                                    |
| `sso_response_invalid` | The IdP's response failed verification (signature, audience, request ID, PKCE, client secret). |
| `sso_email_missing`    | The IdP sent no (verified) email.                                                              |
| `sso_user_not_found`   | The email isn't a member of the connection's workspace. An admin must invite them first.       |
| `account_disabled`     | The user has been deactivated by an admin.                                                     |

### SAML service provider metadata

`GET /v1/auth/sso/saml/{connectionId}/metadata` returns the XML to import into the IdP (`Content-Type: application/samlmetadata+xml`). Returns `404 not_found` for unknown or OIDC connections.

```xml
<?xml version="1.0"?>
<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="http://localhost:3000/v1/auth/sso/saml/cc430dd6-7818-4087-aa0d-89f82f05fd36/metadata" ID="_Xb5…">
  <SPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol" AuthnRequestsSigned="false" WantAssertionsSigned="true">
    <NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</NameIDFormat>
    <AssertionConsumerService index="1" isDefault="true" Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="http://localhost:3000/v1/auth/sso/saml/cc430dd6-7818-4087-aa0d-89f82f05fd36/acs"/>
  </SPSSODescriptor>
</EntityDescriptor>
```
