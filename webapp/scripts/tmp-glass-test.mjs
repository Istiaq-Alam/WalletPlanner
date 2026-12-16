import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '/home/spyder/.nvm/versions/node/v26.12.1/lib/node_modules/playwright/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath.startsWith('/api/')) { res.writeHead(503, { 'content-type': 'application/json' }); res.end('{"error":"offline"}'); return; }
  let file = path.join(root, urlPath);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(8792, r));
const browser = await chromium.launch();

async function shot(name, { width, height, theme, scale = 2 }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.goto('http://localhost:8792/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(600);
  await page.evaluate(async ({ theme }) => {
    const enc = new TextEncoder();
    const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    const key = await crypto.subtle.importKey('raw', enc.encode('secret123'), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: Uint8Array.from(salt.match(/.{2}/g).map((p) => parseInt(p, 16))), iterations: 100000, hash: 'SHA-256' }, key, 256);
    localStorage.setItem('wp_accounts', JSON.stringify([{ id: 'testuser', name: 'Test User', email: 'test@example.com', role: 'user', token: 'faketoken', salt, verifier: `pbkdf2$100000$${salt}$${hex(new Uint8Array(bits))}` }]));
    localStorage.setItem('wp_onboarded', '1');
    localStorage.setItem('wp_settings', JSON.stringify({ owner_id: 'testuser', skin: 'liquidglass', theme, accent: 'teal', lang: 'en' }));
    const db = await import('/js/db-offline.js');
    await db.setActiveUser('testuser');
    await db.seedDefaults();
    const wallets = await db.getAll('wallets');
    const cats = await db.getAll('categories');
    const wallet = wallets[0];
    const transport = cats.find((c) => c.id === 'cat_transport');
    const school = cats.find((c) => c.id === 'cat_school');
    const at = (day) => new Date(2026, 11, day, 12, 0, 0).getTime();
    await db.putRow('transactions', { type: 'expense', category_id: transport.id, wallet_id: wallet.id, amount_minor: 20000, note: 'Ride', transaction_at: at(15), is_pending: 0 });
    await db.putRow('transactions', { type: 'expense', category_id: school.id, wallet_id: wallet.id, amount_minor: 5000, note: 'Book', transaction_at: at(15), is_pending: 0 });
    await db.putRow('transactions', { type: 'expense', category_id: transport.id, wallet_id: wallet.id, amount_minor: 10000, note: 'Ride', transaction_at: at(20), is_pending: 0 });
    await db.putRow('transactions', { type: 'income', category_id: 'cat_salary', wallet_id: wallet.id, amount_minor: 41000, note: 'Allowance', transaction_at: at(10), is_pending: 0 });
    await db.putRow('transactions', { type: 'expense', category_id: transport.id, wallet_id: wallet.id, amount_minor: 5000, note: 'Ride', transaction_at: at(25), is_pending: 0 });
    history.replaceState({}, '', '/');
  }, { theme });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  const info = await page.evaluate(() => {
    const card = document.querySelector('.card');
    const cs = card ? getComputedStyle(card) : null;
    return {
      skin: document.documentElement.dataset.skin,
      active: localStorage.getItem('wp_active_user_id'),
      onboarded: localStorage.getItem('wp_onboarded'),
      settings: localStorage.getItem('wp_settings'),
      path: location.pathname,
      theme: document.documentElement.dataset.theme,
      cardBg: cs?.backgroundColor,
      cardBgImage: cs?.backgroundImage,
      cardBlur: cs?.backdropFilter,
      cardBorder: cs?.borderColor,
      cardShadow: cs?.boxShadow,
      bodyBefore: getComputedStyle(document.body, '::before').backgroundImage,
    };
  });
  console.log(name, JSON.stringify(info, null, 2));
  await page.screenshot({ path: `/tmp/glass-${name}.png`, fullPage: false });
  await context.close();
}

await shot('mobile-dark', { width: 390, height: 844, theme: 'dark' });
await shot('mobile-light', { width: 390, height: 844, theme: 'light' });
await shot('desktop-dark', { width: 1280, height: 900, theme: 'dark', scale: 1 });
await shot('desktop-light', { width: 1280, height: 900, theme: 'light', scale: 1 });
await browser.close();
server.close();
