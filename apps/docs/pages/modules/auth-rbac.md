# Authentication and RBAC

Every API route needs a signed-in, active user, unless it is marked public. The user's role must also grant the permission the route requires. Permissions come from the roles matrix in the Security design.

**Feature area:** Tenancy and access · **Code:** `apps/api/src/auth`, `packages/types`

## Prerequisites

- The [database](/modules/database) is set up, with users in it.
- Users can sign in: see [Sign-in, MFA and SSO](/modules/sign-in). Locally, `AUTH_DEV_HEADER=true` also lets you sign in with a header (see below).

## How it works

### Request pipeline

1. **Origin check.** State-changing browser requests from origins other than the web app get `403` (CSRF defence).
2. **Public routes.** Routes marked `@Public()` skip authentication: `GET /health` and the [sign-in endpoints](/api/auth).
3. **Authenticate.** `SessionAuthenticator` resolves the user from the `sfdh_session` cookie, checking that the session isn't revoked, expired or idle for 12 hours. If there is no valid session, the API returns `401 unauthenticated` with the reason.
4. **MFA step.** A session that has passed the password but not the authenticator code only reaches `@AllowMfaPending()` routes; others get `401 mfa_required`.
5. **Check status.** Only `active` users get through. `invited` and `disabled` users get `401` with a message that explains why.
6. **Set the principal.** The request gets `{ userId, tenantId, email, role, sessionId }`. Every database call uses `principal.tenantId`.
7. **Authorise.** If the route has `@RequirePermission('...')` and the role lacks it, the API returns `403 forbidden`.

How sessions are created (SSO, or email + password + TOTP) is described in [Sign-in, MFA and SSO](/modules/sign-in).

### Local development: the header

Besides the session cookie, `SessionAuthenticator` can trust the `x-sfdh-user-id` header as the signed-in user, for `curl` and tests. A session cookie, when present, always wins.

| Condition                                                | Header trusted?                       |
| -------------------------------------------------------- | ------------------------------------- |
| `AUTH_DEV_HEADER=true` and `NODE_ENV` isn't `production` | Yes                                   |
| Anything else (including staging and production)         | No: every protected route returns 401 |

The API logs a warning at start-up whenever the header is trusted. The Docker images set `NODE_ENV=production`, so the header is always off on servers.

### Roles and permissions

| Permission           | Admin | Release manager | Developer | Viewer |
| -------------------- | :---: | :-------------: | :-------: | :----: |
| `connections.manage` |   ✓   |                 |           |        |
| `projects.manage`    |   ✓   |        ✓        |           |        |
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

**Roles per project.** An admin can limit a user to selected projects with a role in each (see [Roles per project](/reference/rbac#roles-per-project)). The principal carries `projectScoped`, returned by the same sign-in lookup as the role, so users with all projects cost no extra query. On a route marked `@ProjectRoute()`, the guard resolves the user's role in that project through `ProjectAccessService` (one indexed lookup, only for limited users): a project they aren't in answers `404`, and `@RequirePermission()` is checked against the project role. Elsewhere, a limited user only has their workspace-wide permissions.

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

A route that acts on one project adds `@ProjectRoute()` (the route parameter holding the project ID, `id` by default), so the permission is checked against the user's role in that project. Never check roles inside a service.

Every route is protected by default. Use `@Public()` only for health checks and for sign-in endpoints. Use `@SkipOriginCheck()` only for endpoints an outside site posts to by design (the SAML ACS).

## Setup

### Local

Sign in for real as described in [Sign-in, MFA and SSO](/modules/sign-in#local), or use the header:

1. Check `.env` has `AUTH_DEV_HEADER=true` (it does if you copied `.env.example`).
2. Send a seeded user's ID in the header:
   ```bash
   curl -s -H 'x-sfdh-user-id: 01970000-0000-7000-8000-00000000a001' http://localhost:3000/v1/me
   ```

### Staging

Users sign in through SSO or email + MFA; the header is ignored. See [Sign-in, MFA and SSO](/modules/sign-in#staging-and-production).

## Testing

- `packages/types/src/permissions.test.ts`: every role × permission pair (44 cases) against the matrix in the Security design.
- `apps/api/src/tenant-isolation.test.ts`: every endpoint × every role, plus unauthenticated, unknown, malformed and invited users.
- `apps/api/src/auth/auth.test.ts`: sessions, the MFA step, idle timeout, forced sign-out and the origin check.
