# Token vault

The token vault stores every Salesforce and Git token the app holds, encrypted with a key unique to each workspace. A leak of one workspace's key exposes nothing of another, the database holds only ciphertext, and a token is decrypted only in memory, for the one job that uses it. Destroying a workspace's key makes all its tokens unreadable for good (crypto-shredding). Tokens are also removed from every log line.

**Feature area:** Connections · **Code:** `packages/token-vault`, tables in `packages/db`

## Prerequisites

- [Database and tenancy](/modules/database): the vault's tables use row-level security like every other tenant table.
- A key provider: `local` (default; a master key in the environment) or `aws-kms` (an AWS KMS key per workspace). See [Setup](#setup).

## How it works

### Key hierarchy

| Layer                | One per                     | Where it lives                                                                                      | Protects       |
| -------------------- | --------------------------- | --------------------------------------------------------------------------------------------------- | -------------- |
| Master key (`local`) | Deployment                  | `TOKEN_VAULT_MASTER_KEY` on the server, never in the database                                       | Workspace keys |
| Workspace key        | Workspace                   | `local`: `tenant_keys.key_ref`, encrypted by the master key. `aws-kms`: a KMS key, never leaves KMS | Data keys      |
| Data key             | Secret (new on every write) | Next to the ciphertext, wrapped by the workspace key                                                | One token      |

Every token is encrypted with AES-256-GCM under a fresh 256-bit data key (envelope encryption). The data key is wrapped by the workspace key and stored with the ciphertext; its plaintext is wiped from memory right after use. With `aws-kms`, KMS generates and unwraps data keys, so the workspace key never leaves KMS.

Each layer binds where it belongs as associated data (or, in KMS, the encryption context `tenant_id`):

- a workspace key only unwraps for its own workspace;
- a data key only unwraps for its own workspace;
- a ciphertext only decrypts for its own workspace, secret ID and purpose.

So a ciphertext or wrapped key copied to another row or workspace fails to decrypt, even inside the same database.

### What the database holds

`vault_secrets.ciphertext` is a vault envelope, never the token:

```text
vault1.<wrapped data key>.<iv>.<GCM tag>.<ciphertext>      (each part base64url)
```

| Table           | Columns                                                                                                  | App role rights                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `tenant_keys`   | `tenant_id` (key), `provider` (`local` or `aws_kms`), `key_ref`, `created_at`, `destroyed_at`            | `SELECT`, `INSERT`, and `UPDATE` of `key_ref` and `destroyed_at` only. No `DELETE`. |
| `vault_secrets` | `id`, `tenant_id`, `purpose` (e.g. `salesforce.refresh_token`), `ciphertext`, `created_at`, `updated_at` | `SELECT`, `INSERT`, `DELETE`, and `UPDATE` of `ciphertext` and `updated_at` only.   |

Both have a `tenant_isolation` RLS policy. A check constraint keeps a key either live (`key_ref` set) or destroyed (`key_ref` null, `destroyed_at` set). Rows that own a token (org and repo connections) keep the secret's ID, not the token.

### Who can decrypt

Writing and reading are separate entry points:

| Entry point                | Does                                                                                     | Who may import it                                   |
| -------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `@sfdh/token-vault`        | `TokenVault`: store, rotate and delete secrets; destroy a workspace key. Never decrypts. | Any server code (the API stores tokens it receives) |
| `@sfdh/token-vault/reveal` | `SecretReader`: decrypt a secret for the length of one job                               | `apps/worker` and `apps/api/src/auth/**` only       |
| `@sfdh/token-vault/redact` | Log redaction                                                                            | Everyone                                            |

ESLint enforces the `reveal` rule (`no-restricted-imports`). With `aws-kms`, IAM enforces it again: only the worker and auth task roles may call `kms:Decrypt` (see [AWS KMS](#aws-kms)).

### Decrypting for one job

```ts
import { SecretReader } from '@sfdh/token-vault/reveal';

const reader = new SecretReader(db, keyProviderFromEnv());
await reader.withSecret(tenantId, org.refreshTokenSecretId, async (refreshToken) => {
  await salesforce.refresh(refreshToken); // use it here; never store or return it
});
```

Each call reads the ciphertext under RLS, unwraps a data key, decrypts, wipes the data key, and runs the callback. Nothing is cached between jobs. While the callback runs, the token is registered with the log redactor, so it can't appear in any log line whatever its shape. The token is unregistered when the callback ends, even if it throws.

### Log redaction

`installLogRedaction()` runs first thing in the api and the worker. It rewrites everything the process writes to stdout and stderr: `console`, Nest's logger, Fastify and stack traces. It replaces:

- every secret a running job has decrypted;
- token-shaped values: Salesforce session IDs (`00D…!…`) and refresh tokens (`5Aep…`), GitHub (`ghp_`, `ghs_`, `gho_`, `ghu_`, `ghr_`, `github_pat_`), GitLab (`glpat-`, …) and Bitbucket (`ATBB…`, `ATCTT3x…`) tokens, JWTs, AWS access key IDs and PEM private keys;
- the value of secret-named fields (`access_token=`, `"refresh_token":`, `client_secret:`, `password=`, …), the credential after `Bearer` / `Basic` / `OAuth`, and passwords in URLs (`redis://user:…@`).

Each match becomes `[redacted]`. For structured payloads, such as an error tracker's `beforeSend` hook, `redactDeep(event)` returns a copy with secret-named keys (`authorization`, `refreshToken`, …) and token-shaped strings redacted.

```text
refreshing with refresh_token=[redacted]
Error: 401 for Bearer [redacted]
```

### Destroying a workspace's key

`vault.destroyTenantKey(tx, tenantId, actor)` crypto-shreds a workspace, for example when a customer leaves. In one transaction it:

1. clears `key_ref` and sets `destroyed_at`;
2. writes a `vault.tenant_key.destroyed` audit event (`metadata`: `provider`, `unreadableItems`);
3. destroys the key at the provider. `aws-kms` disables the key at once and schedules its deletion (7 days by default).

If the provider call fails, nothing changes. Afterwards every read fails with `tenant_key_destroyed`, and so does every new store.

### Errors

Readers get a `VaultError` with a `code`, a `cause` and a `fix`:

| `code`                  | Cause                                                                          | Next step                                                          |
| ----------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `secret_not_found`      | The stored credential no longer exists (or belongs to another workspace).      | Reconnect the org or repository.                                   |
| `secret_unreadable`     | Decryption failed: wrong key, tampered or moved ciphertext.                    | Reconnect the org or repository; contact support if it repeats.    |
| `tenant_key_destroyed`  | The workspace's key was destroyed.                                             | Support sets up a new key; then reconnect each org and repository. |
| `key_provider_mismatch` | The workspace's key is held by another provider than the server is set up for. | Set `TOKEN_VAULT_PROVIDER` to the provider that holds the keys.    |

## Setup

### Local

Nothing to do. Without `TOKEN_VAULT_MASTER_KEY` the `local` provider uses a fixed development key and logs a warning. Never use it for real tokens. Run `pnpm db:migrate` to add the tables.

### Staging (single server)

Staging uses the `local` provider with a master key in `/opt/sfdh/.env`. See the runbook step [Token vault master key](/operations/deployment-runbook#one-time-step-token-vault-master-key).

### AWS KMS

For production on AWS, set `TOKEN_VAULT_PROVIDER=aws-kms` and `AWS_REGION`. Credentials come from the ECS task role. Each workspace gets a key with alias `alias/sfdh/tenant/<workspace ID>` and tag `sfdh:tenant_id`.

The API task role stores tokens, so it can create keys and generate data keys, but it can't decrypt:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["kms:CreateKey", "kms:TagResource"], "Resource": "*" },
    {
      "Effect": "Allow",
      "Action": ["kms:CreateAlias"],
      "Resource": ["arn:aws:kms:*:*:alias/sfdh/tenant/*", "arn:aws:kms:*:*:key/*"]
    },
    {
      "Effect": "Allow",
      "Action": ["kms:GenerateDataKey"],
      "Resource": "arn:aws:kms:*:*:key/*",
      "Condition": { "StringLike": { "kms:EncryptionContext:tenant_id": "*" } }
    }
  ]
}
```

The worker and auth task roles also get `kms:Decrypt` on `arn:aws:kms:*:*:key/*` with the same `tenant_id` encryption-context condition. Whichever role offboards workspaces also gets `kms:DisableKey` and `kms:ScheduleKeyDeletion`. No other role gets `kms:Decrypt`. Every KMS call is logged in CloudTrail with its `tenant_id`.

### Environment

| Variable                               | Used by     | Description                                                                                  |
| -------------------------------------- | ----------- | -------------------------------------------------------------------------------------------- |
| `TOKEN_VAULT_PROVIDER`                 | api, worker | `local` (default) or `aws-kms`.                                                              |
| `TOKEN_VAULT_MASTER_KEY`               | api, worker | `local`: 32 bytes, base64. Required in production.                                           |
| `AWS_REGION`                           | api, worker | `aws-kms`: region of the workspace keys.                                                     |
| `TOKEN_VAULT_KMS_ALIAS_PREFIX`         | api, worker | `aws-kms`: alias prefix. Default `alias/sfdh/tenant/`.                                       |
| `TOKEN_VAULT_KMS_DELETION_WINDOW_DAYS` | api, worker | `aws-kms`: days (7–30) before a destroyed key is deleted. It is disabled at once. Default 7. |

## Usage

The vault has no HTTP endpoints. Connection modules call it:

```ts
import { keyProviderFromEnv, TokenVault } from '@sfdh/token-vault';

const vault = new TokenVault(keyProviderFromEnv());
await db.withTenant(tenantId, async (tx) => {
  const secretId = await vault.store(tx, tenantId, {
    purpose: 'salesforce.refresh_token',
    plaintext: refreshToken,
  });
  await tx.orgConnection.create({ data: { tenantId, refreshTokenSecretId: secretId /* … */ } });
});
```

| Method                                                  | Does                                                                                                                               |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `vault.store(tx, tenantId, { purpose, plaintext })`     | Encrypts and stores a secret; returns its ID. Creates the workspace key on first use. `purpose` is a dotted lower-case identifier. |
| `vault.replace(tx, tenantId, secretId, plaintext)`      | Rotates a secret's value with a new data key (e.g. a rotated refresh token).                                                       |
| `vault.delete(tx, tenantId, secretId)`                  | Deletes a secret. Returns `false` if it didn't exist.                                                                              |
| `vault.destroyTenantKey(tx, tenantId, actor, request?)` | Crypto-shreds the workspace (see above). Returns `false` if it had no live key.                                                    |
| `reader.withSecret(tenantId, secretId, fn)`             | Decrypts for the length of `fn` (worker and auth module only).                                                                     |

Store a secret in the same transaction as the row that points at it, so neither exists without the other.

## Testing

`packages/token-vault` has unit tests for the providers and redaction, and integration tests against a real database (`pnpm --filter @sfdh/token-vault test`; CI runs them). They prove that:

- the database holds only ciphertext: the token appears in no column in UTF-8, base64 or hex;
- every workspace has its own key, and every secret its own data key;
- each read unwraps a new data key (no cache), the data key is wiped afterwards, and the token is redacted while the job runs and released after, even when the job fails;
- another workspace can't read a secret, and a ciphertext moved to another row, workspace or purpose fails to decrypt;
- after `destroyTenantKey`, every token of the workspace is unreadable, new stores are refused, an audit event is written, and a restored key reference under another master key still decrypts nothing;
- two first stores racing create one workspace key;
- the app role can't delete a key or change a secret's owner or purpose;
- AWS KMS calls carry the `tenant_id` encryption context, and destroying a key disables it before scheduling deletion.

## Limitations and next steps

- **Master key rotation** (`local`) isn't built yet. Rotating means re-wrapping every `tenant_keys.key_ref`; data keys and ciphertexts stay as they are.
- **Database backups** with the `local` provider still hold a destroyed workspace's wrapped key until they expire. Its tokens stay readable to anyone holding both that backup and the master key. With `aws-kms`, deletion is final once the waiting period ends.
- **Strings can't be wiped** in JavaScript. The data key and decrypted bytes are zeroed, but the token string passed to a job lives until garbage collection. Keep it inside the callback.
- **No error tracker yet.** When Sentry is added, set `beforeSend: (event) => redactDeep(event)`.
- **Destroying a key** has no screen or command yet. It comes with workspace offboarding in the operator console.
