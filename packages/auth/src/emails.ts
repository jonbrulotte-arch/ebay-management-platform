/** Invitation and password-reset emails (plain HTML that renders well in Outlook). */
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const APP = 'eBay Management Platform';

function layout(body: string, link: string, button: string): string {
  return `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#111827;max-width:520px">
<p style="font-size:18px;font-weight:700;margin:0 0 16px">eBay <span style="color:#2563eb">Management Platform</span></p>
${body}
<p style="margin:24px 0"><a href="${esc(link)}" style="background:#2563eb;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">${esc(button)}</a></p>
<p style="color:#6b7280;font-size:12px">If the button does not work, copy this link into your browser:<br>${esc(link)}</p>
</div>`;
}

const when = (d: Date) =>
  new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/New_York',
  }).format(d) + ' ET';

export function inviteEmail(input: {
  link: string;
  invitedBy?: string;
  role: string;
  expiresAt: Date;
}) {
  const by = input.invitedBy ? `${esc(input.invitedBy)} has invited you` : 'You have been invited';
  return {
    subject: `You're invited to the ${APP}`,
    html: layout(
      `<p>${by} to the ${APP} as <b>${esc(input.role)}</b>.</p>
<p>Choose a password to activate your account. This link works once and expires ${esc(when(input.expiresAt))}.</p>`,
      input.link,
      'Accept invitation',
    ),
  };
}

export function resetEmail(input: { link: string; expiresAt: Date }) {
  return {
    subject: `Reset your ${APP} password`,
    html: layout(
      `<p>Someone (hopefully you) asked to reset your ${APP} password.</p>
<p>This link works once and expires ${esc(when(input.expiresAt))}. If you did not ask for this, ignore this email: your password stays the same.</p>`,
      input.link,
      'Choose a new password',
    ),
  };
}
