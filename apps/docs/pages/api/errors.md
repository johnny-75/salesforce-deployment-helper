# Errors

Every error, from every endpoint, returns the same body. It always says what went wrong and what to do next, so the web app can show it to the user as is.

## Error body

```json
{
  "error": {
    "code": "forbidden",
    "cause": "Your role (viewer) cannot invite users or change roles.",
    "fix": "Ask an admin in your workspace to do this, or to change your role.",
    "requestId": "req-c"
  }
}
```

| Field             | Type   | Description                                                                                    |
| ----------------- | ------ | ---------------------------------------------------------------------------------------------- |
| `error.code`      | string | Machine-readable error type, from the table below. Branch on this, not on the text.            |
| `error.cause`     | string | What went wrong, in plain language. Safe to show to the user.                                  |
| `error.fix`       | string | What the user can do next. Safe to show to the user.                                           |
| `error.requestId` | string | ID of this request in the server logs. Show it on 500 errors so users can quote it to support. |

## Error codes

| Code                     | HTTP | When                                                                   |
| ------------------------ | ---- | ---------------------------------------------------------------------- |
| `bad_request`            | 400  | Invalid JSON, or a field fails validation. `cause` lists the fields.   |
| `unauthenticated`        | 401  | No signed-in user, unknown user, or the account is invited or disabled |
| `forbidden`              | 403  | The role lacks the permission the endpoint needs                       |
| `not_found`              | 404  | Unknown endpoint, or the record doesn't exist in your workspace        |
| `method_not_allowed`     | 405  | Wrong HTTP method                                                      |
| `conflict`               | 409  | The action conflicts with the current state                            |
| `payload_too_large`      | 413  | The body is too large                                                  |
| `unsupported_media_type` | 415  | The body isn't JSON                                                    |
| `internal_error`         | 500  | A server bug. The error is logged with its `requestId`.                |

## Examples

**Validation (400).** `cause` lists each invalid field as `field: problem`, separated by `;`.

```json
{
  "error": {
    "code": "bad_request",
    "cause": "The request was not valid (email: must be a valid email address; role: must be one of admin, release_manager, developer, viewer).",
    "fix": "Correct the fields listed and try again.",
    "requestId": "req-a"
  }
}
```

**Not signed in (401).**

```json
{
  "error": {
    "code": "unauthenticated",
    "cause": "You are not signed in.",
    "fix": "Sign in and try again.",
    "requestId": "req-2"
  }
}
```

The other 401 messages are "Your invitation has not been accepted yet." and "Your account is disabled.", each with its own `fix`.

**Not found (404).** Records in other workspaces return this too, so the API never reveals that they exist.

```json
{
  "error": {
    "code": "not_found",
    "cause": "The user was not found.",
    "fix": "Check the link or ID. It may have been removed, or it belongs to another workspace.",
    "requestId": "req-4"
  }
}
```

**Server error (500).**

```json
{
  "error": {
    "code": "internal_error",
    "cause": "Something went wrong on our side.",
    "fix": "Try again. If it keeps happening, contact support and quote request ID req-7.",
    "requestId": "req-7"
  }
}
```
