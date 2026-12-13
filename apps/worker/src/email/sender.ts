import { createHash } from 'node:crypto';
import { type Database, recordAuditEvent, SYSTEM_ACTOR } from '@sfdh/db';
import type { EmailJob, InvitationEmailJob } from '@sfdh/types';
import { describeSmtpError, type Mailer, smtpFailureReason } from './mailer.js';
import { redactTokens } from './redact.js';
import { renderInvitation } from './templates.js';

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
      inviterName: inviter?.name?.trim() || inviter?.email || `The ${tenant.name} admins`,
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
}
