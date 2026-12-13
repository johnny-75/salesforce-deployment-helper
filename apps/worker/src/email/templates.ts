import type { Role } from '@sfdh/types';

/** One rendered email. Every email has both a plain-text and an HTML version. */
export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export const PRODUCT_NAME = 'Salesforce Prod Deployment Helper';

const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  release_manager: 'Release manager',
  developer: 'Developer',
  viewer: 'Viewer',
};

const ROLE_SUMMARIES: Record<Role, string> = {
  admin: 'manage users, connections and settings, and do everything a release manager can',
  release_manager: 'run checks, approve releases and override blockers',
  developer: 'create releases and run checks',
  viewer: 'see releases, reports and the audit log',
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** "19 December 2026, 07:33 UTC": one unambiguous form, whatever the reader's locale. */
export function formatUtc(date: Date): string {
  const day = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
  }).format(date);
  return `${day}, ${time} UTC`;
}

/** Shared HTML frame: simple, inline styles only, readable without images. */
function layout(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;">
<tr><td style="padding:32px;font-size:15px;line-height:1.6;">
${bodyHtml}
</td></tr>
</table>
<p style="max-width:560px;margin:16px auto 0;font-size:12px;color:#6b7280;text-align:center;">${escapeHtml(PRODUCT_NAME)}</p>
</body>
</html>
`;
}

/** What the invitation shows. Deliberately no field for passwords, MFA secrets or codes. */
export interface InvitationEmailInput {
  workspaceName: string;
  /** The inviting admin's name, or their email when they have no name yet. */
  inviterName: string;
  inviterEmail: string | null;
  role: Role;
  inviteUrl: string;
  expiresAt: Date;
}

export function renderInvitation(input: InvitationEmailInput): RenderedEmail {
  const role = ROLE_LABELS[input.role];
  const inviter =
    input.inviterEmail && input.inviterEmail !== input.inviterName
      ? `${input.inviterName} (${input.inviterEmail})`
      : input.inviterName;
  const expires = formatUtc(input.expiresAt);
  const subject = `${input.inviterName} invited you to ${input.workspaceName} on ${PRODUCT_NAME}`;

  const text = [
    `${inviter} invited you to join the ${input.workspaceName} workspace on ${PRODUCT_NAME}.`,
    '',
    `Your role: ${role}. You will be able to ${ROLE_SUMMARIES[input.role]}.`,
    '',
    'Accept the invitation:',
    input.inviteUrl,
    '',
    `This link works once and expires on ${expires}. If it has expired, ask ${input.inviterName} to send a new invitation.`,
    '',
    "If you weren't expecting this invitation, you can ignore this email. Nothing happens unless you open the link.",
    '',
    `— ${PRODUCT_NAME}`,
    '',
  ].join('\n');

  const html = layout(
    subject,
    `<p style="margin:0 0 16px;">${escapeHtml(inviter)} invited you to join the <strong>${escapeHtml(input.workspaceName)}</strong> workspace on ${escapeHtml(PRODUCT_NAME)}.</p>
<p style="margin:0 0 24px;">Your role: <strong>${escapeHtml(role)}</strong>. You will be able to ${escapeHtml(ROLE_SUMMARIES[input.role])}.</p>
<p style="margin:0 0 24px;"><a href="${escapeHtml(input.inviteUrl)}" style="display:inline-block;padding:12px 20px;background:#0b5cad;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Accept invitation</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#4b5563;">Or paste this link into your browser:<br><a href="${escapeHtml(input.inviteUrl)}" style="color:#0b5cad;word-break:break-all;">${escapeHtml(input.inviteUrl)}</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#4b5563;">This link works once and expires on ${escapeHtml(expires)}. If it has expired, ask ${escapeHtml(input.inviterName)} to send a new invitation.</p>
<p style="margin:0;font-size:13px;color:#4b5563;">If you weren't expecting this invitation, you can ignore this email. Nothing happens unless you open the link.</p>`,
  );

  return { subject, text, html };
}
