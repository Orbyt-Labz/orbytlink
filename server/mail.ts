// Outgoing email through Resend's HTTPS API. Optional: without RESEND_API_KEY and MAIL_FROM
// nothing is sent and callers fall back to showing the link to copy.
export const mailConfigured = () => !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM);

export type Mail = { to: string; subject: string; text: string; html: string };

export async function sendMail(mail: Mail) {
  if (!mailConfigured()) throw new Error("Email is not configured.");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.MAIL_FROM, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) {
    // Resend explains failures (unverified domain, bad key) in `message`; log it, never the key.
    const detail = await r.json().then((b: any) => b?.message, () => undefined);
    console.error(`[mail] Resend refused the message (${r.status}): ${detail ?? "no detail"}`);
    throw new Error("The email could not be sent.");
  }
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// The wording is fixed: admins choose only the role, so the message can't be turned into spam.
export function inviteMail({ to, inviter, org, role, link, days }: { to: string; inviter: string; org: string; role: string; link: string; days: number }): Mail {
  const as = role === "admin" ? "an admin" : "a member";
  const subject = `${inviter} invited you to ${org} on OrbytLink`;
  const text = `${inviter} invited you to join ${org} on OrbytLink as ${as}.

OrbytLink connects your team's apps to AI agents like Claude through one endpoint.

Accept the invite: ${link}

The link works once and expires in ${days} days. If you weren't expecting this, you can ignore this email.`;
  const html = `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f5f5f5;font-family:Inter,-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#0a0a0a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e5e5e5;border-radius:8px">
<tr><td style="padding:32px">
<p style="margin:0 0 16px;font-size:14px;font-weight:600">OrbytLink</p>
<p style="margin:0 0 12px;font-size:16px;line-height:24px"><strong>${escape(inviter)}</strong> invited you to join <strong>${escape(org)}</strong> as ${as}.</p>
<p style="margin:0 0 24px;font-size:14px;line-height:20px;color:#737373">OrbytLink connects your team's apps to AI agents like Claude through one endpoint.</p>
<a href="${escape(link)}" style="display:inline-block;padding:10px 16px;background:#0a0a0a;color:#ffffff;border-radius:8px;font-size:14px;font-weight:500;text-decoration:none">Accept invite</a>
<p style="margin:24px 0 0;font-size:12px;line-height:18px;color:#737373">The link works once and expires in ${days} days. If you weren't expecting this, you can ignore this email.</p>
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:#a3a3a3">${escape(to)}</p>
</td></tr></table></body></html>`;
  return { to, subject, text, html };
}
export function docShareMail({ to, sharer, title, role, link }: { to: string; sharer: string; title: string; role: "view" | "comment" | "edit"; link: string }): Mail {
  const can = role === "edit" ? "view and edit" : role === "comment" ? "view and comment on" : "view";
  const subject = `${sharer} shared “${title}” with you`;
  const text = `${sharer} shared the doc “${title}” with you on OrbytLink. You can ${can} it.

Open it: ${link}

Sign in to OrbytLink with this email address (${to}) to open it, or create a free account with it.`;
  const html = `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f5f5f5;font-family:Inter,-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#0a0a0a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e5e5e5;border-radius:8px">
<tr><td style="padding:32px">
<p style="margin:0 0 16px;font-size:14px;font-weight:600">OrbytLink</p>
<p style="margin:0 0 12px;font-size:16px;line-height:24px"><strong>${escape(sharer)}</strong> shared <strong>${escape(title)}</strong> with you. You can ${can} it.</p>
<p style="margin:0 0 24px;font-size:14px;line-height:20px;color:#737373">Sign in to OrbytLink with this email address to open it, or create a free account with it.</p>
<a href="${escape(link)}" style="display:inline-block;padding:10px 16px;background:#0a0a0a;color:#ffffff;border-radius:8px;font-size:14px;font-weight:500;text-decoration:none">Open doc</a>
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:#a3a3a3">${escape(to)}</p>
</td></tr></table></body></html>`;
  return { to, subject, text, html };
}

// A workflow shared with someone: they add it to a workspace and run it with their own apps.
export function workflowShareMail({ to, sharer, name, description, link }: { to: string; sharer: string; name: string; description: string; link: string }): Mail {
  const subject = `${sharer} shared the workflow “${name}” with you`;
  const text = `${sharer} shared the workflow “${name}” with you on OrbytLink.${description ? `\n\n${description}` : ""}

Add it to your workspace and run it with your own connected apps: ${link}

Sign in to OrbytLink with this email address (${to}), or create a free account with it.`;
  const html = `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f5f5f5;font-family:Inter,-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#0a0a0a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e5e5e5;border-radius:8px">
<tr><td style="padding:32px">
<p style="margin:0 0 16px;font-size:14px;font-weight:600">OrbytLink</p>
<p style="margin:0 0 12px;font-size:16px;line-height:24px"><strong>${escape(sharer)}</strong> shared the workflow <strong>${escape(name)}</strong> with you.</p>
${description ? `<p style="margin:0 0 12px;font-size:14px;line-height:20px">${escape(description)}</p>` : ""}
<p style="margin:0 0 24px;font-size:14px;line-height:20px;color:#737373">Add it to your workspace and run it with your own connected apps. Sign in with this email address, or create a free account with it.</p>
<a href="${escape(link)}" style="display:inline-block;padding:10px 16px;background:#0a0a0a;color:#ffffff;border-radius:8px;font-size:14px;font-weight:500;text-decoration:none">Open workflow</a>
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:#a3a3a3">${escape(to)}</p>
</td></tr></table></body></html>`;
  return { to, subject, text, html };
}

// A scheduled workflow failed with nobody watching (workflow-alerts.ts).
export function scheduleFailedMail({ to, name, error, link }: { to: string; name: string; error: string; link: string }): Mail {
  const subject = `Your scheduled workflow “${name}” failed`;
  const next = "It stays on and runs again at its next time. You won't get another email about it until a scheduled run works or you change the workflow.";
  const text = `The last scheduled run of “${name}” failed on OrbytLink.

${error}

${next}

Open workflows: ${link}`;
  const html = `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f5f5f5;font-family:Inter,-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#0a0a0a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e5e5e5;border-radius:8px">
<tr><td style="padding:32px">
<p style="margin:0 0 16px;font-size:14px;font-weight:600">OrbytLink</p>
<p style="margin:0 0 12px;font-size:16px;line-height:24px">The last scheduled run of <strong>${escape(name)}</strong> failed.</p>
<p style="margin:0 0 12px;padding:12px;border:1px solid #e5e5e5;border-radius:8px;font-size:14px;line-height:20px">${escape(error)}</p>
<p style="margin:0 0 24px;font-size:14px;line-height:20px;color:#737373">${next}</p>
<a href="${escape(link)}" style="display:inline-block;padding:10px 16px;background:#0a0a0a;color:#ffffff;border-radius:8px;font-size:14px;font-weight:500;text-decoration:none">Open workflows</a>
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:#a3a3a3">${escape(to)}</p>
</td></tr></table></body></html>`;
  return { to, subject, text, html };
}

// A new comment, reply or mention on a doc the person follows.
export function docCommentMail({ to, author, title, body, quote, link, mentioned }: { to: string; author: string; title: string; body: string; quote?: string; link: string; mentioned: boolean }): Mail {
  const subject = mentioned ? `${author} mentioned you in “${title}”` : `${author} commented on “${title}”`;
  const short = body.length > 600 ? `${body.slice(0, 600)}…` : body;
  const text = `${author} ${mentioned ? "mentioned you in a comment on" : "commented on"} “${title}”.
${quote ? `\n> ${quote}\n` : ""}
${short}

Reply: ${link}`;
  const html = `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f5f5f5;font-family:Inter,-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#0a0a0a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e5e5e5;border-radius:8px">
<tr><td style="padding:32px">
<p style="margin:0 0 16px;font-size:14px;font-weight:600">OrbytLink</p>
<p style="margin:0 0 12px;font-size:16px;line-height:24px"><strong>${escape(author)}</strong> ${mentioned ? "mentioned you in a comment on" : "commented on"} <strong>${escape(title)}</strong>.</p>
${quote ? `<p style="margin:0 0 12px;padding-left:12px;border-left:2px solid #e5e5e5;font-size:14px;line-height:20px;color:#737373">${escape(quote)}</p>` : ""}
<p style="margin:0 0 24px;font-size:14px;line-height:20px;white-space:pre-wrap">${escape(short)}</p>
<a href="${escape(link)}" style="display:inline-block;padding:10px 16px;background:#0a0a0a;color:#ffffff;border-radius:8px;font-size:14px;font-weight:500;text-decoration:none">Reply</a>
</td></tr></table>
<p style="margin:16px 0 0;font-size:12px;color:#a3a3a3">${escape(to)}</p>
</td></tr></table></body></html>`;
  return { to, subject, text, html };
}
