/**
 * Generate a VAPID key pair for Web Push.
 * Run: node scripts/generate-vapid.mjs
 * Keep the private key out of git. Put both values in Cloudflare secrets:
 *   wrangler pages secret put VAPID_PUBLIC_KEY
 *   wrangler pages secret put VAPID_PRIVATE_KEY
 *   wrangler secret put VAPID_PUBLIC_KEY --config wrangler.push.jsonc
 *   wrangler secret put VAPID_PRIVATE_KEY --config wrangler.push.jsonc
 */
import { createECDH } from 'node:crypto';

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const publicKey = ecdh.getPublicKey(null, 'uncompressed');
const privateKey = ecdh.getPrivateKey();
console.log(JSON.stringify({
  VAPID_PUBLIC_KEY: publicKey.toString('base64url'),
  VAPID_PRIVATE_KEY: privateKey.toString('base64url'),
}, null, 2));
