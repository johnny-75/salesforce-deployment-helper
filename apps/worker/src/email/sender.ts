import { createHash } from 'node:crypto';
import { type Database, recordAuditEvent, SYSTEM_ACTOR } from '@sfdh/db';
import type { AdminRecoveryNoticeEmailJob, EmailJob, InvitationEmailJob } from '@sfdh/types';
import { describeSmtpError, type Mailer, smtpFailureReason } from './mailer.js';
import { redactTokens } from './redact.js';
import { renderAdminRecoveryNotice, renderInvitation } from './templates.js';

/** Which try this is (1-based) and how many there are, from the queue. */
export interface EmailAttempt {
  attempt: number;
  maxAttempts: number;
}

export type EmailOutcome =
  | 'sent'
  /** The user is gone, accepted, or was sent a newer link: this one must not go out. */
  | 'superseded'
  /** The link expired before the email could be sent. */
  | 'expired';

/** An error safe to log and keep: link tokens removed. */
export class EmailSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailSendError';
  }
}

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Sends queued emails. The only code that talks to the mail server; the API just queues jobs.
 * Retries are the queue's job: a failed send throws, and the last failure is audited.
 */
export class EmailSender {
  constructor(
    private readonly db: Database,
    private readonly mailer: Mailer,
    private readonly appUrl: string,
    private readonly log: (message: string) => void = () => {},
    private readonly alert: (message: string) => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  async send(job: EmailJob, attempt: EmailAttempt): Promise<EmailOutcome> {
    switch (job.template) {
      case 'invitation':
        return this.sendInvitation(job, attempt);
      case 'admin_recovery_notice':
        return this.sendAdminRecoveryNotice(job, attempt);
    }
  }

  private async sendInvitation(
    job: InvitationEmailJob,
    attempt: EmailAttempt,
  ): Promise<EmailOutcome> {
    const found = await this.db.withTenant(job.tenantId, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: job.userId } });
      if (!user || user.status !== 'invited' || user.inviteTokenHash !== tokenHash(job.token)) {
        return null;
      }
      const tenant = await tx.tenant.findUnique({ where: { id: job.tenantId } });
      const inviter = user.invitedById
        ? await tx.user.findUnique({ where: { id: user.invitedById } })
        : null;
      return { user, tenant, inviter };
    });
    if (!found?.tenant) {
      this.log(`invitation email for user ${job.userId}: skipped, the link was replaced or used`);
      return 'superseded';
    }
    const { user, tenant, inviter } = found;
    if (!user.inviteExpiresAt || user.inviteExpiresAt <= this.now()) {
      this.log(`invitation email for user ${job.userId}: skipped, the link has expired`);
      return 'expired';
    }

    const email = renderInvitation({
      workspaceName: tenant.name,
      // No inviter: the invitation came from the operator console (first or replacement admin).
      inviterName: inviter ? inviter.name?.trim() || inviter.email : null,
      inviterEmail: inviter?.email ?? null,
      role: user.role,
      inviteUrl: `${this.appUrl}/invite/${job.token}`,
      expiresAt: user.inviteExpiresAt,
    });
    const target = { type: 'user', id: user.id, label: user.email };
    const request = { requestId: job.requestId };

    let messageId: string;
    try {
      ({ messageId } = await this.mailer.send({ to: user.email, ...email }));
    } catch (err) {
      const failure = describeSmtpError(err);
      const reason = redactTokens(smtpFailureReason(err), job.token).slice(0, 500);
      if (failure.sendingLimit) {
        this.alert(
          `email sending limit reached: the mail server refused an invitation email (SMTP ${failure.responseCode}). ` +
            'Emails are retried, but check the mailbox limit and consider a bulk email provider.',
        );
      }
      const final = attempt.attempt >= attempt.maxAttempts;
      if (final) {
        await this.db.withTenant(job.tenantId, (tx) =>
          recordAuditEvent(tx, {
            tenantId: job.tenantId,
            action: 'user.invitation.email_failed',
            actor: SYSTEM_ACTOR,
            request,
            target,
            metadata: {
              attempts: attempt.attempt,
              reason,
              smtpCode: failure.responseCode,
              errorCode: failure.code,
              sendingLimit: failure.sendingLimit,
            },
          }),
        );
      }
      this.log(
        `invitation email for user ${user.id}: attempt ${attempt.attempt}/${attempt.maxAttempts} failed` +
          `${final ? ', giving up' : ', will retry'}: ${reason}`,
      );
      throw new EmailSendError(reason);
    }

    await this.db.withTenant(job.tenantId, (tx) =>
      recordAuditEvent(tx, {
        tenantId: job.tenantId,
        action: 'user.invitation.email_sent',
        actor: SYSTEM_ACTOR,
        request,
        target,
        metadata: { messageId, attempts: attempt.attempt, inviteExpiresAt: user.inviteExpiresAt },
      }),
    );
    this.log(`invitation email for user ${user.id}: sent (attempt ${attempt.attempt})`);
    return 'sent';
  }
  /**
   * One email to each active admin. Each delivery is audited, and a retry skips admins already
   * emailed, so nobody gets the notice twice when one address fails.
   */
  private async sendAdminRecoveryNotice(
    job: AdminRecoveryNoticeEmailJob,
    attempt: EmailAttempt,
  ): Promise<EmailOutcome> {
    const found = await this.db.withTenant(job.tenantId, async (tx) => {
      const event = await tx.auditEvent.findUnique({ where: { id: job.auditEventId } });
      if (!event || event.action !== 'workspace.admin_recovery') return null;
      const tenant = await tx.tenant.findUnique({ where: { id: job.tenantId } });
      const admins = await tx.user.findMany({
        where: { role: 'admin', status: 'active' },
        orderBy: { createdAt: 'asc' },
      });
      const done = await tx.auditEvent.findMany({
        where: {
          action: 'workspace.admin_recovery.notice_sent',
          metadata: { path: ['recoveryEventId'], equals: job.auditEventId },
        },
        select: { targetId: true },
      });
      return { event, tenant, admins, done: new Set(done.map((d) => d.targetId)) };
    });
    if (!found?.tenant) {
      this.log(`admin recovery notice ${job.auditEventId}: skipped, the event was not found`);
      return 'superseded';
    }
    const { event, tenant, admins, done } = found;
    const meta = (event.metadata ?? {}) as Record<string, unknown>;
    const email = renderAdminRecoveryNotice({
      workspaceName: tenant.name,
      operatorEmail: event.actorEmail,
      occurredAt: event.occurredAt,
      kind: meta.recovery === 'password_reset' ? 'password_reset' : 'admin_invited',
      adminEmail: event.targetLabel ?? 'an admin',
      confirmation: typeof meta.confirmation === 'string' ? meta.confirmation : '(not recorded)',
      usersUrl: `${this.appUrl}/users`,
    });
    const request = { requestId: job.requestId };

    const failures: string[] = [];
    let sent = 0;
    for (const admin of admins) {
      if (done.has(admin.id)) continue;
      const target = { type: 'user', id: admin.id, label: admin.email };
      try {
        const { messageId } = await this.mailer.send({ to: admin.email, ...email });
        sent += 1;
        await this.db.withTenant(job.tenantId, (tx) =>
          recordAuditEvent(tx, {
            tenantId: job.tenantId,
            action: 'workspace.admin_recovery.notice_sent',
            actor: SYSTEM_ACTOR,
            request,
            target,
            metadata: { recoveryEventId: job.auditEventId, messageId, attempts: attempt.attempt },
          }),
        );
      } catch (err) {
        const failure = describeSmtpError(err);
        const reason = smtpFailureReason(err).slice(0, 500);
        failures.push(reason);
        if (failure.sendingLimit) {
          this.alert(
            `email sending limit reached: the mail server refused an admin recovery notice (SMTP ${failure.responseCode}).`,
          );
        }
        if (attempt.attempt >= attempt.maxAttempts) {
          await this.db.withTenant(job.tenantId, (tx) =>
            recordAuditEvent(tx, {
              tenantId: job.tenantId,
              action: 'workspace.admin_recovery.notice_failed',
              actor: SYSTEM_ACTOR,
              request,
              target,
              metadata: {
                recoveryEventId: job.auditEventId,
                attempts: attempt.attempt,
                reason,
                smtpCode: failure.responseCode,
                errorCode: failure.code,
              },
            }),
          );
        }
      }
    }
    if (failures.length > 0) {
      const final = attempt.attempt >= attempt.maxAttempts;
      this.log(
        `admin recovery notice ${job.auditEventId}: ${failures.length} of ${admins.length - done.size} failed on attempt ${attempt.attempt}/${attempt.maxAttempts}` +
          `${final ? ', giving up' : ', will retry'}: ${failures[0]}`,
      );
      throw new EmailSendError(failures[0] ?? 'send failed');
    }
    this.log(`admin recovery notice ${job.auditEventId}: sent to ${sent} admin(s)`);
    return 'sent';
  }
}
