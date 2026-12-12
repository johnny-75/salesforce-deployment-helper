# API conventions

These rules apply to every endpoint. Each endpoint's page has sample requests and responses and a description of every field.

## Base URLs

| Environment | Base URL                          |
| ----------- | --------------------------------- |
| Local       | `http://localhost:3000`           |
| Staging     | `https://staging.felizen.com/api` |

Product endpoints are versioned under `/v1`, so `GET /v1/me` is `https://staging.felizen.com/api/v1/me` on staging. The health check `GET /health` isn't versioned.

## Authentication

| Phase              | How to authenticate                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------- |
| Now (local only)   | `x-sfdh-user-id: <user UUID>` header. See [Authentication and RBAC](/modules/auth-rbac). |
| With SSO sign-in   | Session cookie set by SSO or email + MFA sign-in (web app)                               |
| With CI API tokens | `Authorization: Bearer <api token>` or a GitHub Actions OIDC exchange (CI)               |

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

## Status codes

| Code | Meaning                                                           |
| ---- | ----------------------------------------------------------------- |
| 200  | Success                                                           |
| 201  | Created                                                           |
| 400  | The request is invalid; the error says which fields               |
| 401  | Not signed in, or the account isn't active                        |
| 403  | Signed in, but the role doesn't allow this                        |
| 404  | Not found, or it belongs to another workspace                     |
| 409  | Conflicts with the current state, such as removing the last admin |
| 500  | Server error; quote the `requestId` to support                    |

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

| Method and path                                           | Permission     |
| --------------------------------------------------------- | -------------- |
| [`GET /v1/me`](/api/me)                                   | signed in      |
| [`GET /v1/users`](/api/users#list-users)                  | `users.view`   |
| [`POST /v1/users/invitations`](/api/users#invite-a-user)  | `users.manage` |
| [`PATCH /v1/users/{id}`](/api/users#change-a-user-s-role) | `users.manage` |
