const fs = require('node:fs');
const { chromium } = require('playwright');

const token = fs.readFileSync('/tmp/perf_token.txt', 'utf8').trim();
const userId = 'usr_c3d4421cef004e0288f4';
const base = 'http://127.0.0.1:8788';

function initScript(theme) {
  return ({ token, userId, theme }) => {
    localStorage.setItem('wp_active_user_id', userId);
    localStorage.setItem('wp_accounts', JSON.stringify([{
      id: userId, name: 'Istiaq Alam', email: 'demo.shots@example.com', role: 'admin',
      token, locale: 'en', last_active_at: Date.now(),
    }]));
    localStorage.setItem('wp_settings', JSON.stringify({ skin: 'liquidglass', theme, accent: 'teal', lang: 'en', owner_id: userId }));
    localStorage.setItem('wp_locale', 'en');
    localStorage.setItem('wp_perf_mode', 'high');
    localStorage.setItem('wp_onboarded', '1');
    localStorage.setItem('wp_tour_done_' + userId, '1');
    sessionStorage.setItem('wp_splash', '1');
    window.__vtCalls = 0;
    window.addEventListener('DOMContentLoaded', () => {
      if (document.startViewTransition) {
        const orig = document.startViewTransition.bind(document);
        document.startViewTransition = (...args) => { window.__vtCalls += 1; return orig(...args); };
      }
    });
  };
}

async function blurInfo(page) {
  return page.evaluate(() => {
    const all = [...document.querySelectorAll('*')];
    let blurred = 0;
    for (const el of all) {
      const cs = getComputedStyle(el);
      const bf = cs.backdropFilter || cs.webkitBackdropFilter || '';
      if (bf && bf !== 'none') blurred += 1;
    }
    return { skin: document.documentElement.dataset.skin, theme: document.documentElement.dataset.theme, blurred, vtCalls: window.__vtCalls || 0 };
  });
}

async function waitHome(page) {
  await page.waitForTimeout(2800);
  for (let i = 0; i < 3; i += 1) {
    const skip = page.getByRole('button', { name: /skip/i });
    if (await skip.count() && await skip.first().isVisible().catch(() => false)) {
      await skip.first().click().catch(() => {});
      await page.waitForTimeout(300);
    }
  }
  await page.waitForTimeout(900);
}

async function openSheet(page) {
  const fab = page.locator('.fab').filter({ visible: true }).first();
  if (await fab.count()) {
    await fab.click({ force: true });
    await page.waitForTimeout(450);
  }
  return (await page.locator('.sheet').count()) > 0;
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const errors = [];

  // Mobile light
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push('mobile light: ' + String(e)));
  await page.addInitScript(initScript('light'), { token, userId, theme: 'light' });
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await waitHome(page);
  console.log('MOBILE_LIGHT_HOME', JSON.stringify(await blurInfo(page)));
  await page.screenshot({ path: '/tmp/glass-mobile-light.png' });

  // Mobile route transition check
  const beforeVt = await page.evaluate(() => window.__vtCalls || 0);
  await page.locator('.tabbar [data-route="/budgets"]').first().click({ force: true });
  let sawRouteIn = false;
  for (let i = 0; i < 30; i += 1) {
    if (await page.evaluate(() => document.getElementById('view')?.classList.contains('route-in'))) { sawRouteIn = true; break; }
    await page.waitForTimeout(25);
  }
  await page.waitForTimeout(550);
  const afterVt = await page.evaluate(() => window.__vtCalls || 0);
  console.log('MOBILE_ROUTE', JSON.stringify({ sawRouteIn, vtCallsBefore: beforeVt, vtCallsAfter: afterVt, path: await page.evaluate(() => location.pathname), blurred: (await blurInfo(page)).blurred }));
  await page.screenshot({ path: '/tmp/glass-mobile-budgets.png' });

  // Sheet on budgets
  await page.locator('.tabbar [data-route="/"]').first().click({ force: true });
  await page.waitForTimeout(650);
  const sheetOpen = await openSheet(page);
  console.log('MOBILE_SHEET', JSON.stringify({ sheetOpen, ...(await blurInfo(page)) }));
  await page.screenshot({ path: '/tmp/glass-mobile-sheet.png' });
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(300);

  // Mobile dark
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('wp_settings') || '{}');
    s.theme = 'dark';
    localStorage.setItem('wp_settings', JSON.stringify(s));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitHome(page);
  console.log('MOBILE_DARK_HOME', JSON.stringify(await blurInfo(page)));
  await page.screenshot({ path: '/tmp/glass-mobile-dark.png' });
  await openSheet(page);
  await page.screenshot({ path: '/tmp/glass-mobile-dark-sheet.png' });
  await context.close();

  // Desktop light check
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const dpage = await dctx.newPage();
  dpage.on('pageerror', (e) => errors.push('desktop: ' + String(e)));
  await dpage.addInitScript(initScript('light'), { token, userId, theme: 'light' });
  await dpage.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await waitHome(dpage);
  console.log('DESKTOP_HOME', JSON.stringify(await blurInfo(dpage)));
  await dpage.screenshot({ path: '/tmp/glass-desktop-light.png' });
  const dBVt = await dpage.evaluate(() => window.__vtCalls || 0);
  await dpage.locator('.tabbar [data-route="/budgets"]').first().click({ force: true });
  await dpage.waitForTimeout(650);
  console.log('DESKTOP_ROUTE', JSON.stringify({ vtCallsBefore: dBVt, vtCallsAfter: await dpage.evaluate(() => window.__vtCalls || 0), path: await dpage.evaluate(() => location.pathname) }));
  await dctx.close();

  console.log('ERRORS', JSON.stringify(errors));
  await browser.close();
})().catch((err) => { console.error(err); process.exit(1); });
