/**
 * One-time codes and mail delivery for the WalletPlanner Worker.
 *
 * Codes are six digits, hashed with SHA-256 before they reach D1, and live for
 * ten minutes. Mail goes out through the Gmail API with a refresh token; when
 * that token is missing (local dev) the code is printed to the Worker console
 * so the flow still works end to end.
 *
 * Google ID tokens from Google Identity Services are verified against Google's
 * published JWKs with Web Crypto. No npm packages, no extra bindings.
 */

import { refreshToken as mailRefreshToken, markMailBroken, resendConfigured } from './mail.js';

const encoder = new TextEncoder();
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const SUPPORT_FALLBACK = 'istiaq.dev@gmail.com';

export function supportEmail(env) {
  return String(env?.SUPPORT_EMAIL || SUPPORT_FALLBACK).trim().toLowerCase();
}

/* ------------------------------- base64url -------------------------------- */

function bytesToB64url(bytes) {
  let binary = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBytes(text) {
  const padded = String(text).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (String(text).length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function b64urlJson(text) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(text)));
}

function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------- six digits ------------------------------- */

export function generateOtp() {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return String(100000 + (buffer[0] % 900000));
}

export async function hashOtp(code, email) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`${code}:${String(email).toLowerCase()}`));
  return bytesToHex(digest);
}

function newOtpId() {
  return `otp_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

/** Delete used codes and codes past their expiry. Safe to run at any time. */
export async function cleanupOtps(env, now = Date.now()) {
  const result = await env.DB.prepare(
    'DELETE FROM otp_codes WHERE used_at IS NOT NULL OR expires_at <= ?'
  ).bind(now).run();
  return Number(result?.meta?.changes || 0);
}

/**
 * Create and mail a fresh code.
 * Returns { ok: true, devFallback } or { ok: false, retryAfter } while cooling down.
 */
export async function issueOtp(env, { user, purpose, force = false }) {
  const email = String(user.email).toLowerCase();
  await cleanupOtps(env).catch((error) => console.error('OTP cleanup failed:', error?.message));
  if (!force) {
    const last = await env.DB.prepare(
      `SELECT created_at FROM otp_codes WHERE email = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1`
    ).bind(email, purpose).first();
    if (last) {
      const waited = Date.now() - Number(last.created_at || 0);
      if (waited < OTP_COOLDOWN_MS) {
        return { ok: false, retryAfter: Math.ceil((OTP_COOLDOWN_MS - waited) / 1000) };
      }
    }
  }

  const code = generateOtp();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO otp_codes (id, user_id, email, purpose, code_hash, attempts, expires_at, used_at, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, NULL, ?)`
  ).bind(newOtpId(), user.id, email, purpose, await hashOtp(code, email), now + OTP_TTL_MS, now).run();

  const delivery = await sendGmailOtp(env, {
    toEmail: email,
    toName: user.name,
    otpCode: code,
    purpose,
  });
  return { ok: true, devFallback: Boolean(delivery?.devFallback), retryAfter: 60 };
}

/**
 * Check a typed code. A wrong code burns one attempt; a matching code is marked
 * used so it cannot be replayed.
 * Returns { ok: true } or { ok: false, reason }.
 */
export async function consumeOtp(env, { email, purpose, code }) {
  const cleanEmail = String(email).toLowerCase();
  const row = await env.DB.prepare(
    `SELECT * FROM otp_codes
      WHERE email = ? AND purpose = ? AND used_at IS NULL
      ORDER BY created_at DESC LIMIT 1`
  ).bind(cleanEmail, purpose).first();
  if (!row) return { ok: false, reason: 'no_code', message: 'Send a new code to continue.' };
  if (Number(row.expires_at) <= Date.now()) {
    await env.DB.prepare('DELETE FROM otp_codes WHERE id = ? OR expires_at <= ?')
      .bind(row.id, Date.now()).run();
    return { ok: false, reason: 'expired', message: 'That code has expired. Send a new one.' };
  }
  if (Number(row.attempts) >= OTP_MAX_ATTEMPTS) {
    return { ok: false, reason: 'locked', message: 'Too many wrong codes. Send a new one.' };
  }

  const expected = await hashOtp(String(code || '').trim(), cleanEmail);
  if (expected !== String(row.code_hash)) {
    await env.DB.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?').bind(row.id).run();
    const left = OTP_MAX_ATTEMPTS - (Number(row.attempts) + 1);
    return {
      ok: false,
      reason: 'mismatch',
      message: left > 0 ? `That code is not correct. ${left} tries left.` : 'Too many wrong codes. Send a new one.',
    };
  }

  // A used code leaves D1 at once, together with other codes for this task.
  await env.DB.prepare('DELETE FROM otp_codes WHERE email = ? AND purpose = ?')
    .bind(cleanEmail, purpose).run();
  return { ok: true };
}

/* -------------------------------- Gmail API ------------------------------- */

let gmailTokenCache = null;

/** The refresh token to use: the admin-connected one, else the deployment secret. */
async function gmailRefreshToken(env) {
  try {
    return await mailRefreshToken(env);
  } catch {
    return String(env.GMAIL_REFRESH_TOKEN || '');
  }
}

async function gmailAccessToken(env) {
  const refresh = await gmailRefreshToken(env);
  if (gmailTokenCache && gmailTokenCache.forToken === refresh && gmailTokenCache.expiresAt > Date.now() + 30_000) {
    return gmailTokenCache.token;
  }
  const body = new URLSearchParams({
    client_id: String(env.GMAIL_CLIENT_ID || ''),
    client_secret: String(env.GMAIL_CLIENT_SECRET || ''),
    refresh_token: refresh,
    grant_type: 'refresh_token',
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    // invalid_grant means Google no longer honours this token: tell the admin.
    if (response.status === 400 || response.status === 401) {
      const message = `Gmail token refresh failed (${response.status}) ${detail.slice(0, 200)}`;
      if (await markMailBroken(env, message)) await sendMailDisconnectNotice(env, message);
    }
    throw new Error(`Gmail token refresh failed (${response.status}) ${detail.slice(0, 200)}`);
  }
  const payload = await response.json();
  gmailTokenCache = {
    token: payload.access_token,
    forToken: refresh,
    expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000,
  };
  return gmailTokenCache.token;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function otpEmail({ toEmail, toName, otpCode, purpose, support }) {
  const reset = purpose === 'password_reset';
  const removal = purpose === 'admin_delete_user';
  const selfRemoval = purpose === 'account_delete';
  // The code sits in the subject, so the mail reads as a one-time code
  // message and is less likely to land in spam.
  const subjectTask = reset ? 'Reset your WalletPlanner password'
    : removal ? 'Confirm a WalletPlanner account deletion'
    : selfRemoval ? 'Confirm deleting your WalletPlanner account'
    : 'Activate your WalletPlanner account';
  const subject = `${otpCode} is your WalletPlanner verification code: ${subjectTask}`;
  const lead = reset
    ? 'Use this code to choose a new password. Old sessions sign out when you finish.'
    : removal
      ? 'Someone asked to delete a user account from the WalletPlanner admin console. Use this code to confirm. The account and all of its records go away for good.'
      : selfRemoval
        ? 'You asked to delete your WalletPlanner account. Use this code to confirm. It removes your wallets, entries, budgets, goals and receipts for good.'
        : 'Use this code to activate your WalletPlanner account.';
  const warning = removal || selfRemoval
    ? 'If you did not ask for this code, ignore this email. No account is deleted without it.'
    : 'If you did not ask for this code, ignore this email. Nobody can open your ledger without it.';
  const action = reset ? 'Reset password' : removal ? 'Delete account' : selfRemoval ? 'Delete my account' : 'Activate account';
  const safeName = escapeHtml(toName || toEmail);
  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:0;background:#F6F8F7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F8F7;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#FFFFFF;border:1px solid #E3E8E5;border-radius:20px;overflow:hidden;">
        <tr><td style="background:#078A6E;padding:22px 26px;color:#FFFFFF;">
          <div style="font-size:18px;font-weight:800;letter-spacing:-0.01em;">WalletPlanner</div>
          <div style="font-size:13px;opacity:.85;margin-top:2px;">${action}</div>
        </td></tr>
        <tr><td style="padding:26px;">
          <p style="margin:0 0 10px;font-size:15px;color:#111413;">Hello ${safeName},</p>
          <p style="margin:0 0 20px;font-size:14px;line-height:1.55;color:#4B5651;">${lead}</p>
          <div style="text-align:center;margin:0 0 16px;">
            <div style="display:inline-block;padding:16px 24px;border-radius:14px;background:#F1F5F3;border:1px solid #DDE5E1;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:8px;color:#078A6E;">${escapeHtml(otpCode)}</div>
          </div>
          <p style="margin:0 0 6px;font-size:13px;color:#4B5651;">Type this code in the WalletPlanner app. It expires in 10 minutes and works one time only.</p>
          <p style="margin:0 0 18px;font-size:13px;color:#4B5651;">${warning}</p>
          <hr style="border:none;border-top:1px solid #E3E8E5;margin:0 0 16px;" />
          <p style="margin:0;font-size:12px;color:#6C7873;">Need help? Contact ${escapeHtml(support)}</p>
        </td></tr>
      </table>
      <p style="margin:14px 0 0;font-size:11px;color:#8A9791;">WalletPlanner · your ledger, only yours</p>
    </td></tr>
  </table>
</body></html>`;
  const text = [
    `Hello ${toName || toEmail},`,
    '',
    lead,
    '',
    `Your WalletPlanner verification code: ${otpCode}`,
    '',
    'Type this code in the WalletPlanner app. It expires in 10 minutes and works one time only.',
    warning,
    '',
    `Need help? Contact ${support}`,
    '',
    'You received this email because a verification code was requested for your WalletPlanner account.',
    'WalletPlanner - your ledger, only yours',
  ].join('\r\n');

  return { subject, html, text };
}

function wrapBase64(value) {
  return (String(value || '').replace(/\s+/g, '').match(/.{1,76}/g) || ['']).join('\r\n');
}

function base64Lines(text) {
  let binary = '';
  const bytes = encoder.encode(text);
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return (btoa(binary).match(/.{1,76}/g) || ['']).join('\r\n');
}

/** Readable plain-text version of an HTML mail, used for multipart/alternative. */
function htmlToPlain(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<a[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/gi, '$2 ($1)')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ ]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** RFC 2822 multipart/alternative or multipart/mixed message for Gmail. */
function rawMessage({ from, replyTo, to, subject, html, text, attachments = [] }) {
  const altBoundary = `wp-alt-${crypto.randomUUID()}`;
  const mixedBoundary = `wp-mix-${crypto.randomUUID()}`;
  const plain = String(text || '').trim() || htmlToPlain(html);
  const headers = [
    `From: WalletPlanner <${from}>`,
    `Reply-To: ${replyTo}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@walletplanner.pages.dev>`,
    `X-Entity-Ref-ID: ${crypto.randomUUID()}`,
    'Auto-Submitted: auto-generated',
    'X-Auto-Response-Suppress: All',
    'Organization: WalletPlanner',
    'Content-Language: en',
    'MIME-Version: 1.0',
  ];
  const alternative = [
    `--${altBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(plain),
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(html),
    '',
    `--${altBoundary}--`,
  ];
  const lines = Array.isArray(attachments) && attachments.length
    ? [
      ...headers,
      `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
      '',
      `--${mixedBoundary}`,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      '',
      ...alternative,
      '',
      ...attachments.flatMap((attachment) => {
        const filename = String(attachment.filename || 'attachment').replace(/["\r\n]/g, '');
        const mime = String(attachment.contentType || 'application/octet-stream').replace(/[^\w.+/-]/g, '');
        return [
          `--${mixedBoundary}`,
          `Content-Type: ${mime}; name="${filename}"`,
          `Content-Disposition: attachment; filename="${filename}"`,
          'Content-Transfer-Encoding: base64',
          '',
          wrapBase64(attachment.contentBase64),
          '',
        ];
      }),
      `--${mixedBoundary}--`,
      '',
    ]
    : [
      ...headers,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      '',
      ...alternative,
      '',
    ];
  return bytesToB64url(encoder.encode(lines.join('\r\n')));
}

/** Send through Resend when RESEND_API_KEY and MAIL_FROM are set. */
async function sendViaResend(env, { to, subject, html, text, attachments = [] }) {
  const body = {
    from: String(env.MAIL_FROM || '').trim(),
    to: [to],
    subject,
    html,
    text: String(text || '').trim() || htmlToPlain(html) || `WalletPlanner notification: ${subject}`,
  };
  if (attachments.length) {
    body.attachments = attachments.map((attachment) => ({
      filename: attachment.filename,
      content: attachment.contentBase64,
      content_type: attachment.contentType || 'application/octet-stream',
    }));
  }
  const replyTo = supportEmail(env);
  if (replyTo) body.reply_to = replyTo;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${String(env.RESEND_API_KEY || '').trim()}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Resend send failed (${response.status}) ${detail.slice(0, 200)}`);
  }
  return { ok: true };
}

/**
 * Send one OTP mail. Uses Resend when configured, else the Gmail API.
 * Without any mail credentials the code goes to the console for local dev.
 */
export async function sendGmailOtp(env, { toEmail, toName, otpCode, purpose }) {
  const useResend = resendConfigured(env);
  if (!useResend && !env?.GMAIL_REFRESH_TOKEN && !env?.DB) {
    console.log('[DEV OTP]', toEmail, purpose, otpCode);
    return { devFallback: true };
  }
  if (!useResend && !(await gmailRefreshToken(env))) {
    console.log('[DEV OTP]', toEmail, purpose, otpCode);
    return { devFallback: true };
  }
  const support = supportEmail(env);
  const { subject, html, text } = otpEmail({ toEmail, toName, otpCode, purpose, support });
  if (useResend) {
    await sendViaResend(env, { to: toEmail, subject, html, text });
    return { devFallback: false };
  }
  const raw = rawMessage({ from: support, replyTo: support, to: toEmail, subject, html, text });

  const token = await gmailAccessToken(env);
  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ raw }),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    if (response.status === 401 || response.status === 403) {
      const message = `Gmail send failed (${response.status}) ${detail.slice(0, 200)}`;
      if (await markMailBroken(env, message)) await sendMailDisconnectNotice(env, message);
    }
    throw new Error(`Gmail send failed (${response.status}) ${detail.slice(0, 200)}`);
  }
  return { devFallback: false };
}

/**
 * Send an HTML mail with a plain-text alternative. Every mail must carry a
 * clear subject and a readable text body so mail filters trust it.
 * Throws with the mail provider's reason.
 */
export async function sendMail(env, { to, subject, html, text, attachments = [] }) {
  const support = supportEmail(env);
  const cleanSubject = String(subject || '').replace(/[\r\n]+/g, ' ').trim() || 'WalletPlanner notification';
  const htmlBody = String(html || '');
  let plainText = String(text || '').trim() || htmlToPlain(htmlBody);
  if (!plainText) plainText = `WalletPlanner notification: ${cleanSubject}`;
  const cleanAttachments = (Array.isArray(attachments) ? attachments : [])
    .filter((attachment) => attachment?.filename && attachment?.contentBase64)
    .map((attachment) => ({
      filename: String(attachment.filename).slice(0, 180),
      contentType: String(attachment.contentType || 'application/octet-stream').slice(0, 100),
      contentBase64: String(attachment.contentBase64),
    }));
  if (resendConfigured(env)) {
    await sendViaResend(env, { to, subject: cleanSubject, html: htmlBody, text: plainText, attachments: cleanAttachments });
    return { ok: true };
  }
  const raw = rawMessage({ from: support, replyTo: support, to, subject: cleanSubject, html: htmlBody, text: plainText, attachments: cleanAttachments });
  const token = await gmailAccessToken(env);
  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ raw }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload?.error?.message || JSON.stringify(payload).slice(0, 200);
    if (response.status === 401 || response.status === 403) {
      const message = `Gmail send failed (${response.status}) ${detail}`;
      if (await markMailBroken(env, message)) await sendMailDisconnectNotice(env, message);
    }
    throw new Error(`Gmail send failed (${response.status}) ${detail}`);
  }
  return { id: String(payload.id || ''), threadId: String(payload.threadId || ''), from: support };
}

/* --------------------------- admin mail notices --------------------------- */

function adminMailUrl(env) {
  return String(env.APP_URL || 'https://walletplanner.pages.dev').replace(/\/+$/, '');
}

function adminNotice({ heading, lead, rows, note, appUrl }) {
  const facts = rows.map(([key, value]) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#6C7873;font-size:12px;white-space:nowrap;vertical-align:top;">${escapeHtml(key)}</td><td style="padding:4px 0;color:#111413;font-size:13px;overflow-wrap:anywhere;">${escapeHtml(value)}</td></tr>`
  ).join('');
  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:0;background:#F6F8F7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F8F7;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#FFFFFF;border:1px solid #E3E8E5;border-radius:20px;overflow:hidden;">
        <tr><td style="background:#078A6E;padding:22px 26px;color:#FFFFFF;">
          <div style="font-size:18px;font-weight:800;letter-spacing:-0.01em;">WalletPlanner</div>
          <div style="font-size:13px;opacity:.85;margin-top:2px;">Admin mail alert</div>
        </td></tr>
        <tr><td style="padding:26px;">
          <h2 style="margin:0 0 10px;font-size:18px;color:#111413;">${escapeHtml(heading)}</h2>
          <p style="margin:0 0 16px;font-size:14px;line-height:1.55;color:#4B5651;">${escapeHtml(lead)}</p>
          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">${facts}</table>
          <p style="margin:0 0 18px;font-size:13px;line-height:1.55;color:#4B5651;">${escapeHtml(note)}</p>
          <a href="${escapeHtml(appUrl)}/admin" target="_blank" rel="noopener" style="display:inline-block;padding:11px 22px;border-radius:10px;background:#078A6E;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:700;">Open admin console</a>
        </td></tr>
      </table>
      <p style="margin:14px 0 0;font-size:11px;color:#8A9791;">WalletPlanner · admin notification</p>
    </td></tr>
  </table>
</body></html>`;
  const text = [
    heading,
    '',
    lead,
    '',
    ...rows.map(([key, value]) => `${key}: ${value}`),
    '',
    note,
    '',
    `Open the admin console: ${appUrl}/admin`,
    '',
    'WalletPlanner - admin notification',
  ].join('\r\n');
  return { html, text };
}

/** Tell the admin mailbox that Gmail stopped working. Best effort: Gmail may be down. */
export async function sendMailDisconnectNotice(env, reason) {
  const to = supportEmail(env);
  if (!to) return false;
  const appUrl = adminMailUrl(env);
  const when = new Date().toISOString();
  const detail = String(reason || 'The Gmail token is no longer valid.').slice(0, 400);
  const { html, text } = adminNotice({
    heading: 'Gmail disconnected',
    lead: 'Sending through the Gmail API stopped working. Account codes and password resets cannot go out until you reconnect the Google account.',
    rows: [['Detected at', when], ['Reason', detail], ['How to fix', 'Open Admin console > Admin settings > Reconnect Gmail, then confirm the Google account.']],
    note: 'This notice was sent automatically after the Gmail connection failed. You will get another mail after a successful reconnect.',
    appUrl,
  });
  try {
    await sendMail(env, { to, subject: 'WalletPlanner Gmail disconnected: reconnect needed', html, text });
    return true;
  } catch (error) {
    console.error('Gmail disconnect notice did not send:', error?.message || error);
    return false;
  }
}

/** Confirm to the admin mailbox that Gmail is connected again. */
export async function sendMailReconnectNotice(env, { accountEmail } = {}) {
  const to = supportEmail(env);
  if (!to) return false;
  const appUrl = adminMailUrl(env);
  const when = new Date().toISOString();
  const { html, text } = adminNotice({
    heading: 'Gmail reconnected successfully',
    lead: 'The Gmail API connection is active again. Account codes and password resets can go out now.',
    rows: [['Reconnected at', when], ['Sender account', accountEmail || to], ['Provider', 'Gmail API']],
    note: 'This notice was sent automatically after the reconnect finished.',
    appUrl,
  });
  try {
    await sendMail(env, { to, subject: 'WalletPlanner Gmail reconnected successfully', html, text });
    return true;
  } catch (error) {
    console.error('Gmail reconnect notice did not send:', error?.message || error);
    return false;
  }
}

/** Hourly cron probe: detect a dead Gmail token even when nobody is signing in. */
export async function checkMailHealth(env) {
  if (resendConfigured(env)) return;
  const refresh = await gmailRefreshToken(env);
  if (!refresh) return;
  try {
    await gmailAccessToken(env);
  } catch {
    // gmailAccessToken already marked the account broken and sent the notice.
  }
}

/* ----------------------------- Google ID token ---------------------------- */

let jwksCache = null;

async function googleKeys() {
  if (jwksCache && jwksCache.expiresAt > Date.now()) return jwksCache.keys;
  const response = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!response.ok) throw new Error(`Google certs failed (${response.status})`);
  const payload = await response.json();
  const maxAge = Number((response.headers.get('cache-control') || '').match(/max-age=(\d+)/)?.[1] || 3600);
  const keys = Array.isArray(payload?.keys) ? payload.keys : [];
  jwksCache = { keys, expiresAt: Date.now() + maxAge * 1000 };
  return keys;
}

/**
 * Verify a Google Identity Services credential and return its profile.
 * Throws when the token is forged, expired or meant for another client.
 */
export async function verifyGoogleIdToken(credential, clientId) {
  const token = String(credential || '');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed Google credential');
  if (!clientId) throw new Error('Google sign-in is not configured');

  let header;
  let claims;
  try {
    header = b64urlJson(parts[0]);
    claims = b64urlJson(parts[1]);
  } catch {
    throw new Error('Malformed Google credential');
  }
  if (header.alg !== 'RS256') throw new Error('Unexpected Google token algorithm');

  const audience = claims.aud;
  const audienceOk = audience === clientId || (Array.isArray(audience) && audience.includes(clientId));
  if (!audienceOk) throw new Error('Google token is for another app');
  const issuer = claims.iss;
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(issuer)) throw new Error('Unexpected Google token issuer');
  if (Number(claims.exp) * 1000 <= Date.now()) throw new Error('Google token has expired');

  const keys = await googleKeys();
  const jwk = keys.find((key) => key.kid === header.kid);
  if (!jwk) throw new Error('Unknown Google signing key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlToBytes(parts[2]),
    encoder.encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new Error('Google token signature is not valid');
  if (claims.email_verified === false) throw new Error('Google account email is not verified');

  return {
    sub: String(claims.sub || ''),
    email: String(claims.email || '').toLowerCase(),
    email_verified: claims.email_verified !== false,
    name: String(claims.name || '').trim() || String(claims.email || '').split('@')[0],
    picture: String(claims.picture || ''),
  };
}
