# API (`apps/api`) conventions

NestJS on Fastify. The API authenticates, checks permissions, reads and writes Postgres and enqueues jobs. It never calls Salesforce, Git, DNS, SMTP or S3; the worker does. Reuse the helpers below instead of copying code between modules. When a pattern appears a second time, move it into a shared helper and list it here.

## Module layout

One folder per feature: `<feature>.module.ts`, `<feature>.controller.ts`, `<feature>.service.ts`, `<feature>.schemas.ts` (zod) and `<feature>.test.ts` (integration tests against the local Postgres from `docker compose up -d`). A queue the feature uses goes in its own file next to them (`check-queue.ts`).

- **Controllers stay thin.** They validate input with `parse(schema, body)` from `errors/validation.ts`, take the user from `@CurrentPrincipal()`, guard with `@RequirePermission('x.manage')` (RBAC matrix in `@sfdh/types`) or `@Public()`, add `@ProjectRoute()` on routes that act on one project (the permission is then checked against the user's role in that project, and other projects answer 404), call one service method and return a DTO. Set `@HttpCode(200)` on POSTs that only start something, `202` when a job does the work.
- **Services own the rules.** Every query runs in `this.db.withTenant(tenantId, (tx) => …)` so Postgres RLS applies. Every change that affects prod or security writes `this.audit.record(tx, …)` in the same transaction (use `recordAlone` only when there is no transaction).
- **DTOs:** map rows with an exported `toXDto(row)` function in the service file, so tokens and internal columns never leak and other modules can reuse the shape. Timestamps go out as ISO strings.
- **Schemas:** IDs are `z.uuid({ message: 'must be a … ID' })`. Messages are written for people, because `parse` puts them into the 400 response.

## Performance (a priority, not an afterthought)

- **Queries:** select only the columns the DTO needs. No N+1 queries: load related rows with `include`/`in` in one query, or batch them. Every list that can grow without limit (events, releases, check runs, findings) is paginated with a cursor, as the audit log is. Add a Prisma index for every new filter or sort column, in the same migration.
- **Transactions:** keep `withTenant` transactions short. Never wait on Redis, HTTP or anything slow inside one. Run independent awaits with `Promise.all`.
- **Requests:** a request does its DB work and enqueues; anything slow or external belongs in a worker job. Queue calls time out (5 s) instead of hanging.
- **Payloads:** DTOs carry what the screen needs, not whole rows. Exports stream instead of loading everything into memory.
- **Worker:** respect the one-deploy-per-org lock, reuse Salesforce/GitHub connections within a job, and poll Salesforce async jobs with backoff.

## Errors

- Throw `AppError` (`errors/app-error.ts`). Every error has a `code`, a `cause` and a `fix` (the next step); `AppErrorFilter` sends `{ error: { code, cause, fix, requestId } }`. Use the factories (`AppError.badRequest`, `notFound('The project')`, `conflict`, `forbidden`) or `new AppError(status, code, cause, fix)` for a specific code the web app reacts to.
- Unexpected errors become a 500 with the request ID. Never put tokens, secrets or Salesforce responses in a message or log.

## Shared helpers

| Need                                                       | Use                                                                                                                                                                                                                                 | From                             |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Hand work to the worker                                    | A `JobQueueSpec<T>` (queue name from `@sfdh/types`, `jobName`, a dedupe `jobId`, `retry`, `unavailable()` error) plus `createJobQueue(spec)`, provided under a `Symbol` token. Tests read `MemoryJobQueue.jobs` and set `failing`   | `queues/job-queue.ts`            |
| Best-effort email                                          | `EmailQueue` (`enqueue` returns `false` instead of throwing)                                                                                                                                                                        | `email/email-queue.ts`           |
| Send the browser on (OAuth, SSO, GitHub callbacks)         | `redirectBrowser(reply, location, { cookie })`: a 302 that is never cached and sends no Referer                                                                                                                                     | `http/redirect.ts`               |
| Read callback query/form fields                            | `stringFields(query)`, then `parse`                                                                                                                                                                                                 | `http/request-input.ts`          |
| A unique index refused a write (someone got there first)   | `isUniqueViolation(err)`                                                                                                                                                                                                            | `errors/prisma-errors.ts`        |
| Validate input                                             | `parse(schema, input)` → 400 with field-level detail                                                                                                                                                                                | `errors/validation.ts`           |
| Request IP/UA/ID for sessions and audit                    | `requestContext(request)`                                                                                                                                                                                                           | `auth/principal.ts`              |
| Flow cookies binding a redirect round trip to this browser | `parseCookies`, the `*_FLOW_COOKIE` names                                                                                                                                                                                           | `auth/cookies.ts`                |
| Project access (roles per project)                         | `@ProjectRoute()` on the route; `visibleProjectsWhere(principal)` in project list queries; `ProjectAccessService.grant(principal, projectId)` / `grantOf` for the caller's permissions in a project. Never check roles in a service | `auth/project-access.service.ts` |
| Safe return paths                                          | `safeReturnTo`                                                                                                                                                                                                                      | `auth/auth.schemas.ts`           |

## Worker helpers (`apps/worker`)

| Need                                                    | Use                                                                                                                                             | From                              |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Call Salesforce in a job                                | `OrgSessions.run(app, org, (session) => …, { apiVersion })`: decrypts the refresh token for the callback only, signs in, stores a rotated token | `org-connections/org-sessions.ts` |
| An S3 client from the shared `S3_*` settings            | `createS3Client(s3ConnectionFromEnv())`                                                                                                         | `storage/s3.ts`                   |
| Store a file encrypted with the workspace key           | `TokenVault.sealObject(tx, tenantId, key, bytes)`; read back with `SecretReader.openObject`                                                     | `@sfdh/token-vault`               |
| Wait without failing an attempt (e.g. low API requests) | `await job.moveToDelayed(at, token); throw new DelayedError()` in the processor, as `retrieve-prod` does                                        | `main.ts`                         |
| Explain a Salesforce error with the right retry button  | `describeSalesforceError(err, 'Retrieve again')`                                                                                                | `@sfdh/sf-client`                 |

## Before a PR

`pnpm --filter @sfdh/api typecheck && pnpm --filter @sfdh/api test` (needs `docker compose up -d` and `pnpm db:migrate`), and `pnpm lint` from the repo root. Update `apps/docs` (module page, API reference with real samples, environment variables, release notes), as the root `CLAUDE.md` requires.
