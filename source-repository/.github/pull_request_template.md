## What

<!-- What does this change do? Link the ticket, e.g. SFDH-301. -->

## Why

## How it was tested

- [ ] Unit tests (all checks-engine logic)
- [ ] Golden-file tests (metadata normaliser changes)
- [ ] Integration tests against a reference Salesforce org (anything that calls Salesforce)

## Checklist

- [ ] Only `apps/worker` calls Salesforce, Git or S3
- [ ] Prod-affecting actions write an AuditEvent
- [ ] User-facing errors include a cause and a next step
- [ ] No tokens or secrets logged
