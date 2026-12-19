# Modules

Modules are grouped by feature area. Each page covers what the module does, its prerequisites, how it works, how to set it up and how to test it. Endpoints are in the [API reference](/api/).

## Platform

| Module                                                    | What it does                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------ |
| [Monorepo and CI](/modules/monorepo-ci)                   | Repo layout, shared tooling, CI checks and container images        |
| [Staging infrastructure](/modules/staging-infrastructure) | Single-VPS staging stack with Docker Compose and Caddy             |
| [Email](/modules/email)                                   | Sends every email (invitations first) through the worker over SMTP |

## Tenancy and access

| Module                                        | What it does                                             | Status |
| --------------------------------------------- | -------------------------------------------------------- | ------ |
| [Database and tenancy](/modules/database)     | Prisma schema, migrations, Postgres row-level security   | Live   |
| [Authentication and RBAC](/modules/auth-rbac) | Who the caller is and what their role lets them do       | Live   |
| [Sign-in, MFA and SSO](/modules/sign-in)      | SSO (OIDC/SAML), email + TOTP, sessions, forced sign-out | Live   |
| [Users](/modules/users)                       | List users, invite by email (link emailed), change roles | Live   |
| [Audit log](/modules/audit-log)               | Append-only record of who did what; daily locked export  | Live   |
| [Operator console](/modules/operator-console) | Our staff create workspaces; emergency admin recovery    | Live   |

## Connections

| Module                                                        | What it does                                                                  | Status |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------ |
| [Token vault](/modules/token-vault)                           | Encrypts Salesforce and Git tokens per workspace; redacts tokens from logs    | Live   |
| [Salesforce org connections](/modules/salesforce-orgs)        | Connect prod and sandboxes with OAuth (PKCE); check the user's permissions    | Live   |
| [GitHub repository connections](/modules/github-repositories) | Install the GitHub App on chosen repositories; webhooks keep the list current | Live   |
| [Projects](/modules/projects)                                 | Tie a repository to a production org and sandboxes; the New project wizard    | Live   |

## Drift detection

| Module                                                          | What it does                                                                                            | Status |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------ |
| [Releases and the release manifest](/modules/releases)          | Create a release from a branch; work out the components it adds, changes and deletes from Git           | Live   |
| [Retrieving production metadata](/modules/production-retrieval) | Read the production version of each release component, and who last changed it, from the production org | Live   |

## Coming next

| Feature area          | Modules                                            |
| --------------------- | -------------------------------------------------- |
| Drift detection       | Metadata normaliser, Drift                         |
| Validation            | Check-only deploy, Error explainer, Coverage       |
| Pre-flight and backup | Pre-flight org checks, Pre-deploy backup           |
| Shipping              | Self-deploy (Mode A), CI gate (Mode B), `sfdh` CLI |
