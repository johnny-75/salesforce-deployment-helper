# Monorepo and CI

One repository holds every app and package. They share TypeScript, ESLint, Prettier and test settings, and CI checks every pull request the same way.

**Feature area:** Platform · **Code:** repo root, `.github/workflows/`

## Prerequisites

- Node.js 22 LTS and pnpm 10 (see [Local setup](/guide/local-setup)).
- For CI: GitHub Actions enabled on the repo. The Turborepo remote cache is optional; set `TURBO_TOKEN` (secret) and `TURBO_TEAM` (variable) to use it.

## How it works

### Workspaces

pnpm workspaces link the packages; Turborepo runs tasks in dependency order and caches results.

| Workspace                | Package name          | Purpose                                                  |
| ------------------------ | --------------------- | -------------------------------------------------------- |
| `apps/api`               | `@sfdh/api`           | NestJS (Fastify) HTTP API                                |
| `apps/worker`            | `@sfdh/worker`        | BullMQ job processors                                    |
| `apps/web`               | `@sfdh/web`           | React front end, synced from Lovable with `git subtree`  |
| `apps/cli`               | `@sfdh/cli`           | `sfdh` command-line tool (oclif)                         |
| `apps/docs`              | `@sfdh/docs`          | This site                                                |
| `packages/db`            | `@sfdh/db`            | Prisma schema, migrations, tenant-scoped database access |
| `packages/types`         | `@sfdh/types`         | Shared types and the permissions matrix                  |
| `packages/token-vault`   | `@sfdh/token-vault`   | Per-workspace token encryption and log redaction         |
| `packages/checks-engine` | `@sfdh/checks-engine` | Pure check logic                                         |
| `packages/sf-client`     | `@sfdh/sf-client`     | Salesforce client (worker only)                          |
| `packages/git-client`    | `@sfdh/git-client`    | Git provider client (worker only)                        |

### Turborepo tasks

| Task        | Depends on                        | Output                             |
| ----------- | --------------------------------- | ---------------------------------- |
| `generate`  | —                                 | `src/generated/**` (Prisma client) |
| `build`     | dependencies' `build`, `generate` | `dist/**`                          |
| `typecheck` | dependencies' `build`, `generate` | —                                  |
| `test`      | dependencies' `build`, `generate` | `coverage/**`                      |
| `dev`       | dependencies' `build`, `generate` | — (not cached)                     |

The `test` task passes `CI`, `DATABASE_URL` and `MIGRATE_DATABASE_URL` through to the tests. Turborepo hides all other environment variables from tasks.

### Coding standards

- TypeScript strict mode, including `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.
- ESLint with `typescript-eslint` strict rules. A lint rule blocks Salesforce, Git and S3 clients outside `apps/worker`.
- Prettier: single quotes, trailing commas, 100-character lines.
- Conventional commits, such as `feat(api): ...` or `fix(worker): ...`.

### CI pipeline (`.github/workflows/ci.yml`)

| Job                           | Runs on                      | Steps                                                                                                                              |
| ----------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Lint, type-check, test, build | Every PR and push to `main`  | Install → format check → lint → type-check → migrate test DB → tests → build. Starts a Postgres 16 service for the database tests. |
| Build and push images         | Push to `main`               | Builds the `api`, `worker`, `web` and `docs` images and pushes them to GHCR, tagged with the commit SHA.                           |
| Deploy to staging             | Push to `main`, after images | Runs the deploy on the VPS. See [Staging infrastructure](/modules/staging-infrastructure).                                         |

CodeQL (`codeql.yml`) scans every PR, every push to `main` and runs weekly. Dependabot opens weekly update PRs for npm, GitHub Actions and Docker base images. Major Node.js version bumps to the Docker images are ignored: moving to a new Node LTS is a deliberate upgrade that also changes `engines` in `package.json` and `.nvmrc`.

## Setup

1. Clone the repo and follow [Local setup](/guide/local-setup).
2. To require CI before merging, go to **Settings → Branches** in GitHub, protect `main`, and require the **Lint, type-check, test, build** check.

## Testing

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

This is the same sequence CI runs.
