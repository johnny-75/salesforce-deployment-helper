# API conventions

These rules apply to every endpoint. Each endpoint's page has sample requests and responses and a description of every field.

## Base URLs

| Environment | Base URL                          |
| ----------- | --------------------------------- |
| Local       | `http://localhost:3000`           |
| Staging     | `https://staging.felizen.com/api` |

Product endpoints are versioned under `/v1`, so `GET /v1/me` is `https://staging.felizen.com/api/v1/me` on staging. The health check `GET /health` isn't versioned.

## Authentication

| Client            | How to authenticate                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Web app (browser) | The `sfdh_session` cookie, set by [SSO or email + MFA sign-in](/api/auth). Send requests with `credentials: 'include'`. |
| Local development | Also the `x-sfdh-user-id: <user UUID>` header, when `AUTH_DEV_HEADER=true`. Never on servers.                           |
| CI (coming)       | `Authorization: Bearer <api token>` or a GitHub Actions OIDC exchange                                                   |

State-changing browser requests (`POST`, `PATCH`, `DELETE`) must come from the web app's origin; others get `403`. See [Sign-in, MFA and SSO](/modules/sign-in#request-checks).

Every endpoint needs authentication unless its page says otherwise.

## Requests

- Send bodies as JSON with `Content-Type: application/json`.
- IDs are UUIDs.
- Unknown fields in a body are ignored.
- Once idempotent requests are added, every `POST` accepts an `Idempotency-Key` header.

## Responses

- Bodies are JSON.
- Timestamps are ISO 8601 strings in UTC, with milliseconds, for example `2026-12-12T06:35:58.906Z`.
- Fields that can be empty are always present with the value `null`; they are never left out.
- Lists are wrapped in an object, such as `{ "users": [...] }`, so fields like paging can be added later without breaking clients.
- Every response has an `x-request-id` header, a UUID. The same ID is in error bodies and on any audit event the request wrote, so one ID links a support ticket, the logs and the audit log.

## Status codes

| Code | Meaning                                                                    |
| ---- | -------------------------------------------------------------------------- |
| 200  | Success                                                                    |
| 201  | Created                                                                    |
| 202  | Accepted: a worker job was queued; read the record for the result          |
| 400  | The request is invalid; the error says which fields                        |
| 204  | Success, no body                                                           |
| 302  | Redirect (SSO, Salesforce OAuth and GitHub App browser navigations only)   |
| 401  | Not signed in, session ended, MFA step not done, or account not active     |
| 403  | Signed in, but the role doesn't allow this                                 |
| 404  | Not found, or it belongs to another workspace                              |
| 409  | Conflicts with the current state, such as removing the last admin          |
| 429  | Too many failed sign-in attempts; the account is locked for 15 minutes     |
| 500  | Server error; quote the `requestId` to support                             |
| 503  | Not available right now (job queue down, feature not set up on the server) |

Every error uses the same body. See [Errors](/api/errors).

## Health check

`GET /health` needs no authentication.

```http
GET /health
```

```json
{ "status": "ok" }
```

| Field    | Type   | Description                      |
| -------- | ------ | -------------------------------- |
| `status` | string | Always `"ok"` when the API is up |

## Endpoints

| Method and path                                                                           | Permission                |
| ----------------------------------------------------------------------------------------- | ------------------------- |
| [`POST /v1/auth/login`](/api/auth#sign-in-with-email-and-password)                        | public                    |
| [`POST /v1/auth/mfa/verify`](/api/auth#verify-the-mfa-code)                               | session from login        |
| [`POST /v1/auth/mfa/recovery-codes`](/api/auth#generate-new-recovery-codes)               | signed in                 |
| [`POST /v1/auth/logout`](/api/auth#sign-out)                                              | public                    |
| [`POST /v1/auth/invitations/accept`](/api/auth#accept-an-invitation)                      | public (invitation token) |
| [`POST /v1/auth/password-reset/check`](/api/auth#open-a-password-reset-link)              | public (reset token)      |
| [`POST /v1/auth/password-reset/complete`](/api/auth#set-a-new-password-from-a-reset-link) | public (reset token)      |
| [`POST /v1/auth/sso/discover`](/api/auth#find-out-whether-an-email-uses-sso)              | public                    |
| [`GET /v1/auth/sso/start`](/api/auth#start-sso-sign-in)                                   | public (browser)          |
| [`GET /v1/auth/sso/oidc/callback`](/api/auth#sso-callbacks)                               | public (IdP)              |
| [`POST /v1/auth/sso/saml/{id}/acs`](/api/auth#sso-callbacks)                              | public (IdP)              |
| [`GET /v1/auth/sso/saml/{id}/metadata`](/api/auth#saml-service-provider-metadata)         | public                    |
| [`GET /v1/me`](/api/me)                                                                   | signed in                 |
| [`GET /v1/users`](/api/users#list-users)                                                  | `users.view`              |
| [`POST /v1/users/invitations`](/api/users#invite-a-user)                                  | `users.manage`            |
| [`PATCH /v1/users/{id}`](/api/users#change-a-user-s-role)                                 | `users.manage`            |
| [`POST /v1/users/{id}/sign-out`](/api/users#sign-a-user-out-everywhere)                   | `users.manage`            |
| [`POST /v1/users/{id}/mfa/reset`](/api/users#reset-a-user-s-mfa)                          | `users.manage`            |
| [`POST /v1/users/{id}/password-reset`](/api/users#issue-a-password-reset-link)            | `users.manage`            |
| [`POST /v1/users/{id}/deactivate`](/api/users#deactivate-a-user)                          | `users.manage`            |
| [`POST /v1/users/{id}/reactivate`](/api/users#reactivate-a-user)                          | `users.manage`            |
| [`DELETE /v1/users/{id}/invitation`](/api/users#cancel-an-invitation)                     | `users.manage`            |
| [`/v1/operator/...`](/api/operator)                                                       | operator session only     |
| [`GET /v1/sso-connections`](/api/sso-connections#list-connections)                        | `users.manage`            |
| [`POST /v1/sso-connections`](/api/sso-connections#create-a-connection)                    | `users.manage`            |
| [`PATCH /v1/sso-connections/{id}`](/api/sso-connections#change-a-connection)              | `users.manage`            |
| [`DELETE /v1/sso-connections/{id}`](/api/sso-connections#remove-a-connection)             | `users.manage`            |
| [`GET /v1/audit-events`](/api/audit-events#list-events)                                   | `audit.view`              |
| [`GET /v1/audit-events/actions`](/api/audit-events#list-actions)                          | `audit.view`              |
| [`GET /v1/audit-events/export`](/api/audit-events#export-events)                          | `audit.view`              |
