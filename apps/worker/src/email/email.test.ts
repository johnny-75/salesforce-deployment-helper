import { describe, expect, it } from 'vitest';
import { smtpConfigFromEnv } from './config.js';
import { describeSmtpError, smtpFailureReason } from './mailer.js';
import { redactTokens } from './redact.js';
import { formatUtc, renderInvitation } from './templates.js';

const TOKEN = 'Qx7a-Bc_9dEfGhIjKlMnOpQrStUvWxYz0123456789ab';

describe('renderInvitation', () => {
  const email = renderInvitation({
    workspaceName: 'Acme <Prod>',
    inviterName: 'Ada Admin',
    inviterEmail: 'ada@acme.test',
    role: 'release_manager',
    inviteUrl: `https://app.test/invite/${TOKEN}`,
    expiresAt: new Date('2026-12-20T07:33:30Z'),
  });

  it('has a subject, a plain-text and an HTML version', () => {
    expect(email.subject).toBe(
      'Ada Admin invited you to Acme <Prod> on Salesforce Prod Deployment Helper',
    );
    expect(email.text.length).toBeGreaterThan(0);
    expect(email.html).toMatch(/^<!doctype html>/);
  });

  it('shows the workspace, who invited them, the role, the link and when it expires', () => {
    for (const body of [email.text, email.html]) {
      expect(body).toContain('Ada Admin (ada@acme.test)');
      expect(body).toContain('Release manager');
      expect(body).toContain(`https://app.test/invite/${TOKEN}`);
      expect(body).toContain('20 December 2026, 07:33 UTC');
    }
    expect(email.text).toContain('the Acme <Prod> workspace');
  });

  it('escapes workspace and inviter names in the HTML', () => {
    expect(email.html).toContain('Acme &lt;Prod&gt;');
    expect(email.html).not.toContain('Acme <Prod>');
  });

  it('never mentions a password, MFA secret or recovery code', () => {
    for (const body of [email.subject, email.text, email.html]) {
      expect(body).not.toMatch(/password|secret|recovery code|otpauth/i);
    }
  });

  it('names the inviter once when they have no name', () => {
    const plain = renderInvitation({
      workspaceName: 'Acme',
      inviterName: 'ada@acme.test',
      inviterEmail: 'ada@acme.test',
      role: 'viewer',
      inviteUrl: 'https://app.test/invite/x',
      expiresAt: new Date('2026-12-20T00:00:00Z'),
    });
    expect(plain.text).toMatch(/^ada@acme\.test invited you/);
  });

  it('names no inviter when the invitation came from the operator console', () => {
    const fromOperator = renderInvitation({
      workspaceName: 'Northwind Traders',
      inviterName: null,
      inviterEmail: null,
      role: 'admin',
      inviteUrl: 'https://app.test/invite/x',
      expiresAt: new Date('2026-12-20T00:00:00Z'),
    });
    expect(fromOperator.subject).toBe(
      "You're invited to Northwind Traders on Salesforce Prod Deployment Helper",
    );
    for (const body of [fromOperator.text, fromOperator.html]) {
      expect(body).toContain("You've been invited to join");
      expect(body).toContain('contact Salesforce Prod Deployment Helper support');
      expect(body).not.toContain('null');
    }
  });
});

describe('formatUtc', () => {
  it('uses a 24-hour UTC time', () => {
    expect(formatUtc(new Date('2026-01-02T23:05:00Z'))).toBe('2 January 2026, 23:05 UTC');
  });
});

describe('redactTokens', () => {
  it('removes invitation and reset link tokens, and any listed secret', () => {
    const text = `failed for https://app.test/invite/${TOKEN} and /reset-password/abc_DEF-1 (${TOKEN})`;
    const out = redactTokens(text, TOKEN);
    expect(out).toBe(
      'failed for https://app.test/invite/[redacted] and /reset-password/[redacted] ([redacted])',
    );
  });
});

describe('describeSmtpError', () => {
  it('recognises a refusal because of the sending limit', () => {
    const err = Object.assign(new Error('Message failed'), {
      responseCode: 550,
      response: '550 5.4.6 Daily sending quota exceeded',
      code: 'EMESSAGE',
    });
    expect(describeSmtpError(err)).toEqual({
      responseCode: 550,
      code: 'EMESSAGE',
      sendingLimit: true,
    });
  });

  it('does not treat other failures as the sending limit', () => {
    expect(describeSmtpError(Object.assign(new Error('x'), { code: 'ECONNECTION' }))).toEqual({
      responseCode: undefined,
      code: 'ECONNECTION',
      sendingLimit: false,
    });
    const badMailbox = { responseCode: 550, response: '550 5.1.1 No such user' };
    expect(describeSmtpError(badMailbox).sendingLimit).toBe(false);
  });
});

describe('smtpConfigFromEnv', () => {
  it('defaults to the local Mailpit, so local email never leaves the machine', () => {
    expect(smtpConfigFromEnv({})).toMatchObject({
      host: 'localhost',
      port: 1025,
      secure: false,
      user: undefined,
      appUrl: 'http://localhost:8080',
    });
  });

  it('uses TLS on port 465 unless told otherwise', () => {
    const env = {
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.hostinger.com',
      SMTP_USER: 'no-reply@felizen.com',
      SMTP_PASSWORD: 'pw',
      EMAIL_FROM: 'SFDH <no-reply@felizen.com>',
      APP_URL: 'https://staging.felizen.com/',
    };
    expect(smtpConfigFromEnv(env)).toMatchObject({
      host: 'smtp.hostinger.com',
      port: 465,
      secure: true,
      appUrl: 'https://staging.felizen.com',
    });
    expect(smtpConfigFromEnv({ ...env, SMTP_PORT: '587' }).secure).toBe(false);
  });

  it('refuses to start in production without a mail server, sender and app URL', () => {
    expect(() => smtpConfigFromEnv({ NODE_ENV: 'production' })).toThrow(
      /SMTP_HOST, EMAIL_FROM, APP_URL not set/,
    );
  });

  it('refuses a user without a password, and a bad port', () => {
    expect(() => smtpConfigFromEnv({ SMTP_USER: 'u' })).toThrow(/SMTP_PASSWORD/);
    expect(() => smtpConfigFromEnv({ SMTP_PORT: 'abc' })).toThrow(/SMTP_PORT/);
  });
});

describe('smtpFailureReason', () => {
  it('uses the inner errors when the message is empty', () => {
    const refused = (address: string) =>
      Object.assign(new Error(`connect ECONNREFUSED ${address}:1025`), { code: 'ECONNREFUSED' });
    const err = Object.assign(new AggregateError([refused('::1'), refused('127.0.0.1')], ''), {
      code: 'ESOCKET',
    });
    expect(smtpFailureReason(err)).toBe(
      'connect ECONNREFUSED ::1:1025; connect ECONNREFUSED 127.0.0.1:1025',
    );
    expect(smtpFailureReason(Object.assign(new Error(''), { code: 'ETIMEDOUT' }))).toBe(
      'ETIMEDOUT',
    );
  });
});
