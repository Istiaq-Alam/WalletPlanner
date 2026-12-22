/**
 * Mail sending credentials.
 *
 * OTP and other transactional mail go out through the Gmail API with a
 * long-lived refresh token. That token can expire when the Google account
 * revokes access, an admin changes the password, or Google expires it for
 * being unused for six months.
 *
 * The valid token lives in two places:
 *   1. mail_credentials in D1 — written by the admin console when an admin
 *      reconnects the account, so no redeploy is needed.
 *   2. the GMAIL_REFRESH_TOKEN secret — the bootstrap value.
 *
 * D1 wins when it has a healthy row; the secret is the fallback. Nothing here
 * ever returns the token to a client.
 */

export const PROVIDER = 'gmail';
export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

const ensureTable = async (env) => {
  // The migration creates this table; recreate it here so a fresh preview
  // database without migrations still answers the admin panel.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS mail_credentials (
    provider TEXT PRIMARY KEY,
    refresh_token TEXT,
    account_email TEXT,
    scopes TEXT,
    status TEXT NOT NULL DEFAULT 'ok',
    last_error TEXT,
    last_error_at INTEGER,
    connected_at INTEGER,
    connected_by TEXT,
    updated_at INTEGER NOT NULL
  )`).run();
};

/** Read the stored row, or null when the table or row is absent. */
export async function mailCredential(env) {
  try {
    return await env.DB.prepare('SELECT * FROM mail_credentials WHERE provider = ?')
      .bind(PROVIDER).first();
  } catch {
    await ensureTable(env);
    return null;
  }
}

/**
 * The refresh token to use now: the admin-connected one when it is healthy,
 * otherwise the deployment secret.
 */
export async function refreshToken(env) {
  const row = await mailCredential(env);
  if (row?.refresh_token && row.status === 'ok') return String(row.refresh_token);
  return String(env.GMAIL_REFRESH_TOKEN || '');
}

export function resendConfigured(env) {
  return Boolean(env.RESEND_API_KEY && env.MAIL_FROM);
}

export function mailConfigured(env) {
  return resendConfigured(env) || Boolean((env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET) || env.GMAIL_REFRESH_TOKEN);
}

/** Save a freshly granted token and mark the account healthy. */
export async function saveMailCredential(env, { token, accountEmail, scopes, by }) {
  await ensureTable(env);
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO mail_credentials
      (provider, refresh_token, account_email, scopes, status, last_error, last_error_at,
       connected_at, connected_by, updated_at)
    VALUES (?, ?, ?, ?, 'ok', NULL, NULL, ?, ?, ?)
    ON CONFLICT(provider) DO UPDATE SET
      refresh_token = excluded.refresh_token,
      account_email = COALESCE(excluded.account_email, mail_credentials.account_email),
      scopes = excluded.scopes,
      status = 'ok',
      last_error = NULL,
      last_error_at = NULL,
      connected_at = excluded.connected_at,
      connected_by = excluded.connected_by,
      updated_at = excluded.updated_at`)
    .bind(PROVIDER, token, accountEmail || null, scopes || GMAIL_SCOPES, now, by || null, now)
    .run();
}

/**
 * Record a failed grant so the admin console can explain what broke. Keeps the
 * old token: a send failure is not proof that the token is dead.
 */
export async function markMailBroken(env, message) {
  const text = String(message || 'Unknown error').slice(0, 400);
  try {
    await ensureTable(env);
    const before = await mailCredential(env);
    // True only when the account changes from healthy to broken, so callers
    // send one disconnect mail per outage instead of one per failed send.
    const firstBreak = !before || before.status !== 'invalid';
    await env.DB.prepare(`UPDATE mail_credentials
      SET status = 'invalid', last_error = ?, last_error_at = ?, updated_at = ?
      WHERE provider = ?`).bind(text, Date.now(), Date.now(), PROVIDER).run();
    if (!before) {
      await env.DB.prepare(`INSERT INTO mail_credentials
          (provider, status, last_error, last_error_at, updated_at)
        VALUES (?, 'invalid', ?, ?, ?)
        ON CONFLICT(provider) DO UPDATE SET
          status = 'invalid', last_error = excluded.last_error,
          last_error_at = excluded.last_error_at, updated_at = excluded.updated_at`)
        .bind(PROVIDER, text, Date.now(), Date.now()).run();
    }
    return firstBreak;
  } catch {
    // Diagnostics must never break the sign-up path.
    return false;
  }
}

/** Everything the admin panel shows. Never includes the token itself. */
export async function mailStatus(env, redirectUri) {
  if (resendConfigured(env)) {
    return {
      provider: 'resend',
      configured: true,
      client_id_present: false,
      client_secret_present: false,
      has_token: true,
      source: 'secret',
      status: 'ok',
      account_email: String(env.MAIL_FROM || ''),
      last_error: '',
      last_error_at: null,
      connected_at: null,
      scopes: '',
      redirect_uri: redirectUri,
      support_email: String(env.SUPPORT_EMAIL || ''),
    };
  }
  const row = await mailCredential(env);
  const stored = Boolean(row?.refresh_token);
  const secret = Boolean(env.GMAIL_REFRESH_TOKEN);
  const status = row?.status === 'invalid' ? 'invalid' : 'ok';

  let source = 'none';
  if (stored && status === 'ok') source = 'console';
  else if (secret) source = 'secret';
  else if (stored) source = 'console';

  let detail = 'No refresh token yet. Connect the Google account to send mail.';
  if (status === 'invalid') {
    detail = row?.last_error || 'The last token refresh failed. Reconnect the account.';
  } else if (source === 'console') {
    detail = 'Sending with the token an admin connected here.';
  } else if (source === 'secret') {
    detail = 'Sending with the GMAIL_REFRESH_TOKEN deployment secret.';
  }

  return {
    provider: PROVIDER,
    configured: Boolean(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET),
    client_id_present: Boolean(env.GMAIL_CLIENT_ID),
    client_secret_present: Boolean(env.GMAIL_CLIENT_SECRET),
    has_token: stored || secret,
    source,
    status: status === 'invalid' ? 'invalid' : (stored || secret ? 'ok' : 'missing'),
    account_email: row?.account_email || '',
    last_error: row?.last_error || '',
    last_error_at: row?.last_error_at || null,
    connected_at: row?.connected_at || null,
    scopes: row?.scopes || '',
    redirect_uri: redirectUri,
    support_email: String(env.SUPPORT_EMAIL || ''),
  };
}

/* ------------------------------ Google OAuth ------------------------------ */

export function redirectUriFor(request) {
  return new URL('/api/admin/mail/callback', new URL(request.url).origin).toString();
}

/** Build the Google consent URL for one admin session. */
export function consentUrl({ clientId, redirectUri, state }) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GMAIL_SCOPES);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', state);
  return url.toString();
}

/** Exchange the one-time code for a refresh token and the account address. */
export async function exchangeCode(env, { code, redirectUri }) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: String(env.GMAIL_CLIENT_ID || ''),
      client_secret: String(env.GMAIL_CLIENT_SECRET || ''),
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    const reason = payload.error_description || payload.error || `HTTP ${response.status}`;
    throw new Error(`Google refused the code: ${reason}`);
  }

  let accountEmail = '';
  try {
    const info = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { authorization: `Bearer ${payload.access_token}` },
    });
    if (info.ok) accountEmail = String((await info.json()).email || '');
  } catch { /* the address is cosmetic */ }

  return {
    refreshToken: payload.refresh_token || '',
    scopes: payload.scope || GMAIL_SCOPES,
    accountEmail,
  };
}

/** Use a refresh token once, to prove it works before saving it. */
export async function probeRefreshToken(env, token) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: String(env.GMAIL_CLIENT_ID || ''),
      client_secret: String(env.GMAIL_CLIENT_SECRET || ''),
      refresh_token: token,
      grant_type: 'refresh_token',
    }).toString(),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error_description || payload.error || `HTTP ${response.status}`);
  }
  return payload.access_token;
}
