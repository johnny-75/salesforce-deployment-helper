# Authentication and RBAC

Every API route needs a signed-in, active user, unless it is marked public. The user's role must also grant the permission the route requires. Permissions come from the roles matrix in the Security design.

**Feature area:** Tenancy and access · **Code:** `apps/api/src/auth`, `packages/types`

## Prerequisites

- The [database](/modules/database) is set up, with users in it.
- Locally: `AUTH_DEV_HEADER=true` in `.env` so you can sign in with a header (see below).

## How it works

### Request pipeline

1. **Public routes.** Routes marked `@Public()` skip authentication. Today that is only `GET /health`.
2. **Authenticate.** The `Authenticator` resolves the user behind the request. If there is none, the API returns `401 unauthenticated`.
3. **Check status.** Only `active` users get through. `invited` and `disabled` users get `401` with a message that explains why.
4. **Set the principal.** The request gets `{ userId, tenantId, email, role }`. Every database call uses `principal.tenantId`.
5. **Authorise.** If the route has `@RequirePermission('...')` and the role lacks it, the API returns `403 forbidden`.

### Signing in today: the development header

Until SSO sign-in is added, the only authenticator is `DevHeaderAuthenticator`. It trusts the `x-sfdh-user-id` header as the signed-in user.

| Condition                                                | Header trusted?                       |
| -------------------------------------------------------- | ------------------------------------- |
| `AUTH_DEV_HEADER=true` and `NODE_ENV` isn't `production` | Yes                                   |
| Anything else (including staging and production)         | No: every protected route returns 401 |

The API logs a warning at start-up whenever the header is trusted. The Docker images set `NODE_ENV=production`, so the header is always off on servers.

SSO sign-in will replace this class with SSO (OIDC/SAML) and email + MFA sign-in. Routes and guards stay the same.

### Roles and permissions

| Permission           | Admin | Release manager | Developer | Viewer |
| -------------------- | :---: | :-------------: | :-------: | :----: |
| `connections.manage` |   ✓   |                 |           |        |
| `releases.create`    |   ✓   |        ✓        |     ✓     |        |
| `checks.run`         |   ✓   |        ✓        |     ✓     |        |
| `blockers.override`  |   ✓   |        ✓        |           |        |
| `deploys.approve`    |   ✓   |        ✓        |           |        |
| `api_tokens.manage`  |   ✓   |                 |           |        |
| `reports.view`       |   ✓   |        ✓        |     ✓     |   ✓    |
| `audit.view`         |   ✓   |        ✓        |     ✓     |   ✓    |
| `users.view`         |   ✓   |        ✓        |     ✓     |   ✓    |
| `users.manage`       |   ✓   |                 |           |        |

The matrix lives in `@sfdh/types` (`ROLE_PERMISSIONS`, `can(role, permission)`), so the API and the web app use the same rules. `GET /v1/me` returns the caller's permissions, so the web app can hide actions the user can't take. See [Roles and permissions](/reference/rbac) for what each permission covers.

Separation of duties is stricter than the matrix: a release manager can approve deploys, but never their own release. That rule arrives with the Approvals feature.

### Adding a protected route

```ts
@Controller('releases')
export class ReleasesController {
  @Post()
  @RequirePermission('releases.create')
  create(@CurrentPrincipal() principal: Principal, @Body() body: unknown) {
    return this.releases.create(principal, parse(createReleaseSchema, body));
  }
}
```

Every route is protected by default. Use `@Public()` only for health checks and for sign-in endpoints.

## Setup

### Local

1. Check `.env` has `AUTH_DEV_HEADER=true` (it does if you copied `.env.example`).
2. Send a seeded user's ID in the header:
   ```bash
   curl -s -H 'x-sfdh-user-id: 01970000-0000-7000-8000-00000000a001' http://localhost:3000/v1/me
   ```

### Staging

Nothing to set. Sign-in isn't available on servers until SSO sign-in is added, so protected routes return 401.

## Testing

- `packages/types/src/permissions.test.ts`: every role × permission pair (40 cases) against the matrix in the Security design.
- `apps/api/src/tenant-isolation.test.ts`: every endpoint × every role, plus unauthenticated, unknown, malformed and invited users.
