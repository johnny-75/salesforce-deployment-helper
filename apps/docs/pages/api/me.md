# GET /v1/me

Returns the signed-in user, their workspace, and the permissions their role grants. The web app calls this after sign-in to decide what to show.

**Permission:** any signed-in, active user · **Module:** [Users](/modules/users)

## Request

```http
GET /v1/me
x-sfdh-user-id: 01970000-0000-7000-8000-00000000a002
```

No parameters and no body.

## Response: 200 OK

```json
{
  "user": {
    "id": "01970000-0000-7000-8000-00000000a002",
    "email": "rm@acme.test",
    "name": "Rita Release",
    "role": "release_manager",
    "status": "active",
    "invitedAt": null,
    "inviteExpiresAt": null,
    "lastLoginAt": null,
    "createdAt": "2026-12-12T06:35:58.906Z"
  },
  "tenant": {
    "id": "01970000-0000-7000-8000-00000000a000",
    "name": "Acme Corp",
    "slug": "acme"
  },
  "permissions": [
    "releases.create",
    "checks.run",
    "blockers.override",
    "deploys.approve",
    "reports.view",
    "audit.view",
    "users.view"
  ]
}
```

| Field         | Type          | Description                                                                                                      |
| ------------- | ------------- | ---------------------------------------------------------------------------------------------------------------- |
| `user`        | object        | The signed-in user. Same shape as in [Users](/api/users#user-object).                                            |
| `tenant`      | object        | The workspace the user is signed in to.                                                                          |
| `tenant.id`   | string (UUID) | Workspace ID.                                                                                                    |
| `tenant.name` | string        | Display name, for example in the header of the app.                                                              |
| `tenant.slug` | string        | Short URL-safe name.                                                                                             |
| `permissions` | string[]      | Everything the user's role allows. Use it to show or hide actions. See [Roles and permissions](/reference/rbac). |

## Errors

| Status | `code`            | When                                       |
| ------ | ----------------- | ------------------------------------------ |
| 401    | `unauthenticated` | Not signed in, or the account isn't active |

## Example

```bash
curl -s -H 'x-sfdh-user-id: 01970000-0000-7000-8000-00000000a002' \
  http://localhost:3000/v1/me
```
