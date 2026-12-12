# Documenting a feature

Every change that ships a feature updates this site in the same pull request. Work isn't done until its docs are.

## Naming

Name pages, headings and release notes after the **feature or module** the reader cares about ("Users", "Drift detection"), never after a ticket number. Several tickets usually add to one module page; extend that page rather than starting a new one. Ticket numbers belong in commits and pull requests, not in these docs.

## What to update

1. **Module page.** Update the module's page under `apps/docs/pages/modules/`, or add one for a new module, named after the module (`drift-detection.md`). Use the template below.
2. **API reference.** For every new or changed endpoint, add a page or section under `apps/docs/pages/api/`, with a sample request, a sample response and a table for every field.
3. **Environment variables.** Add new variables to `reference/environment.md`.
4. **Runbook.** Add any new pre- or post-deploy step to `operations/deployment-runbook.md`.
5. **Release notes.** Add a row to `release-notes.md`, named after the feature.
6. **Sidebar.** Add new pages to `apps/docs/.vitepress/config.ts`, under their feature area.

Take sample responses from a real local run, not from memory.

## Module page template

```md
# <Module name>

<One paragraph: what the module does and why it exists.>

**Feature area:** <area> · **Code:** `path/to/code`

## Prerequisites

## How it works <!-- technical details: design, data, security -->

## Setup <!-- numbered steps -->

## Usage / API <!-- link to the API reference pages -->

## Testing

## Limitations and next steps
```

## Preview your changes

```bash
pnpm docs:dev     # http://localhost:5175/docs/
pnpm --filter @sfdh/docs build
```

Once staging is deployed, the site deploys with the rest of the stack on every merge to `main`, at https://staging.felizen.com/docs/.
