import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Database } from '@sfdh/db';
import type { InvitationEmailJob } from '@sfdh/types';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Mailer, OutgoingEmail } from './mailer.js';
import { EmailSendError, EmailSender } from './sender.js';

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

/** Records what would have been sent; fails with `nextError` when set. */
class FakeMailer implements Mailer {
  sent: OutgoingEmail[] = [];
  nextError: unknown = null;

  async send(email: OutgoingEmail): Promise<{ messageId: string }> {
    if (this.nextError) throw this.nextError;
    this.sent.push(email);
    return { messageId: `<${this.sent.length}@test>` };
  }

  close(): void {}
}

describe.skipIf(!appUrl || !ownerUrl)('invitation emails', () => {
  const run = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const adminId = randomUUID();
  let owner: pg.Client;
  let db: Database;
  let mailer: FakeMailer;
  let logs: string[];
  let alerts: string[];
  let sender: EmailSender;
  const now = new Date('2026-12-13T10:00:00Z');
  const once = { attempt: 1, maxAttempts: 8 };

  /** Invites a user the way the API does; returns the job the API would queue. */
  async function invite(
    email: string,
    expiresAt = new Date(now.getTime() + 7 * 86_400_000),
    existingId?: string,
  ): Promise<InvitationEmailJob> {
    const token = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(token).digest('hex');
    const id = existingId ?? randomUUID();
    await owner.query(
      `INSERT INTO users (id, tenant_id, email, role, status, invited_by_id, invite_token_hash,
                          invite_expires_at, updated_at)
       VALUES ($1, $2, $3, 'developer', 'invited', $4, $5, $6, now())
       ON CONFLICT (id) DO UPDATE SET invite_token_hash = $5, invite_expires_at = $6`,
      [id, tenantId, email, adminId, hash, expiresAt],
    );
    return { template: 'invitation', tenantId, userId: id, token, requestId: `req-${run}` };
  }

  async function events(action: string) {
    const { rows } = await owner.query(
      `SELECT actor_type, target_id, target_label, metadata, request_id FROM audit_events
       WHERE tenant_id = $1 AND action = $2 ORDER BY occurred_at`,
      [tenantId, action],
    );
    return rows as {
      actor_type: string;
      target_id: string;
      target_label: string;
      metadata: Record<string, unknown>;
      request_id: string | null;
    }[];
  }

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, 'Acme Corp', now())`,
      [tenantId, `email-${run}`],
    );
    await owner.query(
      `INSERT INTO users (id, tenant_id, email, name, role, status, updated_at)
       VALUES ($1, $2, $3, 'Ada Admin', 'admin', 'active', now())`,
      [adminId, tenantId, `ada-${run}@acme.test`],
    );
    db = new Database({ url: appUrl ?? '' });
  });

  beforeEach(() => {
    mailer = new FakeMailer();
    logs = [];
    alerts = [];
    sender = new EmailSender(
      db,
      mailer,
      'https://app.test',
      (m) => logs.push(m),
      (m) => alerts.push(m),
      () => now,
    );
  });

  afterAll(async () => {
    await db?.close();
    // Audit events are append-only and stay; the rest can go.
    await owner?.query('DELETE FROM users WHERE tenant_id = $1', [tenantId]);
    await owner?.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await owner?.end();
  });

  it('emails the link with the workspace, inviter and role, and audits it without the link', async () => {
    const job = await invite(`new-${run}@acme.test`);
    expect(await sender.send(job, once)).toBe('sent');

    expect(mailer.sent).toHaveLength(1);
    const [email] = mailer.sent;
    expect(email?.to).toBe(`new-${run}@acme.test`);
    expect(email?.subject).toBe(
      'Ada Admin invited you to Acme Corp on Salesforce Prod Deployment Helper',
    );
    expect(email?.text).toContain(`https://app.test/invite/${job.token}`);
    expect(email?.text).toContain(`Ada Admin (ada-${run}@acme.test)`);
    expect(email?.text).toContain('Developer');
    expect(email?.text).toContain('20 December 2026, 10:00 UTC');

    const [sent] = (await events('user.invitation.email_sent')).filter(
      (e) => e.target_id === job.userId,
    );
    expect(sent).toMatchObject({
      actor_type: 'system',
      target_label: `new-${run}@acme.test`,
      request_id: `req-${run}`,
      metadata: { messageId: '<1@test>', attempts: 1 },
    });
    expect(JSON.stringify(sent)).not.toContain(job.token);
    expect(logs.join('\n')).not.toContain(job.token);
  });

  it('does not send a link that was replaced by a newer invitation', async () => {
    const first = await invite(`again-${run}@acme.test`);
    const second = await invite(`again-${run}@acme.test`, undefined, first.userId);

    expect(await sender.send(first, once)).toBe('superseded');
    expect(await sender.send(second, once)).toBe('sent');
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.text).toContain(second.token);
  });

  it('does not send once the invitation is accepted, or the link has expired', async () => {
    const accepted = await invite(`accepted-${run}@acme.test`);
    await owner.query(
      `UPDATE users SET status = 'active', invite_token_hash = NULL WHERE id = $1`,
      [accepted.userId],
    );
    expect(await sender.send(accepted, once)).toBe('superseded');

    const expired = await invite(`expired-${run}@acme.test`, new Date(now.getTime() - 1000));
    expect(await sender.send(expired, once)).toBe('expired');
    expect(mailer.sent).toHaveLength(0);
  });

  it('throws so the queue retries, and audits only the last failed attempt', async () => {
    const job = await invite(`down-${run}@acme.test`);
    // A server that echoes the message back must not leak the token into logs or the audit log.
    mailer.nextError = Object.assign(
      new Error(`Connection refused while sending https://app.test/invite/${job.token}`),
      { code: 'ECONNECTION' },
    );

    const attempt = sender.send(job, { attempt: 1, maxAttempts: 2 });
    await expect(attempt).rejects.toBeInstanceOf(EmailSendError);
    await expect(attempt).rejects.not.toThrow(job.token);
    expect(await events('user.invitation.email_failed')).toHaveLength(0);

    await expect(sender.send(job, { attempt: 2, maxAttempts: 2 })).rejects.toThrow(
      /Connection refused/,
    );
    const failed = await events('user.invitation.email_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      actor_type: 'system',
      target_id: job.userId,
      request_id: `req-${run}`,
      metadata: { attempts: 2, errorCode: 'ECONNECTION', sendingLimit: false },
    });
    expect(JSON.stringify(failed[0])).not.toContain(job.token);
    expect(logs.join('\n')).not.toContain(job.token);
    expect(alerts).toHaveLength(0);
  });

  it('raises an alert when the mailbox sending limit is reached', async () => {
    const job = await invite(`limit-${run}@acme.test`);
    mailer.nextError = Object.assign(new Error('Message failed'), {
      responseCode: 550,
      response: '550 5.4.6 Daily sending quota exceeded',
    });
    await expect(sender.send(job, once)).rejects.toThrow(EmailSendError);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/sending limit/);
  });
});

describe.skipIf(!appUrl || !ownerUrl)('admin recovery notice emails', () => {
  const run = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const admins = [randomUUID(), randomUUID()];
  const disabledAdmin = randomUUID();
  const developer = randomUUID();
  const eventId = randomUUID();
  let owner: pg.Client;
  let db: Database;
  const now = new Date('2026-12-13T10:00:00Z');

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, 'Locked Inc', now())`,
      [tenantId, `notice-${run}`],
    );
    await owner.query(
      `INSERT INTO users (id, tenant_id, email, role, status, created_at, updated_at) VALUES
       ($1, $5, $6, 'admin', 'active', now() - interval '2 days', now()),
       ($2, $5, $7, 'admin', 'active', now() - interval '1 day', now()),
       ($3, $5, $8, 'admin', 'disabled', now(), now()),
       ($4, $5, $9, 'developer', 'active', now(), now())`,
      [
        ...admins,
        disabledAdmin,
        developer,
        tenantId,
        `a1-${run}@locked.test`,
        `a2-${run}@locked.test`,
        `gone-${run}@locked.test`,
        `dev-${run}@locked.test`,
      ],
    );
    await owner.query(
      `INSERT INTO audit_events (id, tenant_id, action, actor_type, actor_id, actor_email,
                                 target_type, target_id, target_label, metadata)
       VALUES ($1, $2, 'workspace.admin_recovery', 'operator', $3, 'ops@sfdh.test', 'user', $4, $5, $6)`,
      [
        eventId,
        tenantId,
        randomUUID(),
        admins[0],
        `a1-${run}@locked.test`,
        JSON.stringify({ recovery: 'password_reset', confirmation: 'Ticket SUP-1234 <b>' }),
      ],
    );
    db = new Database({ url: appUrl ?? '' });
  });

  afterAll(async () => {
    await db?.close();
    await owner?.query('DELETE FROM users WHERE tenant_id = $1', [tenantId]);
    await owner?.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await owner?.end();
  });

  it('emails every active admin once, even when a retry follows a partial failure', async () => {
    const job = { template: 'admin_recovery_notice', tenantId, auditEventId: eventId } as const;
    // First try: the second admin's address fails.
    const flaky = new (class extends FakeMailer {
      override async send(email: Parameters<Mailer['send']>[0]) {
        if (email.to.startsWith('a2-'))
          throw Object.assign(new Error('mailbox busy'), { responseCode: 451 });
        return super.send(email);
      }
    })();
    const first = new EmailSender(
      db,
      flaky,
      'https://app.test',
      () => {},
      () => {},
      () => now,
    );
    await expect(first.send(job, { attempt: 1, maxAttempts: 8 })).rejects.toThrow(EmailSendError);
    expect(flaky.sent.map((e) => e.to)).toEqual([`a1-${run}@locked.test`]);

    const mailer = new FakeMailer();
    const retry = new EmailSender(
      db,
      mailer,
      'https://app.test',
      () => {},
      () => {},
      () => now,
    );
    expect(await retry.send(job, { attempt: 2, maxAttempts: 8 })).toBe('sent');
    expect(mailer.sent.map((e) => e.to)).toEqual([`a2-${run}@locked.test`]);

    const [email] = mailer.sent;
    expect(email?.subject).toBe('Emergency admin recovery on Locked Inc');
    expect(email?.text).toContain('ops@sfdh.test');
    expect(email?.text).toContain(`password reset link for a1-${run}@locked.test`);
    expect(email?.text).toContain('Ticket SUP-1234 <b>');
    expect(email?.html).toContain('Ticket SUP-1234 &lt;b&gt;');
    expect(email?.text).toContain('https://app.test/users');

    const { rows } = await owner.query(
      `SELECT target_id FROM audit_events WHERE tenant_id = $1
       AND action = 'workspace.admin_recovery.notice_sent' ORDER BY occurred_at`,
      [tenantId],
    );
    expect(rows.map((r) => r.target_id)).toEqual(admins);
  });
});
