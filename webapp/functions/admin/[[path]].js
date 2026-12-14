/**
 * Private admin pages.
 *
 * Serves /admin and /admin/users/:id as real documents, but only to a live
 * session whose user has the `admin` role. The markup lives in
 * private/admin/page.js, outside public/, so Pages never serves it as a static
 * file and no non-admin can download the console.
 *
 * Everyone else is redirected to /auth: no session, expired session, paused
 * account. A signed-in non-admin gets a plain 403.
 */
import { bearerToken, verifyJwt } from '../../src/auth.js';
import { renderAdminPage } from '../../private/admin/page.js';
import { hardenResponse, cspWithNonce } from '../../src/security.js';

const HTML = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };

/** 16 random bytes, base64url, for one page load. */
function randomNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let out = '';
  for (const byte of bytes) out += String.fromCharCode(byte);
  return btoa(out).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const onRequest = async ({ request, env, next }) => {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') return next();

  // Signed in, but not an admin: no console, and no hint about its contents.
  const forbidden = () => hardenResponse(new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="robots" content="noindex" />
     <meta name="viewport" content="width=device-width,initial-scale=1" />
     <title>Admin · WalletPlanner</title><link rel="stylesheet" href="/css/theme.css" />
     <style>body{font-family:Manrope,system-ui,sans-serif;background:var(--bg-primary);color:var(--text-primary);
     display:grid;place-items:center;min-height:100vh;margin:0;padding:20px}
     .box{background:var(--surface-card);border:1px solid var(--border-subtle);border-radius:20px;
     padding:32px;max-width:420px;text-align:center;box-shadow:var(--shadow-card)}
     h1{font-size:20px;margin:0 0 8px}p{color:var(--text-secondary);font-size:14px;margin:0 0 20px;line-height:1.5}
     a{display:inline-block;background:var(--accent-primary);color:var(--accent-contrast);text-decoration:none;
     padding:10px 16px;border-radius:12px;font-weight:600;font-size:14px}</style></head>
     <body><div class="box"><h1>Administrators only</h1>
     <p>This console is limited to the admin role. Your account does not have it.</p>
     <a href="/">Back to the app</a></div></body></html>`,
    { status: 403, headers: HTML },
  ), url);

  const signIn = () => Response.redirect(
    new URL(`/auth?next=${encodeURIComponent(url.pathname)}`, url).toString(), 302
  );

  const token = bearerToken(request);
  if (!token) return signIn();

  let payload = null;
  try {
    payload = await verifyJwt(env, token);
  } catch { /* treated as invalid */ }
  if (!payload?.sub || !payload.sid) return signIn();

  const session = await env.DB.prepare('SELECT id, user_id, expires_at FROM sessions WHERE id = ?')
    .bind(payload.sid).first();
  if (!session || session.user_id !== payload.sub || Number(session.expires_at) <= Date.now()) {
    return signIn();
  }

  const user = await env.DB.prepare(
    'SELECT id, name, email, role, is_active FROM users WHERE id = ? AND deleted_at IS NULL'
  ).bind(payload.sub).first();
  if (!user || !Number(user.is_active)) return signIn();
  if (user.role !== 'admin') return forbidden();

  const nonce = randomNonce();
  const page = renderAdminPage({ user, path: url.pathname, nonce, sessionToken: token });
  return hardenResponse(
    new Response(page, { headers: { ...HTML, 'content-security-policy': cspWithNonce(nonce) } }),
    url,
    { nonce },
  );
};
