import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '/home/spyder/.nvm/versions/node/v26.12.1/lib/node_modules/playwright/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath.startsWith('/api/')) { res.writeHead(503, { 'content-type': 'application/json' }); res.end('{"error":"offline"}'); return; }
  let file = path.join(root, urlPath);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(8791, r));
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2 });
const page = await context.newPage();
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto('http://localhost:8791/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(800);
await page.evaluate(async () => {
  const enc = new TextEncoder();
  const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const key = await crypto.subtle.importKey('raw', enc.encode('secret123'), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: Uint8Array.from(salt.match(/.{2}/g).map((p) => parseInt(p, 16))), iterations: 100000, hash: 'SHA-256' }, key, 256);
  localStorage.setItem('wp_accounts', JSON.stringify([{ id: 'testuser', name: 'Test User', email: 'test@example.com', role: 'user', token: 'faketoken', salt, verifier: `pbkdf2$100000$${salt}$${hex(new Uint8Array(bits))}` }]));
  localStorage.setItem('wp_onboarded', '1');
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
});
await page.evaluate(() => { history.replaceState({}, '', '/analytics'); });
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
const info = await page.evaluate(() => {
  const path = document.querySelector('.spline-path');
  const area = document.querySelector('.spline-area');
  const svg = document.querySelector('.spline-svg');
  const cs = path ? getComputedStyle(path) : null;
  return {
    path: location.pathname,
    title: document.title,
    area: area ? area.getBoundingClientRect().toJSON() : null,
    svg: svg ? svg.getBoundingClientRect().toJSON() : null,
    d: path?.getAttribute('d')?.slice(0, 220),
    dasharray: cs?.strokeDasharray,
    dashoffset: cs?.strokeDashoffset,
    totalLength: path?.getTotalLength(),
    bbox: path?.getBBox(),
    ticks: [...document.querySelectorAll('.spline-yaxis span')].map((s) => s.textContent),
    xlabels: [...document.querySelectorAll('.spline-xaxis span')].map((s) => s.textContent),
    dpr: devicePixelRatio,
    ua: navigator.userAgent,
  };
});
console.log(JSON.stringify(info, null, 2));
await page.screenshot({ path: '/tmp/graph-desktop.png', fullPage: false });
await page.evaluate(() => { const p = document.querySelector('.spline-path'); p.style.strokeDasharray = 'none'; p.style.strokeDashoffset = '0'; });
await page.waitForTimeout(100);
await page.screenshot({ path: '/tmp/graph-nodash.png', fullPage: false });
await page.evaluate(() => { const p = document.querySelector('.spline-path'); p.removeAttribute('pathLength'); p.style.strokeDasharray = 'none'; p.style.strokeDashoffset = '0'; });
await page.waitForTimeout(100);
await page.screenshot({ path: '/tmp/graph-novec.png', fullPage: false });
await page.evaluate(() => { const p = document.querySelector('.spline-path'); const len = p.getTotalLength(); p.style.strokeDasharray = String(len); p.style.strokeDashoffset = '0'; });
await page.waitForTimeout(100);
await page.screenshot({ path: '/tmp/graph-len.png', fullPage: false });
await browser.close();
server.close();
