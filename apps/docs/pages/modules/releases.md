# Releases and the release manifest

A release is a branch of a project's repository on its way to production. When someone creates one, the app works out which metadata components the branch changes, so nobody maintains `package.xml` by hand. It compares the branch head with the commit production was **last deployed from** (or a base commit someone picks) and lists every component the diff adds, changes or deletes. Deleted components make up the **destructive changes list**. The list is the input for the next steps: retrieving the production versions for drift detection, the check-only deploy and the backup.

**Feature area:** Drift detection · **Code:** `apps/api/src/releases`, `apps/worker/src/releases`, `packages/sf-client/src/manifest.ts`, `packages/git-client/src/github.ts` (repository reader), `packages/types/src/releases.ts`, `apps/web/src/routes/releases`

## Prerequisites

- A [project](/modules/projects) whose repository the [GitHub App](/modules/github-repositories) can read (it needs `contents: read`, which the app already asks for).
- `sfdx-project.json` at the root of the release branch, listing the `packageDirectories`.
- Creating a release and building again need `releases.create` in the release's project (admins, release managers and developers). Releases follow [roles per project](/modules/projects): a user limited to selected projects sees and creates releases only in those projects, and anything else answers `404`.

## How it works

### Creating a release

1. Someone picks the project, the release branch and, optionally, a base commit (**Releases → New release**, which offers only the projects they can create releases in, or **New release** on a project's page). The request is `POST /v1/projects/{id}/releases`, so the role checked is the one in that project. The branch must match the project's release branch pattern (`*` matches anything except `/`), or the API answers `400 not_a_release_branch`.
2. The base commit is the project's **last deployed commit**: the commit production was last deployed from, recorded when a deploy succeeds (the app's own deploy, or one CI reports). A project that hasn't been deployed through the app yet has none, so its first release must name a base commit: the one production matches now. Without it the API answers `400 base_commit_required`, and the web form asks for it.
3. The API saves the release in `draft`, writes `release.created` to the audit log and queues a `build-manifest` job. It never calls GitHub itself.
4. The worker builds the manifest (below). The release page shows **Working out the components…** and refreshes every 3 seconds until the build finishes.

### Building the manifest

The worker opens the repository with **one GitHub App installation token for the whole job** and:

1. Reads the branch head (`GET /repos/{repo}/branches/{branch}`) and resolves the base to a full SHA (`GET /repos/{repo}/commits/{sha}` with the `sha` media type, so short IDs work and no file list is downloaded). Both run in parallel.
2. Reads both commits' file lists with one recursive tree call each (`GET /git/trees/{sha}?recursive=true`), plus `sfdx-project.json` and `.forceignore` at the head. These run in parallel too. No checkout and no file contents: files are compared by their Git blob SHA.
3. Keeps only files inside the `packageDirectories` and not ignored by `.forceignore` (and the Salesforce CLI's own defaults, such as dot files).
4. Resolves the files to components with `@salesforce/source-deploy-retrieve` against virtual copies of the two trees:
   - **Added or changed files** are resolved against the head: the component is `added` if none of its files were in the base, otherwise `changed`. A field file gives `CustomField:Account.Region__c`, not the whole object. Any file of an LWC bundle gives the bundle.
   - **Deleted files** are resolved against the base. If the component's files are all gone from the head, it is `deleted`. If it still exists (a file removed from a bundle, or a class moved to another folder), it is `changed`.
   - A deleted object is listed once. Its deleted fields are folded into it, because deleting the object deletes them.
   - Changed files the app can't map to a metadata type are listed on the release as **not in the release**, at most 50 by name, all of them counted, instead of failing the build.
5. Saves the components and counts on the release in one transaction.

The deploy manifest (`package.xml`) holds the added and changed components, and the destructive changes list (`destructiveChangesPost.xml`) holds the deleted ones. They are generated from the saved components with `manifestXml()` in `@sfdh/sf-client` when a check or deploy needs them. Deletions run **after** the deploy, so code that referenced a deleted component is gone first.

### Building again

**Build again** reads the newest commit of the branch and compares again. It can also take a different base commit, which is recorded as `release.base_changed` in the audit log. A release compared with the last deployed commit picks up a newer one if production was deployed in the meantime. Only `draft` releases can be built again (`409` otherwise).

Every request bumps the release's `manifest_generation`, and each job carries the generation it was queued for. A worker saves its result only if that generation is still current. It checks inside the saving transaction, which locks the row, so an older build that finishes late can never overwrite a newer one.

### Failures

Every failure is stored on the release as `{ code, cause, fix }` and shown on the release page with **Build again**:

| Code                                        | When                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `branch_not_found`                          | The repository has no such branch.                                                                     |
| `base_commit_not_found`                     | A picked base commit isn't in the repository. **Build again** asks for another.                        |
| `last_deployed_commit_not_found`            | The last deployed commit is gone (usually after a force push). **Build again** asks for a base commit. |
| `sfdx_project_missing`                      | No `sfdx-project.json` at the root of the branch.                                                      |
| `sfdx_project_invalid`                      | `sfdx-project.json` isn't valid JSON.                                                                  |
| `sfdx_project_no_package_directories`       | It lists no usable `packageDirectories`.                                                               |
| `repository_not_readable`                   | The repository was removed from the GitHub App installation, or the app is suspended or uninstalled.   |
| `repository_not_accessible`                 | GitHub refused to show the code (`403`): the installation lacks `contents: read` on it.                |
| `repository_too_large`                      | GitHub truncated the tree (over 100,000 entries or 7 MB).                                              |
| `commit_not_found`                          | A commit vanished between reading the branch and listing its files.                                    |
| `github_unreachable`, `github_rate_limited` | Retried 3 times with backoff (15 s, then 30 s) before being recorded.                                  |
| `github_not_configured`                     | The worker has no `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY`.                                          |
| `manifest_build_unavailable`                | The API couldn't queue the job (Redis down). The release is still saved; **Build again** later.        |

### Data

| Table                | What it holds                                                                                                                                                                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `releases`           | Project, branch, state (`draft` for now), `head_sha`, `base_sha` (as entered until a build resolves it), `base_source` (`last_deployed` or `picked`), the manifest's status, generation, error, counts and unresolved files, creator. Never deleted. |
| `release_components` | One row per component: `type`, `full_name`, `change` (`added`, `changed`, `deleted`) and the changed `paths`. Replaced as a whole by each successful build. Primary key `(release_id, type, full_name)`, which is also the list order and cursor.    |
| `projects`           | New columns `last_deployed_commit_sha` and `last_deployed_at`, written when a deploy succeeds.                                                                                                                                                       |

Both tables have `tenant_id` and the `tenant_isolation` row-level security policy. The app role can't delete releases, and can't change a release's project or branch.

### Performance

- Two recursive tree calls and two file reads per build, whatever the size of the diff. No per-file requests and no clone.
- Components are inserted in chunks of 2,000 rows, inside one short transaction.
- Releases list newest first with a cursor on the UUIDv7 ID (indexes `(tenant_id, id DESC)` and `(project_id, id DESC)`). Components page through their primary key, and the per-type counts on the release page use one `GROUP BY` over the same index.
- The web app polls a release only while its build (or a later job) is running.

### Audit

| Action                 | When                                                                    |
| ---------------------- | ----------------------------------------------------------------------- |
| `release.created`      | A release is created: branch, base commit and where the base came from. |
| `release.base_changed` | **Build again** with a different base commit: before and after.         |

Building again with the same base isn't audited, because it changes nothing a person chose.

## Setup

Nothing beyond the [GitHub App](/modules/github-repositories#setup): the worker uses `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`, and the app's existing `contents: read` permission covers reading code.

## Usage / API

- In the app: **Releases → New release**, or **New release** on a project's page. The release page shows the components by type, a filter for added, changed or deleted, the destructive changes warning and **Build again**.
- API: [Releases endpoints](/api/releases).

## Testing

- `packages/sf-client/src/manifest.test.ts`: 3 Apex classes and 1 field give exactly 4 components; a deleted class goes in `destructiveChangesPost.xml` and not in `package.xml`; a file removed from a bundle, a moved class, a deleted object with fields, `.forceignore`, several package directories, files that can't be named, and broken `sfdx-project.json` files.
- `packages/git-client/src/github.test.ts`: the repository reader against a fake GitHub (one token per reader, short SHAs, missing branches and files, truncated trees, `403`).
- `apps/worker/src/releases/manifest-builder.test.ts` (Postgres): saved components and full SHAs, a new build replacing the list, each failure, stale builds dropped before and during a build, retries on GitHub outages.
- `apps/api/src/releases/releases.test.ts` (Postgres): users limited to selected projects (404 elsewhere, 403 with a viewer role), creating with the last deployed commit, requiring a base commit on a first release, branch pattern and input checks, permissions, other workspaces, queue outages, component pagination and filters, building again and its audit event.

Run `pnpm --filter @sfdh/sf-client test`, `pnpm --filter @sfdh/worker test` and `pnpm --filter @sfdh/api test` (the last two need `docker compose up -d` and `pnpm db:migrate`).

## Limitations and next steps

- Nothing writes the last deployed commit yet. The app's own deploy and CI deploy reports will set it, so until then every release names its base commit.
- The base commit is typed as a commit ID; there's no commit picker yet.
- Only GitHub. GitLab, Bitbucket and Azure DevOps plug in behind the same repository reader.
- The next step, [retrieving the production versions](/modules/production-retrieval) of these components, starts from the release page.
