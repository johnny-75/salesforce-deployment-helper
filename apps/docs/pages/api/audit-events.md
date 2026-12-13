# Audit log endpoints

Read the workspace's audit log, page by page or as a CSV or JSON download. The log is read-only: there are no endpoints to change or delete events. **Module:** [Audit log](/modules/audit-log)

**Permission:** `audit.view` (all roles) for every endpoint on this page.

## Audit event object

```json
{
  "id": "01a26aa9-728e-742a-9515-f70ff452d4f8",
  "occurredAt": "2026-12-12T14:30:19.525Z",
  "action": "user.role.changed",
  "actionLabel": "Changed a user’s role",
  "actor": {
    "type": "user",
    "id": "01970000-0000-7000-8000-00000000a001",
    "email": "admin@acme.test"
  },
  "target": {
    "type": "user",
    "id": "01970000-0000-7000-8000-00000000a003",
    "label": "dev@acme.test"
  },
  "before": { "role": "release_manager" },
  "after": { "role": "developer" },
  "metadata": null,
  "ip": "127.0.0.1",
  "userAgent": "curl/7.84.0",
  "requestId": "7b6abf38-61c3-4ca1-b968-c8b2ae4ffe33"
}
```

| Field          | Type                  | Description                                                                                                         |
| -------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `id`           | string (UUID)         | Event ID.                                                                                                           |
| `occurredAt`   | string (date-time)    | When it happened, by the database clock.                                                                            |
| `action`       | string                | What happened. See [the catalogue](/modules/audit-log#what-is-recorded) or `GET /v1/audit-events/actions`.          |
| `actionLabel`  | string                | Plain-language name of the action, for display.                                                                     |
| `actor.type`   | string                | `user`, `system` (scheduled jobs) or `api_token` (CI).                                                              |
| `actor.id`     | string (UUID) \| null | User or token ID. `null` for `system`, and for a failed SSO sign-in by someone who isn't a member.                  |
| `actor.email`  | string \| null        | The user's email **at the time**. `null` when not known.                                                            |
| `target`       | object \| null        | What was acted on. `null` for sign-in, sign-out and export events.                                                  |
| `target.type`  | string                | `user` or `sso_connection` today; more as modules ship.                                                             |
| `target.id`    | string \| null        | ID of the target.                                                                                                   |
| `target.label` | string \| null        | Its name at the time: an email or a connection name.                                                                |
| `before`       | object \| null        | Changed fields before the action. Secrets are never included.                                                       |
| `after`        | object \| null        | Changed fields after the action. Secrets are never included.                                                        |
| `metadata`     | object \| null        | Extra detail, such as `{ "method": "oidc" }` on a sign-in or `{ "reason": "invalid_password" }` on a failed one.    |
| `ip`           | string \| null        | Client IP address. `null` for scheduled jobs.                                                                       |
| `userAgent`    | string \| null        | Client user agent, up to 512 characters.                                                                            |
| `requestId`    | string \| null        | ID of the API request that caused it, the same as that response's `x-request-id` header. `null` for scheduled jobs. |

### Filters

`GET /v1/audit-events` and `GET /v1/audit-events/export` take the same optional query parameters. Together they narrow the result (AND).

| Parameter    | Type               | Description                                                                         |
| ------------ | ------------------ | ----------------------------------------------------------------------------------- |
| `action`     | string             | One action, or several separated by commas: `auth.login.failed,auth.account.locked` |
| `actorType`  | string             | `user`, `system` or `api_token`                                                     |
| `actorId`    | string (UUID)      | Events by this user or token                                                        |
| `actorEmail` | string             | Events whose actor email contains this text, ignoring case                          |
| `targetType` | string             | For example `user` or `sso_connection`                                              |
| `targetId`   | string             | Events about this user, connection or other target                                  |
| `from`       | string (date-time) | Events at or after this time. Include the offset: `2026-12-01T00:00:00Z`            |
| `to`         | string (date-time) | Events before this time (exclusive)                                                 |

## List events

`GET /v1/audit-events` returns events newest first, one page at a time.

### Request

```http
GET /v1/audit-events?limit=2
x-sfdh-user-id: 01970000-0000-7000-8000-00000000a001
```

| Parameter           | Type    | Description                                                                |
| ------------------- | ------- | -------------------------------------------------------------------------- |
| [filters](#filters) |         | Optional                                                                   |
| `limit`             | integer | Events per page, 1–200. Default 50.                                        |
| `cursor`            | string  | `nextCursor` from the previous page, as returned. Omit for the first page. |

### Response: 200 OK

```json
{
  "events": [
    {
      "id": "01a26aa9-7369-77c3-8046-fd6835862a8d",
      "occurredAt": "2026-12-12T14:30:19.743Z",
      "action": "user.invited",
      "actionLabel": "Invited a user",
      "actor": {
        "type": "user",
        "id": "01970000-0000-7000-8000-00000000a001",
        "email": "admin@acme.test"
      },
      "target": {
        "type": "user",
        "id": "01a2692b-d659-7692-81a2-68dab27453a8",
        "label": "jane.doe@acme.test"
      },
      "before": { "role": "developer" },
      "after": { "role": "developer", "email": "jane.doe@acme.test", "status": "invited" },
      "metadata": { "reinvite": true, "inviteExpiresAt": "2026-12-19T14:30:19.742Z" },
      "ip": "127.0.0.1",
      "userAgent": "curl/7.84.0",
      "requestId": "b349324a-6197-4464-bb36-ee1bc729a040"
    },
    {
      "id": "01a26aa9-728e-742a-9515-f70ff452d4f8",
      "occurredAt": "2026-12-12T14:30:19.525Z",
      "action": "user.role.changed",
      "actionLabel": "Changed a user’s role",
      "actor": {
        "type": "user",
        "id": "01970000-0000-7000-8000-00000000a001",
        "email": "admin@acme.test"
      },
      "target": {
        "type": "user",
        "id": "01970000-0000-7000-8000-00000000a003",
        "label": "dev@acme.test"
      },
      "before": { "role": "release_manager" },
      "after": { "role": "developer" },
      "metadata": null,
      "ip": "127.0.0.1",
      "userAgent": "curl/7.84.0",
      "requestId": "7b6abf38-61c3-4ca1-b968-c8b2ae4ffe33"
    }
  ],
  "nextCursor": "MjAyNi0xMi0xMlQxNDozMDoxOS41MjVafDAxYTI2YWE5LTcyOGUtNzQyYS05NTE1LWY3MGZmNDUyZDRmOA"
}
```

| Field        | Type           | Description                                                                        |
| ------------ | -------------- | ---------------------------------------------------------------------------------- |
| `events`     | array          | [Audit event objects](#audit-event-object), newest first.                          |
| `nextCursor` | string \| null | Pass as `cursor` to get older events. `null` on the last page. Treat it as opaque. |

### Errors

| Code          | Status | When                                                                     |
| ------------- | ------ | ------------------------------------------------------------------------ |
| `bad_request` | 400    | Unknown action, bad UUID or date, `from` not before `to`, or bad cursor. |

```json
{
  "error": {
    "code": "bad_request",
    "cause": "The request was not valid (action: contains an unknown action; GET /v1/audit-events/actions lists them).",
    "fix": "Correct the fields listed and try again.",
    "requestId": "a000e8a3-4577-420a-8fa8-f378ae4c96cb"
  }
}
```

## List actions

`GET /v1/audit-events/actions` returns every action that can appear in the log, with its display name. Use it to fill an action filter.

### Request

```http
GET /v1/audit-events/actions
x-sfdh-user-id: 01970000-0000-7000-8000-00000000a001
```

### Response: 200 OK

```json
{
  "actions": [
    { "action": "auth.login.succeeded", "label": "Signed in" },
    { "action": "auth.login.failed", "label": "Sign-in failed" },
    { "action": "auth.account.locked", "label": "Account locked after failed sign-ins" },
    { "action": "auth.logout", "label": "Signed out" },
    { "action": "auth.mfa.enrolled", "label": "Set up two-factor authentication" },
    { "action": "auth.mfa.recovery_code.used", "label": "Signed in with a recovery code" },
    {
      "action": "auth.mfa.recovery_codes.regenerated",
      "label": "Generated new recovery codes"
    },
    { "action": "auth.password_reset.completed", "label": "Reset their password" },
    { "action": "auth.password_reset.failed", "label": "Password reset failed" },
    { "action": "user.invited", "label": "Invited a user" },
    { "action": "user.invitation.accepted", "label": "Accepted an invitation" },
    { "action": "user.invitation.cancelled", "label": "Cancelled an invitation" },
    { "action": "user.deactivated", "label": "Deactivated a user" },
    { "action": "user.reactivated", "label": "Reactivated a user" },
    { "action": "user.role.changed", "label": "Changed a user’s role" },
    { "action": "user.sessions.revoked", "label": "Signed a user out everywhere" },
    { "action": "user.mfa.reset", "label": "Reset a user’s two-factor authentication" },
    { "action": "user.password_reset.requested", "label": "Issued a password reset link" },
    { "action": "sso_connection.created", "label": "Added an SSO connection" },
    { "action": "sso_connection.updated", "label": "Changed an SSO connection" },
    { "action": "sso_connection.deleted", "label": "Removed an SSO connection" },
    { "action": "audit_log.exported", "label": "Exported the audit log" }
  ]
}
```

| Field              | Type   | Description                      |
| ------------------ | ------ | -------------------------------- |
| `actions[].action` | string | Value for the `action` filter.   |
| `actions[].label`  | string | Plain-language name for display. |

## Export events

`GET /v1/audit-events/export` downloads every matching event, **oldest first**, as CSV or JSON. The export itself is recorded as an `audit_log.exported` event (who, which filters, how many events) before the file is sent.

### Request

```http
GET /v1/audit-events/export?format=csv&action=user.role.changed
x-sfdh-user-id: 01970000-0000-7000-8000-00000000a001
```

| Parameter           | Type   | Description               |
| ------------------- | ------ | ------------------------- |
| [filters](#filters) |        | Optional                  |
| `format`            | string | `csv` (default) or `json` |

### Response: 200 OK (CSV)

```http
HTTP/1.1 200 OK
content-type: text/csv; charset=utf-8
content-disposition: attachment; filename="audit-log-2026-12-12T143020Z.csv"
x-audit-event-count: 2
x-request-id: 6c93bc32-4c8e-4dbf-b3cc-a77d4bc0fe11
cache-control: no-store
```

```csv
occurredAt,action,actionLabel,actorType,actorId,actorEmail,targetType,targetId,targetLabel,before,after,metadata,ip,userAgent,requestId,id
2026-12-12T14:30:19.295Z,user.role.changed,Changed a user’s role,user,01970000-0000-7000-8000-00000000a001,admin@acme.test,user,01970000-0000-7000-8000-00000000a003,dev@acme.test,"{""role"":""developer""}","{""role"":""release_manager""}",,127.0.0.1,curl/7.84.0,cd478063-8665-4207-aea8-a1e4c6732dea,01a26aa9-71d1-700b-86f6-bc6c63f7cdd4
2026-12-12T14:30:19.525Z,user.role.changed,Changed a user’s role,user,01970000-0000-7000-8000-00000000a001,admin@acme.test,user,01970000-0000-7000-8000-00000000a003,dev@acme.test,"{""role"":""release_manager""}","{""role"":""developer""}",,127.0.0.1,curl/7.84.0,7b6abf38-61c3-4ca1-b968-c8b2ae4ffe33,01a26aa9-728e-742a-9515-f70ff452d4f8
```

| Header                | Description                                                            |
| --------------------- | ---------------------------------------------------------------------- |
| `content-disposition` | Always an attachment named `audit-log-<UTC timestamp>.csv` or `.json`. |
| `x-audit-event-count` | How many events the file holds.                                        |

The CSV starts with a UTF-8 byte-order mark so Excel reads it correctly. Columns are the [event fields](#audit-event-object) flattened: `actor.*` and `target.*` become `actorType`, `targetLabel` and so on; `before`, `after` and `metadata` are JSON text. A cell that starts with `=`, `+`, `-` or `@` gets a leading `'` so spreadsheets don't run it as a formula.

### Response: 200 OK (JSON)

`format=json` returns a JSON array of [audit event objects](#audit-event-object):

```json
[
  {
    "id": "01a26aa9-7369-77c3-8046-fd6835862a8d",
    "occurredAt": "2026-12-12T14:30:19.743Z",
    "action": "user.invited",
    "actionLabel": "Invited a user",
    "actor": {
      "type": "user",
      "id": "01970000-0000-7000-8000-00000000a001",
      "email": "admin@acme.test"
    },
    "target": {
      "type": "user",
      "id": "01a2692b-d659-7692-81a2-68dab27453a8",
      "label": "jane.doe@acme.test"
    },
    "before": { "role": "developer" },
    "after": { "role": "developer", "email": "jane.doe@acme.test", "status": "invited" },
    "metadata": { "reinvite": true, "inviteExpiresAt": "2026-12-19T14:30:19.742Z" },
    "ip": "127.0.0.1",
    "userAgent": "curl/7.84.0",
    "requestId": "b349324a-6197-4464-bb36-ee1bc729a040"
  }
]
```

### Errors

| Code          | Status | When                                                                                  |
| ------------- | ------ | ------------------------------------------------------------------------------------- |
| `bad_request` | 400    | Invalid filters, or more than 100,000 events match. The fix says to narrow the dates. |
