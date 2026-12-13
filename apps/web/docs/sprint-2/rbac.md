# Roles and permissions

Each user has one role per workspace. The API enforces these permissions on every endpoint; the web app reads them from [`GET /v1/me`](/api/me) to hide actions a user can't take.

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

## Using it in code

```ts
import { can, ROLE_PERMISSIONS } from '@sfdh/types';

can('developer', 'deploys.approve'); // false
ROLE_PERMISSIONS.viewer; // ['reports.view', 'audit.view', 'users.view']
```

The matrix comes from the [Security and compliance design](https://claude.ai/artifact/6EG4WUsy6uhEUazYxgEXYS). Change the design first, then `packages/types/src/index.ts` and its test.
