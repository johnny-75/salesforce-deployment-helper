# Salesforce Prod Deployment Helper - PRD

Dec 9, 2026 · @Johnson

## Overview

The Deployment Helper is a web app that stops Salesforce production
deployments from failing or breaking prod. It checks a release before it
ships, explains what is wrong in plain language, and backs up prod
before anything changes. It works for dev teams on SFDX and Git, and it
ships to prod in one of two ways: it deploys itself, or it acts as a
quality gate inside the team's CI pipeline.

**Problem.** Prod deployments fail late and for avoidable reasons:
missing components, tests that pass in a sandbox but fail in prod,
hotfixes made directly in prod that a release silently overwrites, jobs
that lock classes, and manual steps that get skipped. Salesforce has no
native rollback, so a bad deploy is expensive to undo.

**Goals**

- Catch most deployment failures before the production deploy starts,
  not during it.

- Make every failure explain itself: the cause and the likely fix, not a
  raw Metadata API error.

- Never overwrite a prod change that is not in source control without a
  warning.

- Make every prod deploy recoverable through an automatic pre-deploy
  backup.

- Fit into the team's existing workflow: as a standalone deploy tool or
  as a CI step.

**Non-goals for the MVP**

- Replacing source control, code review or the IDE.

- Data migration and data seeding tools.

- Admin-only change set workflows (the product targets SFDX dev teams).

- Managing sandboxes (refresh, creation) or scratch org pools.

## Users and personas

The primary buyer is the release owner of a Salesforce dev team; the
daily users are the developers who prepare releases.

| Persona               | What they do                                          | What they need from the app                                              |
| --------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ |
| Salesforce developer  | Builds features in SFDX, opens pull requests          | Fast feedback on whether a branch will deploy, and why not               |
| Release manager       | Plans and runs prod releases, owns go/no-go           | One view of release readiness, approvals, a backup and an audit trail    |
| Tech lead / architect | Owns code quality and the pipeline                    | Test risk, coverage trends, CI integration and policy settings           |
| Salesforce admin      | Makes declarative changes, sometimes directly in prod | Visibility when their prod changes are about to be overwritten           |
| DevOps engineer       | Maintains CI/CD                                       | An API and CLI step that gates the pipeline with clear pass/fail results |

## Problems we solve

Drift detection and readable validation errors lead the ranking: they
hit nearly every release and a web app can solve them well. Each
capability is scored 1–5 on frequency, pain and feasibility, for a score
out of 15.

| \#  | Capability                             | Problems it addresses                                              | Freq | Pain | Feas | Score | Phase   |
| --- | -------------------------------------- | ------------------------------------------------------------------ | ---- | ---- | ---- | ----- | ------- |
| 1   | Prod drift detection                   | Hotfixes in prod, stale sandboxes, teams overwriting each other    | 5    | 5    | 4    | 14    | MVP     |
| 2   | Validation with readable errors        | Cryptic errors, fix-and-retry loops                                | 5    | 4    | 5    | 14    | MVP     |
| 3   | Test and coverage risk scan            | Tests that pass in sandbox but fail in prod, coverage under 75%    | 5    | 5    | 3    | 13    | Phase 2 |
| 4   | Pre-flight org checks                  | Jobs locking classes, flows deploying inactive, package mismatches | 3    | 4    | 5    | 12    | MVP     |
| 5   | Pre-deploy backup and rollback package | No native rollback                                                 | 3    | 5    | 4    | 12    | MVP     |
| 6   | Dependency and completeness analysis   | Missing fields, labels, record types, broken references            | 4    | 4    | 4    | 12    | Phase 2 |
| 7   | Release runbook and audit trail        | Skipped manual steps, no go/no-go, no record of who deployed what  | 4    | 3    | 5    | 12    | Phase 2 |
| 8   | Org-specific config scan               | Hardcoded IDs and URLs, endpoints, Named Credentials               | 4    | 4    | 3    | 11    | Phase 2 |
| 9   | Profile and permission diff            | Missing field-level security, overwritten profiles                 | 4    | 4    | 3    | 11    | Phase 3 |
| 10  | Destructive changes builder            | Wrong pre/post order, deleting referenced components               | 3    | 4    | 3    | 10    | Phase 3 |
| 11  | Post-deploy smoke checks               | No check that the deploy actually worked                           | 3    | 3    | 3    | 9     | Phase 3 |
| 12  | Long-running change warnings           | Sharing recalculation, field changes on large objects              | 2    | 4    | 3    | 9     | Phase 3 |

Scores are the team's working estimates and should be validated in
customer interviews.

## Deployment modes

The app supports two ways to ship, and both run the same checks engine,
so a team can start in one mode and move to the other.

<img src="media/image1.png" style="width:6in;height:2.58036in"
alt="deployment modes · one checks engine, two ways to ship" />

deployment modes · one checks engine, two ways to ship

|                     | Mode A: self-deploy                   | Mode B: CI gate                            |
| ------------------- | ------------------------------------- | ------------------------------------------ |
| Who runs the deploy | The app                               | The team's CI tool (GitHub Actions first)  |
| How checks run      | In the app, per release               | API or CLI step in the pipeline            |
| Approval            | Release manager approves in the app   | The pipeline's own approval step           |
| Backup              | Automatic, before every deploy        | Triggered by the CI step before its deploy |
| Best for            | Teams without a mature pipeline       | Teams with an existing pipeline            |
| Watch out           | The app holds prod deploy credentials | One integration to build per CI tool       |

## Functional requirements (MVP)

The MVP covers one release from start to finish: connect, compare,
validate, check, back up and deploy.

### FR-1 Connections

- Connect Salesforce orgs (sandbox and production) with OAuth 2.0 web
  server flow; no passwords stored.

- Connect a Git repository (GitHub first) through an app installation,
  scoped to selected repos.

- Define a project: repo, release branch pattern, target prod org, and
  one or more validation sandboxes.

Acceptance: a user connects an org and a repo in under 5 minutes; tokens
can be revoked from the app and from Salesforce.

### FR-2 Prod drift detection (#1)

- Retrieve the prod metadata for every component in the release and
  compare it with the release branch.

- Flag components changed in prod after the last recorded deploy, with
  who changed them and when (from lastModifiedBy and lastModifiedDate).

- Show a side-by-side diff per component; let the user mark each drift
  as “overwrite”, “pull into branch” or “exclude from release”.

Acceptance: a release with any unresolved drift cannot be deployed in
Mode A and fails the gate in Mode B unless a release manager overrides
it with a reason.

### FR-3 Validation with readable errors (#2)

- Run a check-only deploy against prod with the chosen test level
  (RunLocalTests or RunSpecifiedTests).

- Group all component errors and test failures in one report, each with
  the likely cause and a suggested fix from a rules library.

- Store the validation ID so a passed validation can be quick-deployed
  within Salesforce’s 10-day window.

Acceptance: the report shows every error from the run, not only the
first; at least the 30 most common error types map to an explanation.

### FR-4 Pre-flight org checks (#4)

- Before validation, check the target org for: scheduled or running Apex
  jobs that reference classes in the release; the “Deploy processes and
  flows as active” setting when flows are included; managed package
  versions the release depends on; API version consistency; package size
  against the 10,000-file and ~39 MB limits; another deployment already
  running.

- Show each check as pass, warning or blocker, with the fix.

Acceptance: blockers prevent the deploy in Mode A and fail the gate in
Mode B.

### FR-5 Pre-deploy backup (#5)

- Immediately before a prod deploy, retrieve the current prod version of
  every component in the release and store it as a versioned, deployable
  package.

- Show the backup on the release record with a download link.

Acceptance: no Mode A deploy starts without a completed backup; the
backup package deploys back to prod as is.

### FR-6 Deployment modes

- **Mode A, self-deploy:** the app runs the deploy (quick deploy when a
  valid validation exists), after an approval from a release manager.

- **Mode B, CI gate:** a REST API and a CLI command run the same checks
  and return a pass/fail result and a report link; the CI tool runs the
  deploy. A GitHub Actions action is provided first.

- Both modes record the release, the checks, the approver and the result
  in one release history.

## Later phases

Phase 2 adds the static scanner and release process; Phase 3 adds
permissions, deletions and recovery.

| Phase | Capability                          | Scope                                                                                                                                                       |
| ----- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2     | \#3 Test and coverage risk scan     | Flag hardcoded IDs, SeeAllData=true, callouts without mocks; predict coverage per class and trigger from the last validation; track flaky tests across runs |
| 2     | \#8 Org-specific config scan        | Flag hardcoded URLs, org IDs, record type IDs, endpoints; check Named Credentials and Remote Site Settings exist in prod                                    |
| 2     | \#6 Dependency analysis             | Parse XML and Apex to find referenced components missing from the release; suggest additions                                                                |
| 2     | \#7 Release runbook and audit trail | Manual pre- and post-deploy steps per release, owners, tick-off, go/no-go checklist, exportable audit log                                                   |
| 3     | \#9 Profile and permission diff     | Field-level security for new fields, permission set and layout assignments, profile overwrite preview                                                       |
| 3     | \#10 Destructive changes builder    | Build pre and post destructive manifests; check for remaining references before a delete                                                                    |
| 3     | \#11 Post-deploy smoke checks       | Verify components, flow activation and access after the deploy                                                                                              |
| 3     | \#12 Long-running change warnings   | Warn on sharing model changes and field type changes on large objects                                                                                       |
| 3     | One-click rollback                  | Redeploy the pre-deploy backup from the release record, with its own validation                                                                             |

## Non-functional requirements

| Area              | Requirement                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Security          | OAuth only; tokens encrypted at rest with a per-tenant key; least-privilege scopes; full audit log of every prod action (see the Security & Compliance Design) |
| Reliability       | Long deploys and test runs run as background jobs that survive app restarts; a failed job never leaves a deploy half-tracked                                   |
| Performance       | Drift check of a 500-component release in under 2 minutes; pre-flight checks in under 30 seconds; results stream to the UI as they arrive                      |
| Salesforce limits | Respect API call limits per org; back off on REQUEST_LIMIT_EXCEEDED; never run two deploys against one org                                                     |
| Availability      | 99.5% monthly for the web app and API in the MVP                                                                                                               |
| Data retention    | Backups and reports kept 12 months by default, configurable per tenant                                                                                         |
| Usability         | Every blocker and error shows a cause and a next step in plain language                                                                                        |

The numbers above are MVP targets to confirm during the design phase.

## Success metrics

The headline metric is the prod deployment failure rate for teams using
the app, measured against their baseline from the first month.

| Metric                                                          | Target 6 months after launch                          |
| --------------------------------------------------------------- | ----------------------------------------------------- |
| Prod deploy failure rate (deploys that fail or are rolled back) | Down 50% from each team's baseline                    |
| Problems caught before the prod deploy starts                   | 80% of all failures found by pre-flight or validation |
| Unintended prod overwrites                                      | Zero overwrites of unacknowledged drift               |
| Time from “release ready” to “deployed”                         | Down 30%                                              |
| Weekly active teams                                             | 25 teams running at least one release a week          |
| Releases with a backup                                          | 100% in Mode A, 90% in Mode B                         |

## Risks, assumptions and open questions

**Risks**

| Risk                                                                            | Impact                         | Mitigation                                                                           |
| ------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------ |
| Customers hesitate to give a third-party app prod access                        | Slow adoption of Mode A        | Offer Mode B first-class; least-privilege integration user; self-hosted option later |
| Salesforce dependency API (MetadataComponentDependency) has gaps and row limits | Missed dependencies in Phase 2 | Own XML and Apex parsing, with the API as a second source                            |
| Drift diffs are noisy (XML ordering, system fields)                             | Users ignore warnings          | Normalise XML before comparing; ignore known noise fields                            |
| Metadata API behaviour changes each Salesforce release (3 a year)               | Broken checks                  | Pin API versions; regression suite against a sandbox per release                     |
| Long-running deploys hit platform timeouts                                      | Unclear deploy status          | Poll deploy status asynchronously; resumable jobs                                    |

**Assumptions**

- Teams keep their metadata in Git in SFDX source format.

- Each team has at least one sandbox close to prod for validation.

- A dedicated integration user with the “Modify Metadata” and “Author
  Apex” permissions is acceptable to customers.

**Open questions**

- [ ] Which Git providers after GitHub: GitLab, Bitbucket, Azure DevOps?

- [ ] Which CI tools after GitHub Actions?

- [ ] Who can approve a prod deploy in Mode A: a role in the app, or
      named users per project?

- [ ] Hosted SaaS only at launch, or a self-hosted option from the
      start?

- [ ] Pricing model: per org, per user or per release?
