import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { OPERATOR_SETUP_TTL_MS } from './operators.js';
import { uuidv7 } from './uuid.js';

/**
 * local@label.label…: domain labels can't contain a dot, so each dot is the only place one label
 * ends and the next begins. No two quantifiers can match the same characters, so matching takes
 * linear time whatever the input (no polynomial backtracking on long strings without an `@`).
 */
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const MAX_EMAIL_LENGTH = 254;

export interface CreatedOperator {
  email: string;
  token: string;
  expiresAt: Date;
  /** `link_replaced`: the operator had not set up yet; the earlier link stops working. */
  outcome: 'created' | 'link_replaced' | 'reset';
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

async function withOwner<T>(ownerUrl: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

async function audit(
  client: pg.Client,
  action: string,
  operator: { id: string; email: string },
  metadata: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO operator_audit_events (id, action, target_type, target_id, target_label, metadata)
     VALUES ($1, $2, 'operator', $3, $4, $5)`,
    [uuidv7(), action, operator.id, operator.email, JSON.stringify({ via: 'cli', ...metadata })],
  );
}

/**
 * Creates an operator, or prints a new setup link for one who has not set up yet. An operator who
 * has set up gets a new link only with `reset`, which also clears their password and
 * authenticator and ends their sessions (lost phone, forgotten password).
 */
export async function createOperator(
  ownerUrl: string,
  input: { email: string; name?: string; reset: boolean },
): Promise<CreatedOperator> {
  const email = input.email.trim().toLowerCase();
  // Length first, so the pattern only ever sees short input.
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL.test(email)) {
    throw new Error(`"${input.email}" is not a valid email address.`);
  }
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + OPERATOR_SETUP_TTL_MS);

  return withOwner(ownerUrl, async (client) => {
    const { rows } = await client.query<{
      id: string;
      password_hash: string | null;
      disabled_at: Date | null;
    }>('SELECT id, password_hash, disabled_at FROM operators WHERE email = $1 FOR UPDATE', [email]);
    const existing = rows[0];

    if (!existing) {
      const id = uuidv7();
      await client.query(
        `INSERT INTO operators (id, email, name, setup_token_hash, setup_expires_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())`,
        [id, email, input.name?.trim() || null, tokenHash(token), expiresAt],
      );
      await audit(client, 'operator.created', { id, email }, { expiresAt });
      return { email, token, expiresAt, outcome: 'created' };
    }

    const setUp = existing.password_hash !== null;
    if (setUp && !input.reset) {
      throw new Error(
        `${email} is already an operator and has set up their sign-in. To clear their password and authenticator app (lost phone), run again with --reset.`,
      );
    }
    // Re-enables a disabled operator too: running the command again is the deliberate way back.
    await client.query(
      `UPDATE operators SET
         password_hash = NULL, mfa_secret = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
         failed_logins = 0, locked_until = NULL, disabled_at = NULL,
         setup_token_hash = $2, setup_expires_at = $3,
         name = COALESCE($4, name), updated_at = now()
       WHERE id = $1`,
      [existing.id, tokenHash(token), expiresAt, input.name?.trim() || null],
    );
    const revoked = await client.query(
      `UPDATE operator_sessions SET revoked_at = now() WHERE operator_id = $1 AND revoked_at IS NULL`,
      [existing.id],
    );
    await audit(
      client,
      setUp ? 'operator.setup_reset' : 'operator.created',
      { id: existing.id, email },
      {
        expiresAt,
        replacedEarlierLink: true,
        reenabled: existing.disabled_at !== null,
        revokedSessions: revoked.rowCount ?? 0,
      },
    );
    return { email, token, expiresAt, outcome: setUp ? 'reset' : 'link_replaced' };
  });
}

/** Stops an operator signing in: their setup link is cancelled and every session ends. */
export async function disableOperator(
  ownerUrl: string,
  rawEmail: string,
): Promise<{ revokedSessions: number }> {
  const email = rawEmail.trim().toLowerCase();
  return withOwner(ownerUrl, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `UPDATE operators SET disabled_at = COALESCE(disabled_at, now()), setup_token_hash = NULL,
         setup_expires_at = NULL, updated_at = now()
       WHERE email = $1 RETURNING id`,
      [email],
    );
    const operator = rows[0];
    if (!operator) throw new Error(`No operator ${email}.`);
    const revoked = await client.query(
      `UPDATE operator_sessions SET revoked_at = now() WHERE operator_id = $1 AND revoked_at IS NULL`,
      [operator.id],
    );
    const revokedSessions = revoked.rowCount ?? 0;
    await audit(client, 'operator.disabled', { id: operator.id, email }, { revokedSessions });
    return { revokedSessions };
  });
}
