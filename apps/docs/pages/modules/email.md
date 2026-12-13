# Email

The one channel every email the app sends goes through. The API never sends email during a request: it queues a job, and the worker sends it over SMTP with retries. The first email is the invitation; the self-service password reset and deploy notifications will use the same channel.

**Feature area:** Platform · **Code:** `apps/worker/src/email/`, `apps/api/src/email/`, `packages/types/src/email.ts`

## Prerequisites

- Redis (the `email` job queue) and the worker running.
- A mail server: Mailpit locally (in `docker-compose.yml`), Hostinger SMTP on staging and production.
- `APP_URL`, so links in emails point at the web app.

## How it works

1. A feature (today: [inviting a user](/modules/users#invitations)) saves its change, then queues an email job on the `email` queue. Queueing happens after the change commits and never fails the request: if Redis is down, the API says so (`email: "not_queued"`) and the change still stands.
2. The worker picks the job up, loads what the email shows from the database, renders it and sends it through the configured SMTP server.
3. A failed send is retried 8 times with exponential backoff (1, 2, 4 … 64 minutes, about 4 hours in total). The last failure writes an audit event.
4. A sent email writes an audit event too. Neither event holds the link.

### What every email looks like

- A plain-text and an HTML version (simple inline styles, readable without images).
- From one fixed sender, `EMAIL_FROM` (`no-reply@felizen.com` on staging and production). Callers can't change it.
- An `Auto-Submitted: auto-generated` header, so auto-replies aren't sent back.
- Never a password, MFA secret or recovery code: the templates have no field for them.

### The invitation email

Subject: `<inviter> invited you to <workspace> on Salesforce Prod Deployment Helper`. It shows the workspace name, who invited them (name and email), the role and what it allows, the one-time link and when it expires (7 days, in UTC).

Invitations from the [operator console](/modules/operator-console) (a new workspace's first admin, or a replacement admin) have no inviting admin. Their subject is `You're invited to <workspace> on Salesforce Prod Deployment Helper`, and an expired link points them to our support instead of an inviter.

Before sending, the worker checks the link is still the user's current one. If the user accepted, or the admin sent a new invitation (which replaces the link), the old email is dropped rather than sent. An expired link isn't sent either.

### The admin recovery notice

When an operator uses [emergency admin recovery](/modules/operator-console#emergency-admin-recovery), every active admin of the workspace gets `Emergency admin recovery on <workspace>`: which operator did what, for which admin, when, and how the operator says they confirmed the request, plus what to do if nobody asked (contact support; deactivate the admin or cancel the invitation on the Users page). The job holds only the workspace audit event's ID, no link. Each admin gets their own email, and each delivery is audited (`workspace.admin_recovery.notice_sent`), so a retry after a partial failure skips the admins already emailed.

### Links and secrets

- The job carries the link token, because the database keeps only its hash. Jobs are removed from Redis as soon as they finish or finally fail.
- Links are built from `APP_URL`: `<APP_URL>/invite/<token>`.
- Tokens never reach the logs: every email log line and SMTP error is passed through a redactor that replaces `/invite/<token>` and `/reset-password/<token>` with `[redacted]`, and Nodemailer's own logging is off.

### Daily sending limit

Hostinger limits how many emails a mailbox sends per day. When the mail server refuses a message for that reason (an SMTP 4xx/5xx reply mentioning a limit or quota), the worker logs an error starting `ALERT email_sending_limit:` and keeps retrying. The audit event of a final failure has `sendingLimit: true`. See the runbook: [When invitation emails don't arrive](/operations/deployment-runbook#when-invitation-emails-don-t-arrive).

## Setup

### Local

`docker compose up -d` starts Mailpit. The worker's defaults point at it (`localhost:1025`, no sign-in), so no settings are needed and nothing leaves your machine. Open the inbox at http://localhost:8025.

### Staging and production

Hostinger SMTP (`smtp.hostinger.com`, port 465 with TLS), mailbox `no-reply@felizen.com`. Set `SMTP_PASSWORD` in `/opt/sfdh/.env` and publish the SPF, DKIM and DMARC records: see the runbook step [Sending email](/operations/deployment-runbook#one-time-step-sending-email). In production the worker refuses to start without `SMTP_HOST`, `EMAIL_FROM` and `APP_URL`.

All settings: [Environment variables](/reference/environment) (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM`, `APP_URL`).

## Usage / API

There is no email endpoint. Features queue emails through the API's `EMAIL_QUEUE_TOKEN` provider:

```ts
await this.emails.enqueue({ template: 'invitation', tenantId, userId, token, requestId });
// → true if queued, false if the queue wasn't reachable (never throws)
```

To add an email: add a variant to `EmailJob` in `packages/types/src/email.ts`, a `render…` function in `apps/worker/src/email/templates.ts` (plain text and HTML), and a case in `EmailSender.send`.

Audit events: `user.invitation.email_sent` and `user.invitation.email_failed`, and `workspace.admin_recovery.notice_sent` and `.notice_failed` (see [Audit log](/modules/audit-log#what-is-recorded)).

## Testing

- `apps/worker/src/email/email.test.ts`: the invitation template (both versions, every field, HTML escaping, no secrets), UTC dates, token redaction, recognising the sending-limit refusal, readable failure reasons, and SMTP settings (Mailpit defaults, TLS on 465, required settings in production).
- `apps/worker/src/email/sender.test.ts` (needs the database): sends with the right content and audits without the link; skips replaced, accepted and expired invitations; throws so the queue retries and audits only the last failure; raises the sending-limit alert; never logs the token. The admin recovery notice reaches every active admin once, even across a retry.
- `apps/api/src/tenant-isolation.test.ts`: inviting queues the email with the same link; re-inviting queues a new one; the invitation still succeeds when the email can't be queued.
- By hand: with `docker compose up -d`, `pnpm dev` and the worker running, invite someone and open http://localhost:8025.

## Limitations and next steps

- Only invitations and the admin recovery notice are emailed so far. The self-service password reset and deploy notifications will use this channel.
- The sending-limit alert is a log line; it becomes a real alert once the platform has alerting.
- Emails are English only.
- Bounces go to `no-reply@felizen.com`, which receives mail through the existing MX (hostedemail.com); nobody reads them yet.
