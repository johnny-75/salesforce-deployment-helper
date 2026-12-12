# Release notes

What shipped, newest first, by feature. Each entry links to the module and API pages it added or changed.

| Date       | Feature                | What changed                                                                                                                                                                                                                                                             | Docs                                                                                                                                   |
| ---------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-12 | Sign-in, MFA and SSO   | Real sign-in: single sign-on per workspace (OIDC and SAML: Okta, Azure AD, Google), or email + password with an authenticator app (TOTP). Sessions end after 12 hours without activity; admins can sign users out everywhere and reset MFA. Invitations can be accepted. | [Sign-in, MFA and SSO](/modules/sign-in), [Sign-in endpoints](/api/auth), [SSO connections](/api/sso-connections), [Users](/api/users) |
| 2026-12-12 | Tenancy and access     | Workspaces (tenants), users and four roles. Postgres row-level security isolates every workspace. Admins invite users and change roles.                                                                                                                                  | [Database](/modules/database), [Auth and RBAC](/modules/auth-rbac), [Users](/modules/users), [API reference](/api/)                    |
| 2026-12-12 | Staging infrastructure | Staging on one VPS with Docker Compose and Caddy, deployed by CI on every merge to `main`.                                                                                                                                                                               | [Staging infrastructure](/modules/staging-infrastructure), [Deployment runbook](/operations/deployment-runbook)                        |
| 2026-12-09 | Monorepo and CI        | pnpm + Turborepo monorepo, strict TypeScript, ESLint, Prettier, CI checks and container images.                                                                                                                                                                          | [Monorepo and CI](/modules/monorepo-ci)                                                                                                |

## Coming next

| Feature   | What it will add to these docs          |
| --------- | --------------------------------------- |
| Audit log | The audit module and the audit log API. |
