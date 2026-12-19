# Code patterns

The web app and the API share a small set of building blocks. New screens and endpoints use them, so every page looks and behaves the same and no module re-implements another's plumbing. The full rules live next to the code, in `apps/web/CLAUDE.md` and `apps/api/CLAUDE.md`. This page is the overview.

## Web app

The web app is a React + Vite single-page app. The team builds it in this repository, together with each feature's API work.

### Look and feel

- Colours come only from the design tokens in `apps/web/src/styles.css`: teal primary, a dark teal sidebar, and semantic `success`, `warning` and `destructive`. Text is set in Geist, and IDs and versions in Geist Mono.
- A page is a title row, then four stat cards, then notices, then cards (`Panel`). Tables sit inside a card. A side form or summary goes in a second column 24rem wide.
- States are shown as a coloured dot with a label (`StatusIndicator`). Every error shows a cause and a next step. Empty states say what to do next.
- Every screen works on phones from 360 px wide. Nothing scrolls sideways, and list tables (`StackedTable`) turn into one card per row below 768 px, with the row's actions in the card's corner.

### Shared components and hooks

| Need                                         | Use                                                   |
| -------------------------------------------- | ----------------------------------------------------- |
| Page frame, card, stat cards, empty state    | `Page`, `Panel`, `StatGrid`, `StatCard`, `EmptyState` |
| Loading, error, empty and content of a query | `QueryState` (join two queries with `combineQueries`) |
| Errors and notices                           | `ApiErrorPanel`, `ExplainedNotice`, `SuccessNotice`   |
| Label/value details                          | `Facts`, `Fact`                                       |
| List tables that become cards on phones      | `StackedTable`, `StackedCell`                         |
| Form fields                                  | `Field`, `ChoiceGroup` + `ChoiceCard`, `NativeSelect` |
| Back link, loading skeleton                  | `BackLink`, `LoadingRows`                             |
| Page title and meta tags                     | `pageHead("Projects")`                                |
| Show controls by permission                  | `usePermission(canManageProjects)`                    |
| Leave for Salesforce, GitHub or SSO approval | `useRedirectMutation`                                 |
| Poll after "Check again" or "Sync"           | `useTrackedRefresh`                                   |
| Dates, commit SHAs, counts                   | `formatDateTime`, `shortSha`, `plural`                |

Each feature has one API module, `src/lib/<feature>-api.ts`. It holds the zod schemas for the responses, the queries, the mutations, the labels and the permission helpers.

## API

| Need                                            | Use                                                            |
| ----------------------------------------------- | -------------------------------------------------------------- |
| Hand work to the worker                         | A `JobQueueSpec` plus `createJobQueue` (`queues/job-queue.ts`) |
| Explained errors                                | `AppError`, which always has a cause and a fix                 |
| Validate input                                  | `parse(schema, input)`                                         |
| Redirect after an OAuth, SSO or GitHub callback | `redirectBrowser(reply, location, { cookie })`                 |
| Read callback parameters                        | `stringFields(query)`                                          |

Controllers validate input and call one service method. Services run every query in `withTenant`, so row-level security applies, and write an audit event in the same transaction as the change.
