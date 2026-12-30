const fs = require('node:fs');
const { chromium } = require('playwright');

const label = process.argv[2] || 'run';
const token = fs.readFileSync('/tmp/perf_token.txt', 'utf8').trim();
const userId = 'usr_c3d4421cef004e0288f4';
const base = 'http://127.0.0.1:8788';

function stats(samples) {
  const arr = samples.slice().sort((a, b) => a - b);
  const sum = arr.reduce((a, b) => a + b, 0);
  const median = arr[Math.floor(arr.length / 2)] || 0;
  const p95 = arr[Math.floor(arr.length * 0.95)] || 0;
  const max = arr[arr.length - 1] || 0;
  const long = arr.filter((v) => v > 33.4).length;
  const fps = samples.length > 1 ? ((samples.length - 1) / (samples.reduce((a, b) => a + b, 0) / 1000)) : 0;
  return {
    frames: samples.length,
    avg_ms: +(sum / Math.max(1, samples.length)).toFixed(1),
    median_ms: +median.toFixed(1),
    p95_ms: +p95.toFixed(1),
    max_ms: +max.toFixed(1),
    over_33ms: long,
    fps: +fps.toFixed(1),
  };
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  });
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  await page.addInitScript(({ token, userId }) => {
    localStorage.setItem('wp_active_user_id', userId);
    localStorage.setItem('wp_accounts', JSON.stringify([{
      id: userId, name: 'Istiaq Alam', email: 'demo.shots@example.com', role: 'admin',
      token, locale: 'en', last_active_at: Date.now(),
    }]));
    localStorage.setItem('wp_settings', JSON.stringify({ skin: 'liquidglass', theme: 'light', accent: 'teal', lang: 'en', owner_id: userId }));
    localStorage.setItem('wp_locale', 'en');
    localStorage.setItem('wp_perf_mode', 'high');
    localStorage.setItem('wp_onboarded', '1');
    localStorage.setItem('wp_tour_done_' + userId, '1');
    sessionStorage.setItem('wp_splash', '1');
  }, { token, userId });

  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  for (let i = 0; i < 4; i += 1) {
    const skip = page.getByRole('button', { name: /skip/i });
    if (await skip.count() && await skip.first().isVisible().catch(() => false)) {
      await skip.first().click().catch(() => {});
      await page.waitForTimeout(400);
    }
  }
  await page.waitForTimeout(1200);

  const info = await page.evaluate(() => {
    const all = [...document.querySelectorAll('*')];
    let blurred = 0;
    const sample = [];
    for (const el of all) {
      const cs = getComputedStyle(el);
      const bf = cs.backdropFilter || cs.webkitBackdropFilter || '';
      if (bf && bf !== 'none') {
        blurred += 1;
        if (sample.length < 8) sample.push(`${el.tagName.toLowerCase()}.${String(el.className || '').split(' ').slice(0, 2).join('.')}: ${bf}`);
      }
    }
    return {
      skin: document.documentElement.dataset.skin,
      perf: document.documentElement.dataset.perf,
      blurredCount: blurred,
      blurredSample: sample,
      viewTransition: Boolean(document.startViewTransition),
      viewHeight: document.querySelector('#view')?.getBoundingClientRect().height || 0,
      bodyHeight: document.documentElement.scrollHeight,
    };
  });
  console.log('INFO', JSON.stringify(info));

  const startRecorder = () => page.evaluate(() => {
    window.__frameStats = { samples: [], active: true, long: [] };
    let last = performance.now();
    try {
      window.__longObs?.disconnect();
      window.__longObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__frameStats.long.push(Math.round(entry.duration));
      });
      window.__longObs.observe({ type: 'longtask', buffered: false });
    } catch { /* unsupported */ }
    const tick = (now) => {
      if (!window.__frameStats.active) return;
      window.__frameStats.samples.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const stopRecorder = () => page.evaluate(() => {
    window.__frameStats.active = false;
    try { window.__longObs?.disconnect(); } catch {}
    return { samples: window.__frameStats.samples.slice(1), long: window.__frameStats.long };
  });

  // Scroll measurement with real touch scroll gestures.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  await startRecorder();
  for (let i = 0; i < 2; i += 1) {
    await client.send('Input.synthesizeScrollGesture', {
      x: 195, y: 430, yDistance: -700, speed: 900, gestureSourceType: 'touch',
    });
    await page.waitForTimeout(80);
    await client.send('Input.synthesizeScrollGesture', {
      x: 195, y: 430, yDistance: 700, speed: 900, gestureSourceType: 'touch',
    });
    await page.waitForTimeout(80);
  }
  await page.waitForTimeout(400);
  const scroll = await stopRecorder();
  console.log('SCROLL', JSON.stringify({ ...stats(scroll.samples), longTasks: scroll.long }));

  // Route transition measurement across all bottom tabs.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);
  const routes = ['/budgets', '/analytics', '/transactions', '/'];
  await startRecorder();
  for (const route of routes) {
    const tab = page.locator(`.tabbar [data-route="${route}"]`).first();
    if (await tab.count()) {
      await tab.click({ force: true }).catch(() => {});
      await page.waitForTimeout(650);
    }
  }
  const routing = await stopRecorder();
  console.log('ROUTES', JSON.stringify({ ...stats(routing.samples), longTasks: routing.long }));

  await page.screenshot({ path: `/tmp/perf-glass-${label}.png`, fullPage: false });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  console.log('DONE', label);
  await browser.close();
})().catch((err) => { console.error(err); process.exit(1); });
