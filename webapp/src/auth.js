/**
 * Authentication helpers for the WalletPlanner Worker.
 *
 * Zero dependencies: passwords use PBKDF2-SHA256 from Web Crypto, and session
 * tokens are HMAC-SHA256 JWTs. A session row in D1 makes every token
 * revocable even though the token itself carries no server state.
 */

const PBKDF2_ITERATIONS = 100_000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DEAD_SECRET = 'wallet-planner-development-secret-change-me';

const encoder = new TextEncoder();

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
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/* -------------------------------- secrets --------------------------------- */

let warnedAboutSecret = false;

export function jwtSecret(env) {
  if (env && env.JWT_SECRET) return String(env.JWT_SECRET);
  if (env && env.API_TOKEN) return `derived:${env.API_TOKEN}`;
  if (!warnedAboutSecret) {
    warnedAboutSecret = true;
    console.warn('JWT_SECRET is not set. Using the development secret. Run: wrangler secret put JWT_SECRET');
  }
  return DEAD_SECRET;
}

async function hmacKey(env) {
  return crypto.subtle.importKey('raw', encoder.encode(jwtSecret(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/* ------------------------------- passwords -------------------------------- */

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await derive(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
  return new Uint8Array(bits);
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]) || PBKDF2_ITERATIONS;
  let salt;
  let expected;
  try {
    salt = hexToBytes(parts[2]);
    expected = hexToBytes(parts[3]);
  } catch {
    return false;
  }
  const actual = await derive(String(password || ''), salt, iterations);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

/* --------------------------------- JWTs ----------------------------------- */

export async function signJwt(env, payload) {
  const header = bytesToB64url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = bytesToB64url(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(env), encoder.encode(`${header}.${body}`));
  return `${header}.${body}.${bytesToB64url(signature)}`;
}

export async function verifyJwt(env, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await hmacKey(env), b64urlToBytes(signature), encoder.encode(`${header}.${body}`));
  } catch {
    return null;
  }
  if (!ok) return null;
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(body)));
  } catch {
    return null;
  }
  if (!payload || typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) return null;
  return payload;
}

/* -------------------------------- sessions -------------------------------- */

export function sessionTtlMs() {
  return SESSION_TTL_MS;
}

export const SESSION_COOKIE = 'wp_session';

export function bearerToken(request) {
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  // The private admin page is a full page load, so it cannot send a header.
  const cookies = request.headers.get('cookie') || '';
  const cookie = cookies.match(/(?:^|;\s*)wp_session=([^;]+)/);
  return cookie ? decodeURIComponent(cookie[1]) : '';
}

/** Set-Cookie value for the session, shared by the API and the admin page. */
export function sessionCookie(token, { maxAgeSeconds, secure = true } = {}) {
  const age = maxAgeSeconds === undefined ? Math.floor(SESSION_TTL_MS / 1000) : maxAgeSeconds;
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${age}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Resolve the caller: valid token signature, live session row and active user.
 * Returns { user, sessionId } or throws an error with status 401/403.
 */
export async function authenticate(request, env) {
  const token = bearerToken(request);
  if (!token) throw Object.assign(new Error('Sign in to continue'), { status: 401, code: 'unauthorized' });
  const payload = await verifyJwt(env, token);
  if (!payload || !payload.sub) {
    throw Object.assign(new Error('Your session has expired. Sign in again.'), { status: 401, code: 'auth_expired' });
  }
  const session = await env.DB.prepare('SELECT id, user_id, expires_at FROM sessions WHERE id = ?')
    .bind(payload.sid || '').first();
  if (!session || Number(session.expires_at) <= Date.now() || session.user_id !== payload.sub) {
    throw Object.assign(new Error('Your session has expired. Sign in again.'), { status: 401, code: 'auth_expired' });
  }
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL')
    .bind(payload.sub).first();
  if (!user) throw Object.assign(new Error('Your account no longer exists'), { status: 401, code: 'account_deleted' });
  if (!Number(user.is_active)) {
    throw Object.assign(new Error('This account is suspended. Contact an administrator.'), { status: 403, code: 'account_suspended' });
  }
  return { user, sessionId: session.id };
}

export async function requireAdmin(request, env) {
  const auth = await authenticate(request, env);
  if (auth.user.role !== 'admin') {
    throw Object.assign(new Error('Administrators only'), { status: 403, code: 'forbidden' });
  }
  return auth;
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    is_active: Number(user.is_active),
    email_verified: Number(user.email_verified || 0),
    avatar_url: user.avatar_url || '',
    has_google: Boolean(user.google_sub),
    currency: user.currency,
    locale: user.locale,
    created_at: Number(user.created_at),
  };
}
