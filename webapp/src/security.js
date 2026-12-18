/**
 * Security headers for every answer.
 *
 * The API, the admin page and the static app all use these values, so one
 * change reaches every response. public/_headers holds the same values for
 * plain static assets served by the Pages edge.
 */

export const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob: https://*.googleusercontent.com; "
    + "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; "
    + "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

export const HSTS = 'max-age=31536000; includeSubDomains';

/**
 * The same policy, but it also allows inline scripts that carry this nonce.
 * The private admin page builds its markup on the server, so its two inline
 * scripts need the nonce; every other response keeps plain 'self'.
 */
export function cspWithNonce(nonce) {
  return SECURITY_HEADERS['content-security-policy']
    .replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`);
}

/** Copy the security headers onto an answer, unless it already has them. */
export function hardenResponse(response, url, { nonce } = {}) {
  // WebSocket upgrades carry a special response; wrapping it loses the socket.
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (nonce && headers.has('content-security-policy')) {
    headers.set('content-security-policy', cspWithNonce(nonce));
  }
  if (url && url.protocol === 'https:' && !headers.has('strict-transport-security')) {
    headers.set('strict-transport-security', HSTS);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
