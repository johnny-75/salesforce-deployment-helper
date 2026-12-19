# Projects

A project ties one Git repository to one Salesforce production org, optional sandboxes for extra checks, and the settings every release follows: the release branch pattern, the API version, the shipping mode and the policy. Every release, check run and deploy belongs to a project, so it always knows where its code comes from and where it goes. Orgs and repositories stay workspace-wide [connections](/modules/salesforce-orgs) that several projects can share.

Projects are created in the **New project** wizard. The wizard can connect a missing org or install the GitHub App without losing what was entered, because its progress is kept on the server.

**Feature area:** Connections · **Code:** `apps/api/src/projects`, `packages/types/src/projects.ts`, `apps/worker/src/org-connections` (API versions)

## Prerequisites

- [Sign-in and RBAC](/modules/auth-rbac): creating projects and changing their settings need `projects.manage` (admins and release managers). Everyone in the workspace can read projects, except that a user an admin [limited to selected projects](#who-has-access) sees only those.
- A production org [connected](/modules/salesforce-orgs) and checked (sandboxes are optional), and a [repository](/modules/github-repositories) the GitHub App can read. The wizard can connect them on the way (admins only).

## Why sandboxes are optional

Releases are validated against the production org itself, with a check-only deploy. Only a validation in production can be reused for a quick deploy to production, and a sandbox that has drifted from production can pass a release that production would refuse. Sandboxes are therefore optional. Checks that need one, such as test-restoring a backup into a sandbox or comparing installed packages with a sandbox, are skipped for a project without sandboxes. The API fields keep their names (`validationOrgConnectionIds`, `validationOrgs`).

## How it works

### Settings

| Setting                | Default                            | Rules                                                                                                                                             |
| ---------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                   | —                                  | 1–100 characters, unique in the workspace, ignoring case.                                                                                         |
| Repository             | —                                  | A repository the GitHub App can read now (`selectable`).                                                                                          |
| Release branch pattern | `release/*`                        | A Git branch name; `*` matches any characters except `/`. No `..`, `//`, leading or trailing `/`, or parts ending in `.lock`.                     |
| Production org         | —                                  | A connected org that Salesforce says is a production org (`Organization.IsSandbox = false`).                                                      |
| Sandboxes              | None                               | Optional: 0–10 connected sandboxes, in order (the first is the default). The production org can't be one. See [why](#why-sandboxes-are-optional). |
| API version            | Empty: the newest the org supports | `NN.0`, never above what the production org supports.                                                                                             |
| Mode                   | `both`                             | `self_deploy` (Mode A), `ci_gate` (Mode B) or `both`.                                                                                             |
| Default test level     | `RunLocalTests`                    | `RunLocalTests` or `RunSpecifiedTests`.                                                                                                           |
| Who may override       | Admins and release managers        | At least one of `admin`, `release_manager` (the roles that hold `blockers.override`).                                                             |

The default test level and who may override are the project's **policy**, stored as typed JSON with a schema version (`{ "version": 1, "defaultTestLevel": …, "overrideRoles": […] }`), so later policy fields can be added and old rows migrated.

### The New project wizard

The steps are **name → repository → production org → sandboxes (optional, with **Skip**) → settings**. Each step saves to a **draft** on the server:

- A draft belongs to the user who started it. Nobody else can see it, not even admins, and other workspaces can't reach it.
- It expires **24 hours after its last change**. Coming back within that time (from **Projects → Unfinished**, `GET /v1/project-drafts`) resumes it at the same step with everything entered.
- Nothing is a project until **Finish**. Finishing checks everything again, creates the project, deletes the draft and writes the `project.created` audit event, all in one transaction. A cancelled or expired wizard leaves nothing behind.

Each save checks the values it changes and refuses those that can never work, with a cause and a fix: a sandbox as the production org, a production org as one of its sandboxes, a name in use, an API version above the org's, a repository the app can't read. Reading a draft also lists `problems` for everything chosen so far, because an org's real type is only known once the worker has checked it.

### Connecting an org or installing the app from the wizard

```text
wizard ──POST /v1/org-connections/oauth/start { orgType, projectDraftId }──▶ api
            (flow row: PKCE verifier, browser binding, projectDraftId)
browser ──── Salesforce login (state = flow ID) ────▶ approve
Salesforce ──redirect──▶ api callback: save org, queue check,
            select it in the draft (production → production org, sandbox → sandboxes)
api ──redirect──▶ web app /projects/new/{draftId}?orgConnectionId=…
```

Installing the GitHub App works the same way, with `POST /v1/git-installations/github/start { projectDraftId }`. Its repositories arrive with the worker's sync, so the draft waits for the installation (`awaitingInstallation`); once the sync has run, reading the draft selects the repository if the installation has exactly one. With several, the user picks (the wizard lists that installation's repositories first).

Only the draft's ID travels through Salesforce and GitHub, on the flow row behind the OAuth `state`. No form data is ever in a URL. The `state` stays single-use and bound to the browser and user that started it, as for any [org connection](/modules/salesforce-orgs#connecting-an-org).

If the approval is denied, fails, or takes longer than 10 minutes, the browser returns to the wizard with `error`, `cause` and `fix`. The draft keeps the same problem in `lastError`, so the wizard shows it even if the user comes back later. Closing the Salesforce or GitHub tab without finishing just leaves the draft at its step.

Users who may create projects but not manage connections (release managers) get no connect buttons. The draft's `connections` lists the workspace's active admins, so the wizard can say "Ask an admin to connect an org" (or repository) with their names.

### Shared orgs

Several projects may use the same org, but only one deploy or validation runs in an org at a time (the org lock). When a chosen org is already used by other projects, the draft (and the project) lists them in `sharedOrgs`, with a message saying their deploys and validations queue behind each other. A user limited to selected projects sees only their own projects named there; the others are counted ("1 other project").

### Who has access

Admins and users with all projects work in every project with their workspace role. An admin can limit anyone else to **selected projects** with a role in each ([Users → Projects and roles](/modules/users#projects-and-roles)). A limited user only sees their projects: the others are missing from lists and answer `404`. In each project, their project role decides what they may do, and every project object carries the caller's `permissions` there, so the page shows **Edit settings** only to people who may use it. The project page's **People with access** panel lists who can work in it, through their workspace role or a project role ([`GET /v1/projects/{id}/access`](/api/projects#who-has-access-to-a-project)). See [Roles per project](/reference/rbac#roles-per-project).

### API versions

The worker's [org check](/modules/salesforce-orgs#checking-an-org) also reads `GET /services/data/` and stores the newest version the org serves in `org_connections.max_api_version`. A project's API version is refused when it is above its production org's (`api_version_unsupported`), or when the org hasn't been checked since this was added (`api_version_unknown`; click **Check again**). Left empty, the project uses the newest version the production org supports (`effectiveApiVersion`).

### Data

| Table                                  | What it holds                                                                                                                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects`                             | One row per project. `policy` is JSONB. Name unique per workspace on `lower(name)`. Foreign keys to the repository and production org include `tenant_id`.                              |
| `project_validation_orgs`              | The project's sandboxes with their `position` (none is fine). Replaced as a whole when settings are saved.                                                                              |
| `project_drafts`                       | Wizard progress: `step`, `data` (JSONB), `awaiting_installation_id`, `last_error`, `expires_at`. Deleted when finished or cancelled; expired ones are removed when a new wizard starts. |
| `org_oauth_flows`, `git_install_flows` | Gain `project_draft_id`, set when the connect or install started in the wizard.                                                                                                         |
| `org_connections`                      | Gains `max_api_version`, written by the worker's check.                                                                                                                                 |
| `project_memberships`                  | The role of each user limited to selected projects, per project. Removed with the project or the user.                                                                                  |

`projects` also has `last_deployed_commit_sha` and `last_deployed_at`: the commit new [releases](/modules/releases) are compared with, written when a deploy succeeds.

All have `tenant_id` and a `tenant_isolation` row-level security policy. The app role can't delete projects or change their workspace; deleting projects comes later as its own audited action.

### Audit

`project.created` (with every setting in `after`) and `project.updated` (only the changed settings in `before`/`after`). See [Audit log](/modules/audit-log#what-is-recorded).

## Setup

Nothing to configure. The migration `20261216090000_projects` runs with the others. Orgs connected before this release don't have a known API version yet: click **Check again** on each (see the [runbook](/operations/deployment-runbook)).

## Usage / API

See [Projects endpoints](/api/projects). The org and GitHub start endpoints take `projectDraftId`: see [Org connections](/api/org-connections#start-connecting-an-org) and [Repository connections](/api/git-connections).

## Testing

```bash
pnpm --filter @sfdh/api test -- src/projects src/org-connections src/git-connections
```

- `apps/api/src/projects/project-roles.test.ts`: roles per project: limiting a user to selected projects, "not found" for other projects (including in shared-org notices and the users list), allowed in one project and refused in another with the role to ask for, no project creation or audit log for limited users, admins never limited, audit events, and project roles removed with the project.
- `apps/api/src/projects/projects.test.ts`: the wizard end to end (acceptance), permissions, owner-only drafts and expiry, sandbox and production refusals (including an org the check found to be a sandbox), broken orgs, shared orgs, read-only for developers, API version limits, names, branch patterns, settings changes with audit, and picking an installed repository.
- `apps/api/src/org-connections/org-connections.test.ts` and `git-connections.test.ts`, **from the New project wizard**: the round trips through a fake Salesforce and a fake GitHub, cancelled and expired approvals, and someone else's draft.
- `packages/sf-client/src/org-check.test.ts` and `apps/worker/src/org-connections/checker.test.ts`: reading the newest API version.

## Limitations and next steps

- Projects can't be deleted or archived yet.
- A project's releases are listed on its page; see [Releases and the release manifest](/modules/releases).
- The policy has two settings so far; "some checks can't be overridden" arrives with blocker overrides, and "RunSpecifiedTests forbidden in prod" with validation.
- GitLab and Bitbucket repositories come after the MVP; the project points at a repository connection whatever its provider.
