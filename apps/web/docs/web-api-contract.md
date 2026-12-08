# Web app API contract (assumed)

The PRD and architecture define the Mode B endpoints (`/v1/...`) but not the endpoints the web app reads. The web app currently expects the endpoints below. They are an assumption made while building the UI: change this file and `src/lib/releases-api.ts` together when the real API differs.

All fields are camelCase JSON. Fields marked optional may be missing or `null`.

## `GET /api/health`

Returns `{ "status": string }`. Served by the team's API, not by the web app; the home page shows the value or "unreachable".

## `GET /api/releases`

Returns an array of releases, newest first.

| Field         | Type                                                                        | Notes                     |
| ------------- | --------------------------------------------------------------------------- | ------------------------- |
| id            | string                                                                      |                           |
| projectName   | string, optional                                                            |                           |
| branch        | string                                                                      |                           |
| commitSha     | string                                                                      |                           |
| state         | `draft, checking, ready, approved, backing_up, deploying, deployed, failed` |                           |
| createdBy     | string                                                                      | Display name or email     |
| approvedBy    | string, optional                                                            |                           |
| updatedAt     | ISO 8601 string, optional                                                   |                           |
| findingCounts | `{ pass, warning, blocker }` numbers, optional                              | From the latest check run |

## `GET /api/releases/{id}`

Everything above, plus:

| Field                                 | Type                       | Notes                                             |
| ------------------------------------- | -------------------------- | ------------------------------------------------- |
| baseSha                               | string, optional           | Last deployed commit the release is compared with |
| latestCheckRun                        | object, optional           | Absent until checks have run                      |
| latestCheckRun.id                     | string                     |                                                   |
| latestCheckRun.trigger                | `ui` or `api`, optional    |                                                   |
| latestCheckRun.status                 | string                     | Shown as is                                       |
| latestCheckRun.result                 | `pass` or `fail`, optional | Absent while running                              |
| latestCheckRun.startedAt / finishedAt | ISO 8601 string, optional  |                                                   |
| latestCheckRun.findings               | array                      | See below                                         |

Finding: `{ id, check: drift|validation|preflight|backup, severity: pass|warning|blocker, component?, cause, fix, overrideReason? }`.

While a release is `checking`, `backing_up` or `deploying`, the page re-reads this endpoint every 5 seconds. Server-sent events can replace that later.
