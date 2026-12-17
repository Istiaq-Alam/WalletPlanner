/**
 * Minimal Web Push sender for Cloudflare Workers.
 *
 * Supports VAPID (ES256) and RFC 8291 aes128gcm encryption with Web Crypto.
 * No Node packages are needed.
 */

const encoder = new TextEncoder();

function bytesToB64url(bytes) {
  let binary = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBytes(text) {
  const value = String(text || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = value + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concatBytes(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hmacSha256(keyBytes, data) {
  const key = await crypto.subtle.importKey(
    'raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
}

async function hkdf(salt, ikm, info, length) {
  const prk = await hmacSha256(salt, ikm);
  let previous = new Uint8Array(0);
  let output = new Uint8Array(0);
  let counter = 1;
  while (output.length < length) {
    previous = await hmacSha256(prk, concatBytes(previous, info, new Uint8Array([counter])));
    output = concatBytes(output, previous);
    counter += 1;
  }
  return output.slice(0, length);
}

/** Build VAPID authorization headers for one push endpoint. */
export async function vapidHeaders(env, endpoint) {
  const publicKey = String(env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = String(env.VAPID_PRIVATE_KEY || '').trim();
  if (!publicKey || !privateKey) {
    throw Object.assign(new Error('Web Push is not configured'), { code: 'web_push_not_configured' });
  }
  const publicBytes = b64urlToBytes(publicKey);
  if (publicBytes.length !== 65 || publicBytes[0] !== 4) {
    throw Object.assign(new Error('VAPID_PUBLIC_KEY is not a P-256 public key'), { code: 'bad_vapid_key' });
  }
  const privateBytes = b64urlToBytes(privateKey);
  if (privateBytes.length !== 32) {
    throw Object.assign(new Error('VAPID_PRIVATE_KEY is not a P-256 private key'), { code: 'bad_vapid_key' });
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: bytesToB64url(publicBytes.slice(1, 33)),
    y: bytesToB64url(publicBytes.slice(33, 65)),
    d: bytesToB64url(privateBytes),
    ext: false,
  };
  const key = await crypto.subtle.importKey(
    'jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'],
  );
  const aud = new URL(endpoint).origin;
  const header = bytesToB64url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const now = Math.floor(Date.now() / 1000);
  const sub = `mailto:${env.SUPPORT_EMAIL || 'support@walletplanner.pages.dev'}`;
  const payload = bytesToB64url(encoder.encode(JSON.stringify({
    aud, exp: now + 12 * 60 * 60, sub,
  })));
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(`${header}.${payload}`),
  );
  const jwt = `${header}.${payload}.${bytesToB64url(signature)}`;
  return {
    Authorization: `vapid t=${jwt}, k=${publicKey}`,
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: '86400',
    Urgency: 'normal',
  };
}

/** Encrypt one JSON payload for a Web Push subscription. */
export async function encryptWebPush(subscription, payload) {
  const p256dh = b64urlToBytes(subscription.p256dh);
  const authSecret = b64urlToBytes(subscription.auth);
  if (p256dh.length !== 65 || authSecret.length !== 16) {
    throw Object.assign(new Error('Invalid Web Push subscription keys'), { code: 'bad_subscription' });
  }

  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'],
  );
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const uaKey = await crypto.subtle.importKey(
    'raw', p256dh, { name: 'ECDH', namedCurve: 'P-256' }, false, [],
  );
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaKey }, ephemeral.privateKey, 256,
  ));

  // RFC 8291: turn the ECDH secret into the input keying material.
  const keyInfo = concatBytes(
    encoder.encode('WebPush: info\0'), p256dh, asPublic,
  );
  const ikm = await hkdf(authSecret, shared, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12);

  const plaintext = concatBytes(
    encoder.encode(typeof payload === 'string' ? payload : JSON.stringify(payload)),
    new Uint8Array([2]),
  );
  const aesKey = await crypto.subtle.importKey(
    'raw', cek, { name: 'AES-GCM' }, false, ['encrypt'],
  );
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, plaintext,
  ));

  // Header: salt (16) + record size (4) + key id length (1) + public key (65).
  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096);
  return concatBytes(salt, recordSize, new Uint8Array([asPublic.length]), asPublic, ciphertext);
}

/** Send one Web Push notification. Returns { ok, status, gone }. */
export async function sendWebPush(env, subscription, payload) {
  const headers = await vapidHeaders(env, subscription.endpoint);
  const body = await encryptWebPush(subscription, payload);
  const response = await fetch(subscription.endpoint, { method: 'POST', headers, body });
  return {
    ok: response.ok || response.status === 201 || response.status === 202,
    status: response.status,
    gone: response.status === 404 || response.status === 410,
  };
}
