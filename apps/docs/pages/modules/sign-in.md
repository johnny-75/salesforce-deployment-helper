# Sign-in, MFA and SSO

Lets people sign in to the web app in one of two ways: through their company's identity provider (single sign-on, with OIDC or SAML), or with email and password plus a code from an authenticator app (TOTP). Both end in a browser session that expires after 12 hours without activity. Admins can sign anyone out at once.

**Feature area:** Tenancy and access · **Code:** `apps/api/src/auth`, `apps/api/src/sso-connections`, `packages/db`

## Prerequisites

- The [database](/modules/database) is migrated, and users exist ([Users](/modules/users)).
- `AUTH_ENCRYPTION_KEY` and `API_PUBLIC_URL` are set on servers. See [Environment variables](/reference/environment).
- For SSO: an app registered in the workspace's identity provider (Okta, Azure AD / Entra ID, Google Workspace or any standard OIDC or SAML 2.0 IdP).

## How it works

### Two ways to sign in

| Way                          | Who                                                               | Second factor                   | Session method   |
| ---------------------------- | ----------------------------------------------------------------- | ------------------------------- | ---------------- |
| Single sign-on (OIDC / SAML) | Users whose email domain or workspace has an SSO connection       | Enforced by the IdP             | `oidc` or `saml` |
| Email + password + TOTP      | Everyone else; admins always (a way in if the IdP is unavailable) | Always: 6-digit code (RFC 6238) | `password`       |

A workspace admin can **enforce** SSO on a connection. Password sign-in is then refused for everyone in that workspace except admins.

### Email sign-in

1. `POST /v1/auth/login` checks the email and password. On success it sets a session cookie that only works for the MFA step for 10 minutes.
2. The first time, the response has `status: "mfa_setup_required"` with a QR-code URL. Later sign-ins return `status: "mfa_required"`.
3. `POST /v1/auth/mfa/verify` checks the code (or a [recovery code](#recovery-codes)). On success the MFA-step session is ended and a **new** session cookie is issued, so a token seen before the second factor is useless.

Protections:

| Threat                         | Defence                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password guessing              | Account locks for 15 minutes after 10 failed password, code or recovery code attempts in a row.                                                               |
| Finding out which emails exist | A wrong password and an unknown email get the same error and take the same time (a dummy hash is checked).                                                    |
| Code reuse                     | Each TOTP time step is accepted once (`users.mfa_last_step`, claimed with a conditional update).                                                              |
| Password storage               | scrypt (N=2^15, r=8, p=3; OWASP profile), random salt; parameters stored with each hash so they can be raised.                                                |
| TOTP secret theft from the DB  | Secrets are AES-256-GCM encrypted with `AUTH_ENCRYPTION_KEY`, bound to the user ID.                                                                           |
| Forgotten password             | An admin issues a [password reset link](/modules/users#password-reset) (1 hour, single use, hash stored). Using it needs the MFA code and ends every session. |

### Recovery codes

Backup codes, so a lost phone doesn't lock the user out until an admin can reset their MFA.

- **Issued at MFA setup.** The authenticator code that confirms enrolment also returns 10 codes in the `POST /v1/auth/mfa/verify` response. They are shown once; only hashes are stored.
- **Format.** `xxxxx-xxxxx`: lower-case letters and digits without look-alikes (no `0`, `1`, `i`, `l`, `o`), about 49 bits each. Accepted with or without the dash, in any case, so `M4KFTNDFZ3` works for `m4kft-ndfz3`.
- **Single use.** At the MFA step, `{ "recoveryCode": "…" }` replaces `{ "code": "…" }`. The same works when [setting a new password from a reset link](/api/auth#set-a-new-password-from-a-reset-link); there, wrong codes count toward the link's limit of 5 instead of the sign-in lockout, and a code is only spent if the reset succeeds. Spending a code is a conditional update (`used_at IS NULL`), so two requests with the same code can't both succeed. Wrong codes count toward the lockout.
- **New set.** `POST /v1/auth/mfa/recovery-codes`, with the password and a current authenticator code, deletes every earlier code and returns 10 new ones.
- **MFA reset.** An admin MFA reset (or `sfdh-db reset-password --reset-mfa`) deletes the codes; the next enrolment issues a new set.
- **Profile.** `GET /v1/me` returns `recoveryCodesRemaining`.
- **Storage.** `SHA-256(user ID + ":" + normalised code)`. The codes are random and high-entropy, so a slow hash adds nothing; the user ID stops one user's code matching another's row.
- **Audit.** Each use writes `auth.mfa.recovery_code.used`; a new set writes `auth.mfa.recovery_codes.regenerated`. See [the audit log](/modules/audit-log#what-is-recorded).

### Single sign-on

```
Browser            API                                 Identity provider
  │ GET /v1/auth/sso/start?email=…                         │
  │──────────────▶│ create auth flow (10 min), set          │
  │               │ sfdh_sso_flow cookie                     │
  │◀── 302 ───────│────────────────────────────────────────▶│ user signs in
  │                                                         │
  │ OIDC: GET /v1/auth/sso/oidc/callback?code&state         │
  │ SAML: POST /v1/auth/sso/saml/{id}/acs (SAMLResponse)    │
  │──────────────▶│ consume flow, verify, map email → user  │
  │◀── 302 to APP_URL + returnTo, session cookie set        │
```

- **Finding the connection.** By email domain (each domain belongs to one connection, across all workspaces) or by workspace slug.
- **OIDC.** Authorization code flow with PKCE (S256), `state` and `nonce`, using `openid-client`. The ID token's `email` claim must be present and not marked unverified.
- **SAML.** SP-initiated HTTP-POST binding, using `@node-saml/node-saml`. Assertions must be signed by the configured IdP certificate, addressed to this connection's entity ID, and answer the exact request this browser started (`InResponseTo`). IdP-initiated sign-in is refused, because it can't be tied to a browser or a request.
- **Binding to the browser.** Each flow is stored with the hash of a random `sfdh_sso_flow` cookie. A callback without the same cookie fails, so an attacker can't finish a sign-in they started in another browser. The cookie is `SameSite=None` so it also comes back on the IdP's cross-site SAML POST.
- **Single use.** The callback deletes the flow row (`DELETE … RETURNING`); a replayed callback fails.
- **Mapping to the workspace.** The IdP's email is matched to a user **in the connection's own workspace only**. Unknown emails are refused (no automatic sign-up). An `invited` user becomes `active` on first SSO sign-in. `disabled` users are refused.
- **Errors.** SSO runs in full-page navigations, so failures redirect to `<APP_URL>/login?error=<code>&cause=<text>&fix=<text>`. See [SSO error codes](/api/auth#sso-error-codes).

### Sessions

| Property          | Value                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| Cookie            | `sfdh_session`: `HttpOnly; Secure; SameSite=Lax; Path=/`                                                 |
| Token             | 256-bit random; only its SHA-256 is stored (`sessions.token_hash`)                                       |
| Idle timeout      | 12 hours without a request (`SESSION_IDLE_TIMEOUT_MINUTES`)                                              |
| Absolute lifetime | 7 days (`SESSION_MAX_AGE_HOURS`)                                                                         |
| Activity tracking | `last_seen_at` is updated at most once a minute                                                          |
| Forced sign-out   | `POST /v1/users/{id}/sign-out` sets `revoked_at` on all the user's sessions; the next request gets `401` |
| History           | Sessions are revoked, never deleted                                                                      |

Every request with a session cookie looks the session up through `auth_find_session` (a `SECURITY DEFINER` function, since the tenant isn't known yet) and checks revocation, expiry and idle time, then the user's status.

### Request checks

The global guard runs these in order:

1. **Origin check (CSRF).** A `POST`, `PATCH` or `DELETE` with an `Origin` header must come from `APP_URL`, `API_PUBLIC_URL` or `CORS_ORIGINS`; otherwise `403`. CI clients send no `Origin` and aren't affected. The SAML ACS is exempt, since the IdP posts to it from its own origin.
2. **Public routes** (`@Public()`) stop here.
3. **Authenticate** the session cookie (or, locally only, the `x-sfdh-user-id` header).
4. **MFA step.** A session that is still waiting for its code only reaches `@AllowMfaPending()` routes (`POST /v1/auth/mfa/verify`). Anything else gets `401 mfa_required`.
5. **User status** and **permissions**, as described in [Authentication and RBAC](/modules/auth-rbac).

### Data

| Table                | Purpose                                                                                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users` (columns)    | `password_hash`, `mfa_secret` (encrypted), `mfa_enabled_at`, `mfa_last_step`, `failed_logins`, `locked_until`, `password_reset_token_hash`, `password_reset_expires_at`, `password_reset_failures` |
| `sso_connections`    | One per IdP per workspace. OIDC client secret encrypted.                                                                                                                                           |
| `sso_domains`        | Email domain → connection. The domain is the primary key, so a domain has one owner.                                                                                                               |
| `sessions`           | One per signed-in browser.                                                                                                                                                                         |
| `mfa_recovery_codes` | One row per recovery code: `user_id`, `code_hash`, `used_at`. The app role can't change anything but `used_at`; a new set deletes the old rows.                                                    |
| `auth_flows`         | SSO sign-ins in progress (10 minutes, single use).                                                                                                                                                 |

All have `tenant_id` and row-level security. See [Database and tenancy](/modules/database#cross-tenant-lookups-for-sign-in) for the cross-tenant lookup functions.

## Setup

### Local

1. Run `pnpm db:setup` with `SEED_USER_PASSWORD` set in `.env` (the example has `local-demo-password`). Every demo user gets that password.
2. Sign in with an authenticator app, or from the command line:
   ```bash
   curl -s -c jar.txt -X POST http://localhost:3000/v1/auth/login \
     -H 'content-type: application/json' \
     -d '{"email":"admin@acme.test","password":"local-demo-password"}'
   # Add the "secret" from the response to an authenticator app, then:
   curl -s -b jar.txt -c jar.txt -X POST http://localhost:3000/v1/auth/mfa/verify \
     -H 'content-type: application/json' -d '{"code":"123456"}'
   curl -s -b jar.txt http://localhost:3000/v1/me
   ```
3. `x-sfdh-user-id` still works locally for quick `curl` calls (`AUTH_DEV_HEADER=true`).

### Connecting an identity provider

An admin creates the connection with [`POST /v1/sso-connections`](/api/sso-connections#create-a-connection). The response contains the URLs to give to the IdP.

**OIDC (Okta, Azure AD / Entra ID, Google Workspace)**

1. In the IdP, create a web application (confidential client) with the authorization code grant.
2. Set the sign-in redirect URI to `oidc.redirectUri` from the API, for example `https://staging.felizen.com/api/v1/auth/sso/oidc/callback`.
3. Make sure the ID token includes the `email` claim (Azure AD: add `email` as an optional claim).
4. Create the connection with the issuer URL, client ID, client secret and your email domains.

| IdP                 | Issuer URL                                                            |
| ------------------- | --------------------------------------------------------------------- |
| Okta                | `https://<org>.okta.com/oauth2/default` (or `https://<org>.okta.com`) |
| Azure AD / Entra ID | `https://login.microsoftonline.com/<tenant-id>/v2.0`                  |
| Google Workspace    | `https://accounts.google.com`                                         |

**SAML (Okta, Azure AD / Entra ID, Google Workspace, ADFS, …)**

1. Create the connection first with the IdP's sign-on URL, entity ID and signing certificate. If you don't have them yet, create it with `enabled: false` and placeholder values, then update it.
2. In the IdP, create a SAML app with: ACS URL = `saml.acsUrl`, entity ID / audience = `saml.spEntityId`, NameID format = email address. Or import `saml.metadataUrl`.
3. Have the IdP sign the assertion (the default in all the IdPs above).
4. Compare `saml.idpCertFingerprint` with the fingerprint in the IdP console.

### Staging and production

1. Set `AUTH_ENCRYPTION_KEY` in `/opt/sfdh/.env` before deploying (see the [runbook](/operations/deployment-runbook#one-time-step-sign-in-encryption-key)).
2. `API_PUBLIC_URL` is derived by the Compose file as `https://<SITE_DOMAIN>/api`.
3. For demo sign-in on staging, seed with `SEED_USER_PASSWORD` (see the runbook).

## Web app integration

For the web app team. All calls go to the API base URL (`/api` on staging; same origin, so no CORS).

- Send every request with `credentials: 'include'` so the session cookie is sent and stored.
- **Login page.**
  1. Ask for the email. Call [`POST /v1/auth/sso/discover`](/api/auth#find-out-whether-an-email-uses-sso).
  2. If `sso` is `true`: show "Sign in with SSO", which navigates the whole page (not `fetch`) to `startUrl`, adding `&returnTo=<path>` if needed. If `enforced` is `true`, hide the password field (admins can still use it from a "Sign in with password" link).
  3. Otherwise: ask for the password, call `POST /v1/auth/login`. On `409 workspace_required`, ask for the workspace and retry with `workspace`.
  4. On `mfa_setup_required`: render `otpauthUrl` as a QR code and show `secret` for manual entry. On `mfa_required`: ask for the code, with a "Use a recovery code" link that switches the field. Then call `POST /v1/auth/mfa/verify` with `code` or `recoveryCode`.
  5. If the response has `recoveryCodes` (first sign-in), show them once before continuing, with copy and download buttons and an "I've saved them" checkbox. If it has `recoveryCodesRemaining`, warn when it's 3 or fewer.
  6. If the page loads with `?error=…&cause=…&fix=…`, show `cause` and `fix` (an SSO problem).
- **Invitation page** (`/invite/<token>`): call [`POST /v1/auth/invitations/accept`](/api/auth#accept-an-invitation) with the token, the name and a password (at least 12 characters). Continue with MFA enrolment as above. If the workspace uses SSO, the password is optional: on `status: "accepted"`, navigate to `ssoStartUrl`.
- **Password reset page** (`/reset-password/<token>`): call [`POST /v1/auth/password-reset/check`](/api/auth#open-a-password-reset-link) with the token. Show `email` and the workspace name, a new-password field (at least 12 characters) and, if `mfaRequired`, a 6-digit code field; if `recoveryCodesAvailable` too, a "Use a recovery code" link that switches it to a recovery-code field (send `recoveryCode` instead of `code`). Submit to [`POST /v1/auth/password-reset/complete`](/api/auth#set-a-new-password-from-a-reset-link), then go to the login page with `email` and `workspace` filled in. On an error, show `cause` and `fix`.
- **Any `401`** from another endpoint means the session ended (idle, signed out by an admin, or never signed in): send the user to the login page and show `error.cause`. `401 mfa_required` means "go to the code step".
- **Sign out:** `POST /v1/auth/logout`.
- **Profile / security page:** show `recoveryCodesRemaining` from [`GET /v1/me`](/api/me), and a "Generate new codes" button that asks for the password and an authenticator code and calls [`POST /v1/auth/mfa/recovery-codes`](/api/auth#generate-new-recovery-codes). Show the new codes once.
- **Admin screens:** SSO settings with the [SSO connections endpoints](/api/sso-connections); "Sign out everywhere" and "Reset MFA" buttons on the users list with [`POST /v1/users/{id}/sign-out`](/api/users#sign-a-user-out-everywhere) and [`POST /v1/users/{id}/mfa/reset`](/api/users#reset-a-user-s-mfa); "Reset password" with [`POST /v1/users/{id}/password-reset`](/api/users#issue-a-password-reset-link), showing `resetUrl` once with a copy button and `expiresAt`.

## API

- [Sign-in endpoints](/api/auth): login, MFA, recovery codes, logout, invitations, SSO.
- [SSO connections](/api/sso-connections): admin settings.
- [Users endpoints](/api/users): forced sign-out, MFA reset and password reset links.

## Testing

- `apps/api/src/auth/primitives.test.ts`: TOTP against the RFC 6238 test vectors, replay and drift window, AES-GCM tamper and context checks, password hashing, cookie format, `returnTo` sanitising, config validation.
- `apps/api/src/auth/auth.test.ts` (needs the database): email sign-in and enrolment, the MFA-step restriction, wrong codes and replays, lockout, 12-hour idle timeout, activity keeping a session alive, forced sign-out (and RBAC on it), logout, MFA reset, the origin check, invitations, SSO connection admin (secret never returned, domain conflicts across workspaces, enforcement), end-to-end OIDC against a fake IdP with signed ID tokens and PKCE, and end-to-end SAML with signed assertions (tampered, wrong request and other-browser cases refused).
- `apps/api/src/auth/recovery-codes.test.ts`: code format and normalising (no database); and, with the database, codes issued once at enrolment and stored only as hashes, sign-in with a code (with or without the dash), reuse and a race between two requests refused, another user's code refused, lockout after 10 wrong codes, generating a new set (password and code required; earlier codes stop working), admin MFA reset deleting the codes, and the count on `GET /v1/me`.
- `apps/api/src/auth/password-reset.test.ts` (needs the database): password reset end to end; see [Users](/modules/users#testing).
- `packages/db/src/rls.test.ts`: the new tables are covered by the "RLS on every table with `tenant_id`" check.

## Limitations and next steps

- **Audit events.** Sign-ins, failed sign-ins, lockouts, sign-outs, MFA enrolment and resets, forced sign-outs and SSO connection changes are written to the [audit log](/modules/audit-log#what-is-recorded). A failed sign-in for an email that is in no workspace isn't, because there's no workspace to record it in.
- **Password reset needs an admin.** An admin issues the [reset link](/modules/users#password-reset) and passes it on. Planned for Sprint 6, after deploy notifications add email sending: a "Forgot password?" link on the sign-in page emails the user a reset link. The response will be the same whether or not the email has an account.
- **The web app has no reset page yet.** The `/reset-password/<token>` page is built in the web app with the other sign-in screens (see [Web app integration](#web-app-integration)).
- **Recovery codes aren't accepted when generating a new set.** That needs the authenticator code, so a user who has lost their phone asks an admin to reset their MFA and enrols again, which issues a new set.
- **The web app has no recovery-code screens yet.** Showing the codes at setup, the "Use a recovery code" option and the profile page are built with the other sign-in screens (see [Web app integration](#web-app-integration)).
- **Domain ownership isn't verified** (no DNS check). The first workspace to claim a domain owns it; signing in by workspace slug always works. Planned for Sprint 2: a new domain stays pending until the admin publishes a DNS TXT record; only verified domains route users to SSO or count for SSO enforcement, and the first workspace to verify a domain gets it.
- **The IdP user is matched by email,** not by the IdP's stable subject ID. Renamed emails need the user's email changed here too.
- **No SAML single logout** and no encrypted assertions.
- **Encryption key:** a single key from the environment. It moves to per-tenant KMS envelope encryption with the token vault.
- **Rate limiting** is per account (lockout), not per IP.
