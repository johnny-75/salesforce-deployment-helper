# Roles and permissions

Each user has one role per workspace. An admin can also [limit a user to selected projects](#roles-per-project), with a role in each. The API enforces these permissions on every endpoint; the web app reads them from [`GET /v1/me`](/api/me) to hide actions a user can't take.

## Roles

| Role              | Who it's for                                                                     |
| ----------------- | -------------------------------------------------------------------------------- |
| `admin`           | Workspace owners: manage connections, users and API tokens, plus everything else |
| `release_manager` | Approve prod deploys and override blockers                                       |
| `developer`       | Create releases and run checks                                                   |
| `viewer`          | Read-only access to reports and the audit log                                    |

## Permissions

| Permission           | Admin | Release manager | Developer | Viewer | Allows                                                                    | Feature                  |
| -------------------- | :---: | :-------------: | :-------: | :----: | ------------------------------------------------------------------------- | ------------------------ |
| `connections.manage` |   ✓   |                 |           |        | Connect and disconnect Salesforce orgs and repos                          | Org and repo connections |
| `projects.manage`    |   ✓   |        ✓        |           |        | Create projects (the New project wizard) and change their settings        | Projects                 |
| `releases.create`    |   ✓   |        ✓        |     ✓     |        | Create and edit releases                                                  | Releases                 |
| `checks.run`         |   ✓   |        ✓        |     ✓     |        | Start check runs                                                          | Drift detection          |
| `blockers.override`  |   ✓   |        ✓        |           |        | Override a blocker, with a reason                                         | Blocker overrides        |
| `deploys.approve`    |   ✓   |        ✓        |           |        | Approve a Mode A prod deploy (never your own release)                     | Approvals                |
| `api_tokens.manage`  |   ✓   |                 |           |        | Create and revoke Mode B API tokens                                       | CI gate API tokens       |
| `reports.view`       |   ✓   |        ✓        |     ✓     |   ✓    | View check reports                                                        | Validation reports       |
| `audit.view`         |   ✓   |        ✓        |     ✓     |   ✓    | View and export the audit log                                             | Audit log                |
| `users.view`         |   ✓   |        ✓        |     ✓     |   ✓    | See the workspace's users                                                 | Users                    |
| `users.manage`       |   ✓   |                 |           |        | Invite, deactivate and reactivate users; change roles; cancel invitations | Users                    |

## Roles per project

By default a user's workspace role applies in every project. An admin can instead give a user **selected projects** with a role in each (`release_manager`, `developer` or `viewer`), from **Users → Projects and roles** or [`PUT /v1/users/{id}/project-access`](/api/users#choose-a-user-s-projects). For example, a release manager for Sales Cloud can't approve Service Cloud releases.

| Permission                                                | Comes from, for a user limited to selected projects                                    |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `projects.manage`                                         | The project role, in that project. Creating new projects isn't possible.               |
| `releases.create`                                         | The project role, in that project                                                      |
| `checks.run`                                              | The project role, in that project                                                      |
| `blockers.override`                                       | The project role, in that project (and the project's policy)                           |
| `deploys.approve`                                         | The project role, in that project (and never their own release)                        |
| `reports.view`                                            | The project role, in that project                                                      |
| `users.view`                                              | The workspace role, workspace-wide                                                     |
| `audit.view`                                              | Not given: the audit log spans every project, so it would name projects they can't see |
| `connections.manage`, `api_tokens.manage`, `users.manage` | Admin only, as always; admins can't be limited                                         |

Rules:

- **Admins** always have access to every project. Making a limited user an admin removes their limits.
- **Other projects are invisible**: lists leave them out and reading one answers `404 not_found`, not `403`, so names stay private. Shared-org notices count them instead of naming them.
- **Refusals in a project** say which role to ask for: "Your role in this project (developer) cannot …" / "Ask an admin for the release manager role in this project."
- **Org connections** stay workspace-wide and admin-managed.
- **A deleted project** takes its project roles with it. A user limited to it keeps their other projects; if it was their last, they see no projects, never all of them.
- **Mode B API tokens** will be scoped to one project and don't use user roles.

## Using it in code

```ts
import { can, ROLE_PERMISSIONS } from '@sfdh/types';

can('developer', 'deploys.approve'); // false
ROLE_PERMISSIONS.viewer; // ['reports.view', 'audit.view', 'users.view']
```

For project routes, mark the controller method with `@ProjectRoute()` (the project ID route parameter, `id` by default). The auth guard then checks `@RequirePermission()` against the user's role in that project, from one place (`ProjectAccessService`), and answers `404` for a project the user isn't in:

```ts
@Patch(':id')
@ProjectRoute()
@RequirePermission('projects.manage')
update(@CurrentPrincipal() principal: Principal, @Param('id') id: string, @Body() body: unknown) { … }
```

The same rules are in `@sfdh/types` for the web app: `workspacePermissions({ role, projectScoped })` and `projectPermissions(subject, projectRole)`. Lists filter with `visibleProjectsWhere(principal)`.

The matrix comes from the [Security and compliance design](https://claude.ai/artifact/6EG4WUsy6uhEUazYxgEXYS). Change the design first, then `packages/types/src/index.ts` and its test.
