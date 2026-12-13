# Errors

Every error, from every endpoint, returns the same body. It always says what went wrong and what to do next, so the web app can show it to the user as is.

## Error body

```json
{
  "error": {
    "code": "forbidden",
    "cause": "Your role (viewer) cannot invite, change or deactivate users.",
    "fix": "Ask an admin in your workspace to do this, or to change your role.",
    "requestId": "8c64676f-11c3-44fb-9e62-4a2e6770921a"
  }
}
```

| Field             | Type   | Description                                                                                                                                             |
| ----------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `error.code`      | string | Machine-readable error type, from the table below. Branch on this, not on the text.                                                                     |
| `error.cause`     | string | What went wrong, in plain language. Safe to show to the user.                                                                                           |
| `error.fix`       | string | What the user can do next. Safe to show to the user.                                                                                                    |
| `error.requestId` | string | ID of this request (a UUID), also in the `x-request-id` header and on any audit event it wrote. Show it on 500 errors so users can quote it to support. |

## Error codes

| Code                             | HTTP | When                                                                                                                                     |
| -------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `bad_request`                    | 400  | Invalid JSON, or a field fails validation. `cause` lists the fields.                                                                     |
| `unauthenticated`                | 401  | No signed-in user, session ended (idle, signed out, expired), or the account is invited or deactivated                                   |
| `mfa_required`                   | 401  | Signed in with a password but the MFA code step isn't done                                                                               |
| `invalid_credentials`            | 401  | Wrong email or password                                                                                                                  |
| `invalid_mfa_code`               | 401  | Wrong or already-used authenticator code                                                                                                 |
| `mfa_code_required`              | 400  | Setting a new password from a reset link needs the authenticator code                                                                    |
| `sso_required`                   | 403  | The workspace enforces single sign-on for this user                                                                                      |
| `invitation_invalid`             | 404  | The invitation link is unknown, expired or used                                                                                          |
| `password_reset_invalid`         | 404  | The password reset link is unknown, expired, used or replaced by a newer one                                                             |
| `password_reset_cancelled`       | 410  | A wrong code was entered 5 times on this password reset link, so it was cancelled                                                        |
| `workspace_required`             | 409  | The email and password match several workspaces; send `workspace`                                                                        |
| `account_locked`                 | 429  | Too many failed sign-in attempts; wait 15 minutes                                                                                        |
| `forbidden`                      | 403  | The role lacks the permission, or the browser origin isn't allowed                                                                       |
| `not_found`                      | 404  | Unknown endpoint, or the record doesn't exist in your workspace                                                                          |
| `method_not_allowed`             | 405  | Wrong HTTP method                                                                                                                        |
| `conflict`                       | 409  | The action conflicts with the current state                                                                                              |
| `payload_too_large`              | 413  | The body is too large                                                                                                                    |
| `unsupported_media_type`         | 415  | The body isn't JSON                                                                                                                      |
| `my_domain_invalid`              | 400  | The My Domain given to connect an org isn't a `*.my.salesforce.com` host                                                                 |
| `my_domain_type_mismatch`        | 400  | The My Domain is a sandbox host for a production org, or the other way round                                                             |
| `salesforce_not_configured`      | 503  | The server has no Salesforce connected app (`SALESFORCE_CLIENT_ID`), so orgs can't be connected                                          |
| `org_check_unavailable`          | 503  | An org check couldn't be queued because the job queue isn't reachable                                                                    |
| `github_not_configured`          | 503  | The server has no GitHub App (`GITHUB_APP_SLUG`, client ID and secret), so it can't be installed                                         |
| `git_sync_unavailable`           | 503  | A repository sync couldn't be queued because the job queue isn't reachable                                                               |
| `webhook_signature_invalid`      | 401  | A GitHub webhook's `X-Hub-Signature-256` is missing or wrong                                                                             |
| `github_webhooks_not_configured` | 503  | The server has no `GITHUB_WEBHOOK_SECRET`, so GitHub webhooks are refused                                                                |
| `project_draft_not_found`        | 404  | The New project wizard isn't the caller's own open draft: expired (24 hours), finished, cancelled or someone else's                      |
| `name_taken`                     | 409  | Another project in the workspace has this name, ignoring case                                                                            |
| Project problem codes            | 400  | A project setting can't be used: `org_not_production`, `api_version_unsupported` and others; see [Projects](/api/projects#problem-codes) |
| `internal_error`                 | 500  | A server bug. The error is logged with its `requestId`.                                                                                  |

## Examples

**Validation (400).** `cause` lists each invalid field as `field: problem`, separated by `;`.

```json
{
  "error": {
    "code": "bad_request",
    "cause": "The request was not valid (email: must be a valid email address; role: must be one of admin, release_manager, developer, viewer).",
    "fix": "Correct the fields listed and try again.",
    "requestId": "31c25159-7748-40c2-8461-9fa1199fd002"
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
    "requestId": "81310eb5-1c71-42f4-ab6f-dc7c2e77eec2"
  }
}
```

Other `unauthenticated` causes: "You were signed out, either by you or by an admin in your workspace.", "You were signed out after 12 hours without activity.", "Your session has ended.", "Your invitation has not been accepted yet." and "Your account has been deactivated.", each with its own `fix`.

**MFA step not done (401).** The session is waiting for its authenticator code; send the user to the code screen.

```json
{
  "error": {
    "code": "mfa_required",
    "cause": "You have not finished signing in.",
    "fix": "Enter the 6-digit code from your authenticator app.",
    "requestId": "8a94641b-1a50-4106-993f-64039644174d"
  }
}
```

SSO problems happen during browser redirects, so they arrive as query parameters on the login page instead. See [SSO error codes](/api/auth#sso-error-codes). Connecting a Salesforce org works the same way: see [callback errors](/api/org-connections#callback-errors). So does installing the GitHub App: see [its callback errors](/api/git-connections#callback-errors).

**Not found (404).** Records in other workspaces return this too, so the API never reveals that they exist.

```json
{
  "error": {
    "code": "not_found",
    "cause": "The user was not found.",
    "fix": "Check the link or ID. It may have been removed, or it belongs to another workspace.",
    "requestId": "7cb97520-ddf1-4a5c-b5e8-93481d276628"
  }
}
```

**Server error (500).**

```json
{
  "error": {
    "code": "internal_error",
    "cause": "Something went wrong on our side.",
    "fix": "Try again. If it keeps happening, contact support and quote request ID 9ed1aafc-a010-4171-9c9b-ac7b14b2d332.",
    "requestId": "9ed1aafc-a010-4171-9c9b-ac7b14b2d332"
  }
}
```
