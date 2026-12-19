/**
 * Firebase Cloud Messaging (HTTP v1) sender for Android devices.
 * Uses a service account JSON secret and Web Crypto RS256.
 * Set FCM_SERVICE_ACCOUNT_JSON in Cloudflare secrets.
 */

const encoder = new TextEncoder();
let tokenCache = null;

function bytesToB64url(bytes) {
  let binary = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToBytes(pem) {
  const body = String(pem || '')
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function serviceAccount(env) {
  const raw = env.FCM_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw Object.assign(new Error('FCM_SERVICE_ACCOUNT_JSON is not valid JSON'), { code: 'bad_fcm_config' });
  }
  if (!parsed?.project_id || !parsed?.client_email || !parsed?.private_key) {
    throw Object.assign(new Error('FCM service account needs project_id, client_email and private_key'), { code: 'bad_fcm_config' });
  }
  return parsed;
}

async function accessToken(account) {
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache && tokenCache.email === account.client_email
    && tokenCache.project === account.project_id && tokenCache.expiresAt > now + 120) {
    return tokenCache.token;
  }

  const key = await crypto.subtle.importKey(
    'pkcs8', pemToBytes(account.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  );
  const header = bytesToB64url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const payload = bytesToB64url(encoder.encode(JSON.stringify({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })));
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5', key, encoder.encode(`${header}.${payload}`),
  );
  const assertion = `${header}.${payload}.${bytesToB64url(signature)}`;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw Object.assign(new Error(data.error_description || data.error || 'FCM OAuth failed'), {
      code: 'fcm_auth_failed', status: response.status,
    });
  }
  tokenCache = {
    email: account.client_email,
    project: account.project_id,
    token: data.access_token,
    expiresAt: now + Number(data.expires_in || 3600),
  };
  return tokenCache.token;
}

/** True when an FCM service account secret is present. */
export function fcmConfigured(env) {
  try {
    return Boolean(serviceAccount(env));
  } catch {
    return false;
  }
}

/**
 * Send one notification to an Android FCM token.
 * Returns { ok, status, gone, skipped }.
 */
export async function sendFcm(env, token, { title, body, data = {}, tag = '', platform = 'android' }) {
  const account = serviceAccount(env);
  if (!account) return { ok: false, skipped: true, error: 'not_configured' };

  const message = {
    token,
    notification: { title, body },
    data: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value ?? '')])),
    android: {
      priority: 'HIGH',
      notification: {
        sound: 'default',
        ...(tag ? { tag } : {}),
      },
    },
    apns: {
      headers: {
        'apns-priority': '10',
        'apns-push-type': platform === 'ios' ? 'alert' : 'background',
      },
      payload: {
        aps: {
          alert: { title, body },
          sound: 'default',
          'content-available': 1,
        },
      },
    },
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const access = await accessToken(account);
    const response = await fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${access}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message }),
      },
    );
    const result = await response.json().catch(() => ({}));
    if (response.status === 401 && attempt === 0) {
      tokenCache = null;
      continue;
    }
    const errorStatus = String(result?.error?.status || '');
    const messageText = String(result?.error?.message || '');
    const gone = response.status === 404
      || errorStatus === 'NOT_FOUND'
      || /UNREGISTERED|not registered|Requested entity was not found/i.test(messageText);
    return {
      ok: response.ok,
      status: response.status,
      gone,
      error: response.ok ? '' : (messageText || errorStatus || `FCM ${response.status}`),
    };
  }
  return { ok: false, status: 401, gone: false, error: 'FCM auth failed' };
}
