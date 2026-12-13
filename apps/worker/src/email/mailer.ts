import { createTransport } from 'nodemailer';
import type { SmtpConfig } from './config.js';
import type { RenderedEmail } from './templates.js';

export interface OutgoingEmail extends RenderedEmail {
  to: string;
}

/** Sends one email. The sender address is fixed by the mailer, never by the caller. */
export interface Mailer {
  send(email: OutgoingEmail): Promise<{ messageId: string }>;
  close(): void;
}

/** What an SMTP failure tells us, without the message itself. */
export interface SmtpFailure {
  /** SMTP reply code (e.g. 550), when the server answered. */
  responseCode?: number | undefined;
  /** Nodemailer's error code (e.g. ECONNECTION, EAUTH). */
  code?: string | undefined;
  /** The mailbox's sending limit was reached: retrying today won't help, someone must act. */
  sendingLimit: boolean;
}

const SENDING_LIMIT = /limit|quota|too many|exceeded/i;

export function describeSmtpError(err: unknown): SmtpFailure {
  const e = (err ?? {}) as { responseCode?: unknown; code?: unknown; response?: unknown };
  const responseCode = typeof e.responseCode === 'number' ? e.responseCode : undefined;
  const response = typeof e.response === 'string' ? e.response : '';
  return {
    responseCode,
    code: typeof e.code === 'string' ? e.code : undefined,
    sendingLimit: responseCode !== undefined && responseCode >= 400 && SENDING_LIMIT.test(response),
  };
}

/**
 * A readable reason for a failed send. Some network errors (Node's AggregateError when every
 * address of a host refuses) have an empty message, so fall back to the inner errors and codes.
 */
export function smtpFailureReason(err: unknown): string {
  const e = (err ?? {}) as { message?: unknown; code?: unknown; errors?: unknown };
  const message = typeof e.message === 'string' ? e.message.trim() : '';
  if (message) return message;
  if (Array.isArray(e.errors) && e.errors.length > 0) {
    return e.errors.map((inner) => smtpFailureReason(inner)).join('; ');
  }
  if (typeof e.code === 'string') return e.code;
  return String(err) || 'unknown error';
}

export class SmtpMailer implements Mailer {
  readonly #transport;
  readonly #from: string;

  constructor(config: SmtpConfig) {
    this.#from = config.from;
    this.#transport = createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      ...(config.user && { auth: { user: config.user, pass: config.password ?? '' } }),
      // Plain connections only to a local catcher; anywhere else TLS must succeed.
      requireTLS: !config.secure && !['localhost', '127.0.0.1', 'mailpit'].includes(config.host),
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
      // Nodemailer's own logging would print message bodies, and so the link tokens.
      logger: false,
      debug: false,
    });
  }

  async send(email: OutgoingEmail): Promise<{ messageId: string }> {
    const info = await this.#transport.sendMail({
      from: this.#from,
      to: email.to,
      subject: email.subject,
      text: email.text,
      html: email.html,
      headers: { 'Auto-Submitted': 'auto-generated' },
    });
    return { messageId: info.messageId };
  }

  close(): void {
    this.#transport.close();
  }
}
