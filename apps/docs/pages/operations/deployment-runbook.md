# Deployment runbook

Follow these steps for every deploy to the staging VPS. On the server, run commands from `/opt/sfdh`. `dc` stands for `docker compose -f docker-compose.prod.yml`.

## Before every deploy

Do these checks before you merge to `main`. A merge to `main` deploys to staging automatically.

1. **Run the checks locally.** All five must pass:
   - `pnpm format:check`
   - `pnpm lint`
   - `pnpm typecheck`
   - `pnpm test` (with Docker Compose running and `pnpm db:setup` done, so the database tests run)
   - `pnpm build`
2. **Review new migrations.** Open each new folder under `packages/db/prisma/migrations/` and check that:
   - every new table with `tenant_id` enables row-level security and has a `tenant_isolation` policy;
   - grants go to `sfdh_app`, and `DELETE` is granted only where the design allows it;
   - nothing drops or rewrites a column the deployed code still reads. Migrations run before the new containers start, so the old code briefly runs against the new schema.
3. **Check for new server settings.** Run `git diff <last-deployed-sha> -- deploy/.env.example`. Add every new variable to `/opt/sfdh/.env` **before** merging. A missing required variable stops the deploy.
4. **Check the pull request is green.** CI must pass lint, type-check, the database tests and the build.
5. **Note the current image tag** for rollback: `grep IMAGE_TAG .env` on the server.
6. **Back up the database** when the release has a migration: run `./backup-db.sh` and check that a new file appears in `backups/`.
7. **Update the docs.** The feature's module and API pages, the release notes and this runbook are part of the same pull request. See [Documenting a feature](/guide/writing-docs).

## One-time step: database role for tenant isolation

With tenant isolation, the api and worker connect to Postgres as `sfdh_api` instead of the owner `sfdh`, and each deploy runs a `migrate` step first. Do these steps once, before the first deploy that includes tenant isolation.

1. **Generate the password.** On your machine: `openssl rand -hex 32`.
2. **Add it to the server.**
   ```bash
   cd /opt/sfdh
   nano .env        # add: APP_DB_PASSWORD=<value from step 1>
   chmod 600 .env
   ```
3. **Check it's set.** `grep -c '^APP_DB_PASSWORD=.' .env` must print `1`. Otherwise the deploy fails with `set APP_DB_PASSWORD in .env`.
4. **Save it in your password manager.** The `migrate` step resets `sfdh_api` to this password on every deploy, so `.env` is the source of truth.
5. **Merge.** The first deploy creates the tables, the `sfdh_app` group and the `sfdh_api` role.
6. **Optional: demo data.** Creates the Acme and Globex tenants with one user per role. Never run it in production.
   ```bash
   dc run --rm migrate node node_modules/@sfdh/db/dist/cli.js seed
   ```

## One-time step: sign-in encryption key

Sign-in encrypts TOTP secrets and OIDC client secrets with `AUTH_ENCRYPTION_KEY`. The api refuses to start without it. Do these steps once, before the first deploy that includes sign-in.

1. **Generate the key.** On your machine: `openssl rand -base64 32`.
2. **Add it to the server.**
   ```bash
   cd /opt/sfdh
   nano .env        # add: AUTH_ENCRYPTION_KEY=<value from step 1>
   chmod 600 .env
   ```
3. **Check it's set.** `grep -c '^AUTH_ENCRYPTION_KEY=.' .env` must print `1`. Otherwise the deploy fails with `set AUTH_ENCRYPTION_KEY in .env`.
4. **Save it in your password manager.** If it's lost or changed, every user must re-enrol MFA (an admin resets each one) and admins must re-enter OIDC client secrets.
5. **Merge.** The deploy's `migrate` step adds the sign-in tables.
6. **Staging only: demo passwords.** So you can sign in to staging, give the demo users a password (only users without one get it):
   ```bash
   dc run --rm -e SEED_USER_PASSWORD='<at least 12 characters>' migrate \
     node node_modules/@sfdh/db/dist/cli.js seed
   ```
   Then sign in as `admin@acme.test` with that password and enrol an authenticator app. Never seed production.

## One-time step: token vault master key

The [token vault](/modules/token-vault) encrypts Salesforce and Git tokens with a key per workspace, and each workspace key is wrapped by `TOKEN_VAULT_MASTER_KEY`. The api and worker containers won't start without it. Do these steps once, **before merging** the release that adds the token vault.

1. **Generate the key.** On your machine: `openssl rand -base64 32`. Don't reuse `AUTH_ENCRYPTION_KEY`.
2. **Add it to the server.**
   ```bash
   cd /opt/sfdh
   nano .env        # add: TOKEN_VAULT_MASTER_KEY=<value from step 1>
   chmod 600 .env
   ```
3. **Check it's set.** `grep -c '^TOKEN_VAULT_MASTER_KEY=.' .env` must print `1`. Otherwise the deploy fails with `set TOKEN_VAULT_MASTER_KEY in .env`.
4. **Save it in your password manager**, separately from the database backups. If it's lost or changed, every stored token is unreadable and every org and repository must be reconnected. Anyone with both the key and a database backup can decrypt the tokens in it.
5. **Merge.** The deploy's `migrate` step adds the `tenant_keys` and `vault_secrets` tables.

## One-time step: Salesforce connected app

[Connecting Salesforce orgs](/modules/salesforce-orgs) uses one connected app for every customer org. Without it the release still deploys, but **Connect org** answers `salesforce_not_configured`. Do these steps once.

1. **Pick the app's home org.** A Salesforce org we own and keep (a Developer Edition org is fine), signed in as its admin.
2. **Create the app.** **Setup → App Manager → New Connected App** (or **External Client App Manager → New External Client App**):
   - Name `Salesforce Prod Deployment Helper`, contact email the team mailbox.
   - **Enable OAuth Settings.** Callback URLs, one per line:
     ```text
     https://staging.felizen.com/api/v1/org-connections/oauth/callback
     http://localhost:3000/v1/org-connections/oauth/callback
     ```
   - Selected scopes: **Manage user data via APIs (api)** and **Perform requests at any time (refresh_token, offline_access)**. Nothing else.
   - Tick **Require Proof Key for Code Exchange (PKCE) Extension for Supported Authorization Flows**. Keep **Require Secret for Web Server Flow** and **Require Secret for Refresh Token Flow** ticked.
3. **Set the policies.** **Manage → Edit Policies**: Permitted Users **All users may self-authorize**; Refresh Token Policy **Refresh token is valid until revoked**. Customers can tighten both in their own org.
4. **Wait up to 10 minutes**, then **Manage Consumer Details** and copy the consumer key and secret.
5. **Add them to the server.**
   ```bash
   cd /opt/sfdh
   nano .env        # add: SALESFORCE_CLIENT_ID=<consumer key>  and  SALESFORCE_CLIENT_SECRET=<consumer secret>
   chmod 600 .env
   ```
   Save the secret in the password manager too.
6. **Deploy** (or `dc up -d api worker` to pick up the new values), then check: `dc logs api | grep SalesforceOAuth` prints nothing (the warning `SALESFORCE_CLIENT_ID is not set` means it's missing).
7. **Connect a test org.** In the web app as an admin: **Settings → Salesforce orgs → Connect org**, choose a sandbox, approve. The org appears as `checking`, then `connected` with its username within a few seconds. `dc logs worker | grep "org "` shows the check.

If an approval fails with `connected_app_invalid`, the key or secret doesn't match the app. If customers' orgs block uninstalled connected apps, their Salesforce admin installs or pre-authorizes the app first.

### After deploying connection health

The release that adds org health checks and **Disconnect** needs no new settings. Its migration adds the `disconnected` org status, the API request columns and the `org_token_revocations` table. Then check:

1. `dc logs worker | grep "health sweep"` prints `org connections: listening for checks and revocations, health sweep every 6 hours`.
2. On the test org: **Disconnect** and confirm. Within a few seconds, `dc logs worker | grep "access revoked"` shows the revocation, and in Salesforce the app is gone from the user's **Connected Apps OAuth Usage**. The audit log shows `Disconnected a Salesforce org` then `Revoked the app’s access at Salesforce`.
3. Connect it again; it shows **API requests** after its check.

**Revocations that keep failing.** An `org_connection.revoke_failed` event with `final: false` means Salesforce couldn't be reached; the worker retries every 6 hours. To see what is still waiting:

```bash
dc exec -T postgres psql -U sfdh -d sfdh -c \
  "SELECT tenant_id, org_label, attempts, last_error->>'code' AS code, created_at FROM org_token_revocations ORDER BY created_at"
```

If one keeps failing with `revoke_refused`, ask the customer's Salesforce admin to revoke the app's access in **Setup → Connected Apps OAuth Usage**; the next try then finds the token unknown and finishes.

### After deploying releases

The release that adds releases and the release manifest needs no new settings. Its migration adds the `releases` and `release_components` tables and the project's last deployed commit columns. The worker reads code with the GitHub App credentials it already has (`contents: read`).

1. `dc logs worker | grep "manifest builds"` prints `releases: listening for manifest builds`.
2. Create a release on a test project. Within a few seconds the release page lists its components, and `dc logs worker | grep "release "` shows `… build 1: N components`.

If builds fail with `github_not_configured`, set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` on the worker (see the next section).

### After deploying production retrieval

The release that adds retrieving production metadata adds the `prod_retrievals`, `prod_retrieval_batches` and `prod_retrieval_components` tables (the deploy's `migrate` step) and a bucket, `S3_METADATA_BUCKET` (default `sfdh-metadata`, set in the compose file). No other new settings: the worker signs in with the Salesforce connected app it already has.

1. `dc logs worker | grep "prod retrievals"` prints `prod retrievals: listening, storing in bucket "sfdh-metadata"`. A `prod retrievals:` warning means the bucket or its expiry rule couldn't be set up: create the bucket, with a lifecycle rule that expires `tenants/` after `PROD_RETRIEVAL_RETENTION_DAYS` days, by hand.
2. On a release of a test project, choose **Retrieve from production**. Within a minute or two the **Production versions** panel says **Retrieved from production**, and `dc logs worker | grep "prod retrieval "` shows `batch 1/1 started (09S…)` and then `ready`.

If a retrieval stays **Paused**, the org has less than 10% of its daily API requests left; the panel says how many. It carries on by itself once more are free, and fails after 24 hours.

## One-time step: GitHub App

[Connecting GitHub repositories](/modules/github-repositories) uses one GitHub App for every customer. Without it the release still deploys, but **Install GitHub App** answers `github_not_configured`. Do these steps once, signed in to GitHub as an owner of the organization that will own the app.

1. **Create the app.** **Organization → Settings → Developer settings → GitHub Apps → New GitHub App**. A personal account works too (**your avatar → Settings → Developer settings → GitHub Apps**); prefer a company organization so the app doesn't depend on one person, and transfer it there later if needed (the app's **Advanced** tab → **Transfer ownership**).
   - Name `Salesforce Prod Deployment Helper` (the slug is in the app's public URL, `github.com/apps/<slug>`), homepage `https://staging.felizen.com`.
   - **Callback URL** `https://staging.felizen.com/api/v1/git-installations/github/callback`. Tick **Request user authorization (OAuth) during installation**; keep **Expire user authorization tokens** ticked. (The setup URL is then unused.)
   - **Webhook**: active, URL `https://staging.felizen.com/api/v1/webhooks/github`, secret from `openssl rand -hex 32`. SSL verification on.
   - **Repository permissions**: Contents **Read-only**, Metadata **Read-only**, Checks **Read and write**, Commit statuses **Read and write**. Nothing else, and no organization or account permissions.
   - **Subscribe to events**: none needed (installation events are always sent).
   - **Where can this GitHub App be installed?** **Any account**.
2. **Create the credentials.** On the app's page: note the **App ID**, the **Client ID** and the **slug** (the last part of the public URL `github.com/apps/<slug>`), **Generate a new client secret**, and **Generate a private key** (a `.pem` file downloads).
3. **Put the private key on one line.** The server reads it with `\n` between lines. On your own machine, in the folder with the `.pem`:
   - Git Bash, macOS or Linux: `awk 'NF {printf "%s\\n", $0}' <file>.pem`
   - Windows PowerShell (copies the line to the clipboard without printing it): `(Get-Content .\<file>.pem | Where-Object { $_ -ne '' }) -join '\n' | Set-Clipboard`

   The line starts with `-----BEGIN RSA PRIVATE KEY-----\n`, ends with `-----END RSA PRIVATE KEY-----\n`, and has no real line breaks.

4. **Add the settings to the server.** They go in `/opt/sfdh/.env` on the staging server, not in the repo's `.env.example` (that's for local development and is committed to Git):
   ```bash
   cd /opt/sfdh
   nano .env
   ```
   ```bash
   GITHUB_APP_SLUG=<slug>
   GITHUB_APP_ID=<App ID>
   GITHUB_APP_CLIENT_ID=<Client ID>
   GITHUB_APP_CLIENT_SECRET=<client secret>
   GITHUB_WEBHOOK_SECRET=<webhook secret from step 1>
   GITHUB_APP_PRIVATE_KEY="<the one-line key, in double quotes>"
   ```
   Save (`Ctrl+O`, `Enter`, `Ctrl+X`) and run `chmod 600 .env`. The api needs the slug, client ID and client secret; the worker needs the App ID and private key; webhooks need the webhook secret. Save the client secret, webhook secret and `.pem` in the password manager, then delete the downloaded `.pem`.
5. **Restart** with `dc up -d api worker` (or deploy), then check: `dc logs api | grep GitHubApp` and `dc logs worker | grep "git installations"` print no "not set" warnings.
6. **Check the install link.** In the web app as an admin, open **Settings → Repositories**. If it still shows "Connecting GitHub repositories is not set up on this server", click **Try again**; the message must go away. (Without the web app: `POST /api/v1/git-installations/github/start` as an admin returns an `installUrl` starting with `https://github.com/apps/<slug>/`.)
7. **Check the webhook.** On the app's **Advanced** tab, the first delivery (`ping`) shows `202` with `{"result":"pong"}`. A `401` means the webhook secret doesn't match.
8. **Install on a test repository.** In the web app as an admin: **Settings → Repositories → Install GitHub App**, choose **Only select repositories**, pick one, install and authorize. The installation appears and, within a few seconds, its repository. If the installation appears but its repository doesn't, the worker's App ID or private key is wrong. Remove the repository on GitHub (the installation's **Configure** page): it shows as removed after the webhook arrives.

If an install fails with `github_authorization_missing`, **Request user authorization (OAuth) during installation** is off. With `github_app_credentials_invalid`, the client ID or secret doesn't match; on syncs, the App ID or private key doesn't. To rotate the private key: generate a new one, update `.env`, restart the worker, then delete the old key on GitHub. In AWS, the key lives in Secrets Manager and is injected into the worker task as `GITHUB_APP_PRIVATE_KEY`.

## One-time step: audit export bucket

The worker copies each day's audit log to a bucket with Object Lock at 00:15 UTC. Object Lock can only be switched on when a bucket is created. Do these steps once, after the first deploy that includes the audit log.

1. **Merge.** The deploy's `migrate` step adds the audit tables. Until the bucket exists, the export job fails each night with `Audit export bucket "sfdh-audit" is missing or has no Object Lock` and retries. Nothing is lost: the next successful run catches up, up to 31 days per run.
2. **Create the bucket.** On the server:
   ```bash
   cd /opt/sfdh
   dc exec -T worker node dist/audit-export/cli.js create-bucket
   ```
   Expect `Bucket "sfdh-audit": created.` With real AWS S3, create the bucket in the console or with IaC instead, with **Object Lock enabled**, and set `S3_AUDIT_BUCKET` to its name.
3. **Check the retention settings.** `AUDIT_EXPORT_LOCK_MODE` must be `COMPLIANCE` (the default) and `AUDIT_EXPORT_RETENTION_DAYS` must match the retention you promise customers (default 365). In `COMPLIANCE` mode nobody can delete a locked file until it expires, so a wrong value can't be undone for files already written.
4. **Export now** instead of waiting for the night:
   ```bash
   dc exec -T worker node dist/audit-export/cli.js run
   ```
   It prints one line per workspace and day, then `Exported N day(s).`
5. **Verify a workspace's chain.**
   ```bash
   dc exec -T worker node dist/audit-export/cli.js verify <tenantId>
   ```
   Expect `Chain intact: N day(s) checked.` Anything else lists the broken days: treat it as a security incident.

## One-time step: sending email

The worker sends email (invitations first) over SMTP through Hostinger, from the mailbox `no-reply@felizen.com`. Do these steps once, **before merging** the release that adds email: the worker won't start without `SMTP_PASSWORD`, and the deploy stops at a missing variable.

1. **Create the mailbox.** In Hostinger hPanel → **Emails**, create `no-reply@felizen.com` (or open it if it exists) and set a long random password (`openssl rand -base64 24`).
2. **Add it to the server.** In `/opt/sfdh/.env`:
   ```bash
   SMTP_PASSWORD=<the mailbox password>
   ```
   The other settings default to Hostinger (`smtp.hostinger.com`, port 465 with TLS, `no-reply@felizen.com`). See [Environment variables](/reference/environment#server-settings).
3. **Publish the sender DNS records** for `felizen.com`, so the emails don't land in spam. `felizen.com` already receives mail elsewhere (MX at hostedemail.com): **keep that MX** and don't add a second SPF record.
   | Record                                                                     | Name                                                              | Value                                                                                                            |
   | -------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
   | TXT (SPF, replace the existing one)                                        | `felizen.com`                                                     | `v=spf1 include:_spf.hostedemail.com include:_spf.mail.hostinger.com ~all`                                       |
   | TXT or CNAME (DKIM)                                                        | as shown in hPanel → **Emails** → **Email authentication (DKIM)** | as shown there                                                                                                   |
   | TXT (DMARC)                                                                | `_dmarc.felizen.com`                                              | `v=DMARC1; p=none; rua=mailto:<a mailbox you read>` (move to `p=quarantine` once reports show SPF and DKIM pass) |
   | If a DMARC record already exists, keep it rather than adding a second one. |
4. **Check after the deploy.** `dc logs worker | grep "email:"` shows `email: sending through smtp.hostinger.com:465 as …`. Invite yourself to a test workspace; the email arrives within a minute and its headers (in Gmail: **Show original**) show `SPF: PASS`, `DKIM: PASS` and `DMARC: PASS`.

Hostinger limits how many emails one mailbox sends per day. If invitations ever come close to that, move to a bulk provider (for example Amazon SES): only the `SMTP_*` settings change.

## Deploy

### Automatic, on merge to `main`

1. CI runs format, lint, type-check, the database tests and the build.
2. CI pushes the api, worker, web and docs images to GHCR, tagged with the commit SHA.
3. The **Deploy to staging** job copies the Compose file, Caddyfile and scripts to `/opt/sfdh` and runs `deploy.sh`.
4. `deploy.sh`, in order:
   1. saves `IMAGE_TAG` to `.env`;
   2. pulls the new images, including `migrate`;
   3. starts Postgres and waits until it's healthy;
   4. runs `migrate` (migrations and the `sfdh_api` role). If it fails, the deploy stops and the old containers keep running;
   5. starts the new containers and waits up to 180 seconds for them to be healthy.
5. Watch **Actions → CI** in GitHub. The deploy is done when **Deploy to staging** is green.

### Manual, on the server

```bash
cd /opt/sfdh
echo <github-token-with-read:packages> | docker login ghcr.io -u <github-user> --password-stdin
IMAGE_TAG=<commit-sha> ./deploy.sh
docker logout ghcr.io
```

Use the full 40-character SHA. CI must already have pushed images for that commit.

## After every deploy

Run these within 15 minutes. If any check fails, roll back.

1. **The right version is running.** `grep IMAGE_TAG .env` shows the merged SHA.
2. **All containers are healthy.** In `dc ps`, caddy, web, docs, api, worker, postgres, redis and s3 show `healthy` or `running`, with no restart loops.
3. **Migrations applied.**
   ```bash
   dc exec -T postgres psql -U sfdh -c "SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY started_at DESC LIMIT 5"
   ```
   Every row needs a `finished_at`. An empty one means a migration failed part-way.
4. **The app role can't bypass security.**
   ```bash
   dc exec -T postgres psql -U sfdh -c "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'sfdh_api'"
   ```
   Expect one row with `f` in both columns.
5. **The API answers.** From your machine:
   - `curl -s https://staging.felizen.com/api/health` returns `{"status":"ok"}`.
   - `curl -s https://staging.felizen.com/api/v1/me` returns 401 with `"code":"unauthenticated"`. The auth guard is on and dev sign-in is off.
6. **The web app loads.** Open `https://staging.felizen.com`; the page renders with no console errors.
7. **The docs load.** Open `https://staging.felizen.com/docs/` and check the release notes show the feature you just shipped.
8. **The audit export is scheduled.** `dc logs worker | grep "audit export"` shows `audit export scheduled daily at 00:15 UTC`, not `audit export is off`.
   **SSO domain checks are running.** `dc logs worker | grep "sso domain"` shows `sso domain verification: listening for checks, re-checking hourly`.
   **Email is on.** `dc logs worker | grep "email:"` shows `email: sending through smtp.hostinger.com:465 …`, and no `ALERT email_sending_limit` lines.
   **GitHub is connected.** `dc logs api | grep GitHubApp` and `dc logs worker | grep "git installations"` show no "not set" warnings, and **Settings → Repositories** shows no "not set up on this server" message. On the GitHub App's **Advanced** tab, recent deliveries show `202`.
   **Org API versions are known.** After the release that added projects, open **Settings → Salesforce orgs** in each workspace you look after and click **Check again** on every org once, or ask its admins to. The check records the newest API version the org supports; until then a project on that org can't choose an API version (`api_version_unknown`) and uses the newest one only once it is known.
9. **The logs are clean.** `dc logs --since 15m api worker | grep -iE "error|unhandled"` shows no new errors.
10. **There's enough memory.** In `docker stats --no-stream`, api stays under 384 MB and worker under 1 GB.
11. **Record the deploy.** Post the SHA, the time and the results in the team channel.

## One-time step: SSO email domain verification (staging only)

The release that adds domain verification makes every existing SSO email domain `pending`, so until a domain is verified in DNS its users can't find SSO by typing their email (sign-in by workspace still works) and SSO enforcement is off. **Production starts clean:** its admins verify their domains in DNS. **On staging,** keep the existing demo and test domains working by marking them verified once, right after that deploy:

1. **Grandfather the domains.**
   ```bash
   dc exec api node node_modules/@sfdh/db/dist/cli.js grandfather-sso-domains --staging
   ```
   It prints each domain it verified and `Grandfathered <n> domain(s).` Each gets an `sso_domain.verified` audit event with the system as actor and `via: runbook`. Without `--staging` it refuses to run. Never run it in production.
2. **Check.** `POST https://staging.felizen.com/api/v1/auth/sso/discover` with an email at one of those domains returns `"sso": true`.

Locally, the same command is `pnpm --filter @sfdh/db exec tsx --env-file=../../.env src/cli.ts grandfather-sso-domains --staging`.

## When invitation emails don't arrive

The invitation itself always works: the admin can copy the link from the invite response and send it themselves. Then find out why the email didn't go:

1. **Did the worker try?** `dc logs --since 24h worker | grep "invitation email"`. Each attempt logs `sent`, `failed, will retry: <reason>` or `failed, giving up: <reason>`. Links are never logged. Failed emails are retried 8 times over about 4 hours.
2. **Was it the daily limit?** `dc logs --since 24h worker | grep "ALERT email_sending_limit"`. Hostinger refused mail because the mailbox's daily sending limit was reached. Emails go out again once the limit resets, if their retries haven't run out; tell the admins to send the links themselves until then, and plan the move to a bulk provider (see [sending email](#one-time-step-sending-email)).
3. **Other reasons.** `EAUTH`: `SMTP_PASSWORD` is wrong or the mailbox password changed; update `.env` and run `dc up -d worker`. `ECONNECTION` / `ETIMEDOUT`: Hostinger SMTP is unreachable from the server. A `550` naming the recipient: the address doesn't exist; ask the admin to check it.
4. **In the app.** A final failure is in the workspace's audit log as `user.invitation.email_failed`, with the reason. Sending the invitation again sends a new email.

## One-time step: first operator

The [operator console](/modules/operator-console) (`/operator`) is where we create customer workspaces. Operators are created only on the server; there is no signup.

1. **Create yourself.** After the deploy that adds the operator console:
   ```bash
   dc run --rm migrate node node_modules/@sfdh/db/dist/cli.js create-operator <your email> --name "<Your Name>"
   ```
   It prints a setup link valid for 24 hours. Running it again before the link is used prints a new one (the old one stops working).
2. **Set up.** Open the link, choose a password (at least 16 characters) and scan the QR code with an authenticator app. Sign-in always asks for a code; sessions end after 1 hour without activity.
3. **Add colleagues** the same way, and send each their link over a trusted channel.

Sample output (locally: `pnpm db:create-operator <email> --name "<Name>"`):

```text
Created operator olive@sfdh.local (valid until 2026-12-14T10:27:14.530Z):
http://localhost:8080/operator/setup/6xwQSv09AGDA78LycLmMw8CWDcXU0NdJa5XeWnBa0Nw
They open the link, choose a password and set up an authenticator app. Share it with them only, over a trusted channel.
```

**Operator lost their phone or password:** another operator runs `dc run --rm migrate node node_modules/@sfdh/db/dist/cli.js create-operator <email> --reset`. It clears the password and authenticator, ends their sessions and prints a new setup link. **Operator leaves:** `dc run --rm migrate node node_modules/@sfdh/db/dist/cli.js disable-operator <email>` ends their sessions and blocks sign-in at once. Both are in the operator audit log.

## When a workspace's admins are all locked out

Use **emergency admin recovery** in the operator console ([how it works](/modules/operator-console#emergency-admin-recovery)):

1. **Confirm who is asking** through a channel you already trust (the customer's known contact, a ticket from their verified domain). Write down how, for example the ticket number: the console requires it, and every admin of the workspace sees it in an email.
2. In the console, open the workspace's **Emergency admin recovery** and either reset an active admin's password and MFA, or invite a replacement admin (when no admin can be reached, or the only admin left the company).
3. **Send the link shown to that person only,** over the channel from step 1. A replacement admin also gets the invitation by email.
4. **Check it worked.** The workspace's audit log shows `auth.password_reset.completed` or `user.invitation.accepted`.

If the console itself is unavailable, use the command below instead.

## When the only admin forgets their password

Admins normally reset each other's passwords in the app, and operators use [emergency admin recovery](#when-a-workspace-s-admins-are-all-locked-out). This command is the fallback for when the operator console is unavailable: an operator issues the link from the server instead. The command applies the same rules as the app and writes a `user.password_reset.requested` audit event with the system as actor and `via: runbook`.

1. **Confirm who is asking.** Check through a channel you already trust (the customer's known contact, a ticket from their verified domain) that the request really comes from that admin. The link lets whoever holds it set the password.
2. **Issue the link.** On the server, with the workspace slug and the admin's email:
   ```bash
   dc exec api node node_modules/@sfdh/db/dist/cli.js reset-password <workspace> <email> [--reset-mfa]
   ```
   It prints the link and when it expires (1 hour). Errors say what's wrong, for example `No user … in workspace "…".`
   If they lost their phone as well, add `--reset-mfa`. That also clears their authenticator app (audit event `user.mfa.reset`, `via: runbook`), so no code is asked for and they set up a new app at their next sign-in.
3. **Send the link to the admin only,** over the trusted channel from step 1. Unless you used `--reset-mfa`, they also need a code from their authenticator app.
4. **Check it worked.** The admin signs in. The workspace's audit log shows `auth.password_reset.completed`.

Locally, the same command is `pnpm db:reset-password <workspace> <email> [--reset-mfa]`. Sample output:

```text
Password reset link for admin@acme.test (valid until 2026-12-13T03:03:49.042Z):
http://localhost:8080/reset-password/5_Uqz7U0FkolzqlMrtB8WT3lERLmgbjVgp0xCBv-BVA
No authenticator code is needed; they set up an authenticator app at their next sign-in.
Share the link with them only, over a trusted channel.
```

## Rollback

Redeploy the previous image tag. Restore the database only if a migration damaged data. Migrations aren't reversed automatically.

### Code-only rollback (the usual case)

1. Find the previous tag you noted, or the SHA of the previous green **Deploy to staging** run.
2. On the server, run the manual deploy with `IMAGE_TAG=<previous-sha>`.
3. Run the after-deploy checks again.
4. Revert the bad commit on `main` with `git revert`; otherwise the next merge redeploys it.

The older image runs against the newer schema, which works while migrations only add things. If the rollback's `migrate` step refuses to run because the database has migrations the older image doesn't know, use the database rollback.

### Database rollback (only when a migration broke data)

1. Stop the app: `dc stop api worker`.
2. Recreate the database from the backup taken before the deploy:
   ```bash
   dc exec -T postgres psql -U sfdh -d postgres -c "DROP DATABASE sfdh WITH (FORCE)" -c "CREATE DATABASE sfdh"
   gunzip -c backups/sfdh-<timestamp>.sql.gz | dc exec -T postgres psql -U sfdh sfdh
   ```
3. Deploy the previous tag: `IMAGE_TAG=<previous-sha> ./deploy.sh`.
4. Run the after-deploy checks again.
5. Fix the migration in a new commit. Never edit a migration that has already run on staging.

::: warning
The database rollback commands haven't been rehearsed yet. Try them once on staging before you need them.
:::
