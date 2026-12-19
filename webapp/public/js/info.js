/**
 * /info — landing and install page.
 *
 * Vanilla ES module, no build step and no framework. Three parts:
 *   1. the 3D stage (CSS 3D rig, pointer tilt, touch orbit, Canvas grid)
 *   2. the phone and gallery previews (the same markup, two sizes)
 *   3. the install engine (beforeinstallprompt, iOS walkthrough, QR fallback)
 *
 * Everything respects prefers-reduced-motion and the app theme tokens.
 */

// Put your own Buy Me a Coffee / Ko-fi URL here when you have one. Until then
// the coffee button opens a mail draft to the developer.
const COFFEE_URL = '';

// Android app download. Every tap reads the latest GitHub release so a new
// release does not need a web deploy.
const GITHUB_RELEASE_API = 'https://api.github.com/repos/Istiaq-Alam/WalletPlanner/releases/latest';
const GITHUB_RELEASE_PAGE = 'https://github.com/Istiaq-Alam/WalletPlanner/releases/latest';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

/* ------------------------------- language -------------------------------- */

const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
let lang = localStorage.getItem('wp_info_lang') === 'bn' ? 'bn' : 'en';

const bn = (value) => (lang === 'bn' ? String(value).replace(/[0-9]/g, (d) => BN_DIGITS[+d]) : String(value));
const t = (en, bnText) => (lang === 'bn' ? bnText : en);

function applyLanguage() {
  document.documentElement.lang = lang;
  document.documentElement.dataset.lang = lang;
  for (const node of $$('[data-bn]')) {
    if (!node.dataset.en) node.dataset.en = node.textContent;
    node.textContent = lang === 'bn' ? node.dataset.bn : node.dataset.en;
  }
  for (const link of $$('[data-manual-link]')) {
    link.href = `/docs/walletplanner-user-manual-${lang === 'bn' ? 'bn' : 'en'}.pdf`;
  }
  paintPhone();
  paintGallery();
  applyInstallCopy();
}

/* -------------------------------- theme ---------------------------------- */

const savedTheme = localStorage.getItem('wp_info_theme');
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)');
let theme = savedTheme === 'dark' || savedTheme === 'light'
  ? savedTheme
  : (prefersDark.matches ? 'dark' : 'light');

function applyTheme() {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0F1412' : '#F6F8F7');
}

/* ------------------------------ previews --------------------------------- */

/* ------------------------------ phone screen ------------------------------ */

// The 3D phone shows the real captures, so what people see is what they get.
const PHONE_SHOTS = {
  home: '/screenshots/home.png',
  metro: '/screenshots/home-metro.png',
  budgets: '/screenshots/budgets.png',
  insights: '/screenshots/insights.png',
  goals: '/screenshots/goals.png',
};
let phoneTab = 'home';

function paintPhone() {
  const host = $('#phone-screen');
  if (!host) return;
  const src = PHONE_SHOTS[phoneTab] || PHONE_SHOTS.home;
  if (host.querySelector('img')?.getAttribute('src') === src) return;
  host.innerHTML = `<img class="phone-shot" src="${src}" alt="WalletPlanner ${phoneTab} screen" decoding="async" />`;
}

/* ---------------------------- gallery previews ---------------------------- */

// Real captures from the app. A drop-in at /assets/screenshots/screen-N.png
// wins over the shipped file, so new captures need no code change.
const GALLERY = {
  home: { file: 'home', label: 'Home dashboard' },
  metro: { file: 'home-metro', label: 'Metro card home' },
  budgets: { file: 'budgets', label: 'Budget planner' },
  insights: { file: 'insights', label: 'Insights' },
  entry: { file: 'entry', label: 'Fast entry' },
  goals: { file: 'goals', label: 'Savings goals' },
  premium: { file: 'premium-member', label: 'WalletPremium member page' },
  family: { file: 'family-feed', label: 'WalletFamily feed' },
  'family-insights': { file: 'family-insights', label: 'WalletFamily insights' },
  'family-members': { file: 'family-members', label: 'WalletFamily members' },
  trips: { file: 'trips-list', label: 'WalletTrip list' },
  'trip-home': { file: 'trip-home', label: 'WalletTrip home' },
  'trip-budget': { file: 'trip-budget', label: 'Trip Budget' },
  'trip-pools': { file: 'trip-pools', label: 'Cash and card pool graphs' },
  'trip-chat': { file: 'trip-chat', label: 'WalletTrip group chat' },
  'trip-onboarding': { file: 'trip-onboarding', label: 'WalletTrip guide' },
  notifications: { file: 'settings-notifications', label: 'Notification settings' },
};
const GALLERY_ORDER = Object.keys(GALLERY);

function paintGallery() {
  for (const figure of $$('.shot')) {
    const body = $('[data-shot-body]', figure);
    if (!body) continue;
    const kind = figure.dataset.screen;
    const entry = GALLERY[kind] || GALLERY.home;
    const number = GALLERY_ORDER.indexOf(kind) + 1;
    const sources = [`/assets/screenshots/screen-${number}.png`, `/screenshots/${entry.file}.png`];

    body.innerHTML = '';
    const img = document.createElement('img');
    img.alt = `${entry.label} in WalletPlanner`;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.dataset.slot = kind;
    let next = 0;
    img.addEventListener('error', () => {
      next += 1;
      if (next < sources.length) img.src = sources[next];
      else placeholder(body, number, entry.label);
    });
    img.src = sources[0];
    body.append(img);
  }
}

// No capture yet: say exactly which file is missing instead of faking a screen.
function placeholder(body, number, label) {
  body.innerHTML = `<div class="shot-missing"><strong>${t('Screen', 'স্ক্রিন')} ${number}</strong>
    <span>${label}</span>
    <code>/screenshots/screen-${number}.png</code></div>`;
}

/* ------------------------------ 3D stage --------------------------------- */

const rig = $('#stage-rig');
const stage = $('#stage');
let ry = -14;
let rx = 0;
let autoOrbit = false;
let dragging = false;
let pointer = { x: 0, y: 0 };
let velocity = { x: 0, y: 0 };

function paintRig() {
  if (!rig) return;
  const safeRy = Math.max(-34, Math.min(34, ry));
  const safeRx = Math.max(-18, Math.min(18, rx));
  rig.style.setProperty('--ry', `${safeRy.toFixed(2)}deg`);
  rig.style.setProperty('--rx', `${safeRx.toFixed(2)}deg`);
  // Floating layers separate a little more as the rig turns away from centre.
  for (const card of $$('.float-card', rig)) {
    const depth = Number(card.dataset.depth || 0);
    const extra = Math.abs(safeRy) / 34 * 10;
    card.style.transform = `translate3d(${safeRy * 0.22}px, ${-safeRx * 0.22}px, ${(depth + extra).toFixed(1)}px)`;
  }
}

function stagePointerMove(event) {
  if (reduced.matches) return;
  const rect = stage.getBoundingClientRect();
  const dx = (event.clientX - rect.left) / rect.width - 0.5;
  const dy = (event.clientY - rect.top) / rect.height - 0.5;
  velocity.x = (event.clientX - pointer.x) * 0.5;
  velocity.y = (event.clientY - pointer.y) * 0.5;
  pointer = { x: event.clientX, y: event.clientY };
  if (!dragging) {
    ry = -14 + dx * 30;
    rx = -dy * 18;
  }
  paintRig();
  canvasPoke(dx, dy);
}

function stageDown(event) {
  if (reduced.matches) return;
  // Buttons and cards inside the stage stay clickable: only the empty stage
  // starts a drag. No pointer capture, so a click still reaches its target.
  if (event.target.closest('button, a, .float-card, .phone-tabs')) return;
  dragging = true;
  rig?.classList.add('dragging');
}

function stageDrag(event) {
  if (!dragging) return;
  ry += event.movementX * 0.4;
  rx -= event.movementY * 0.3;
  paintRig();
}

function stageUp() {
  dragging = false;
  rig?.classList.remove('dragging');
  if (!autoOrbit) {
    // Ease back to a readable angle, the same way the app settles.
    ry = ry > 0 ? 8 : -14;
    rx = 0;
    paintRig();
  }
}

function resetView() {
  ry = -14;
  rx = 0;
  autoOrbit = false;
  $('#auto-orbit')?.setAttribute('aria-pressed', 'false');
  paintRig();
}

/* ------------------------------ canvas ----------------------------------- */

const canvas = $('#stage-canvas');
let ctx = null;
let dots = [];
let pointerInfluence = { x: 0, y: 0 };
let scrollDepth = 0;
let rafId = 0;

function sizeCanvas() {
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
  ctx = canvas.getContext('2d');
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!dots.length) {
    dots = Array.from({ length: 34 }, () => ({
      x: Math.random(), y: Math.random(),
      z: 0.3 + Math.random() * 0.7,
      v: 0.0002 + Math.random() * 0.0005,
    }));
  }
}

function canvasPoke(dx, dy) {
  pointerInfluence = { x: dx, y: dy };
}

function drawCanvas() {
  rafId = 0;
  if (!ctx || !canvas) return;
  const rect = canvas.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;
  ctx.clearRect(0, 0, w, h);
  if (reduced.matches) return;

  const styles = getComputedStyle(document.documentElement);
  const line = styles.getPropertyValue('--border-subtle').trim() || '#E8ECEA';
  const accent = styles.getPropertyValue('--accent-bright').trim() || '#00C698';

  // Isometric mint grid, tipped to sit under the phone.
  const step = Math.max(34, w / 12);
  ctx.save();
  ctx.translate(w / 2, h * 0.5);
  ctx.rotate(-0.32);
  ctx.scale(1, 0.52);
  ctx.strokeStyle = line;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1;
  const skew = pointerInfluence.x * 26;
  for (let x = -w; x <= w; x += step) {
    ctx.beginPath();
    ctx.moveTo(x + skew, -h);
    ctx.lineTo(x - skew, h);
    ctx.stroke();
  }
  for (let y = -h; y <= h; y += step) {
    ctx.beginPath();
    ctx.moveTo(-w, y + scrollDepth * 40);
    ctx.lineTo(w, y - scrollDepth * 40);
    ctx.stroke();
  }
  ctx.restore();

  // Depth particles drift up and lean with the cursor.
  for (const dot of dots) {
    if (!dragging) dot.y -= dot.v * (1 + Math.abs(pointerInfluence.x) * 2);
    if (dot.y < -0.05) dot.y = 1.05;
    const x = dot.x * w + pointerInfluence.x * 30 * dot.z;
    const y = dot.y * h - scrollDepth * 24;
    ctx.beginPath();
    ctx.globalAlpha = 0.14 + dot.z * 0.3;
    ctx.fillStyle = dot.z > 0.7 ? accent : line;
    ctx.arc(x, y, dot.z * 1.9, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  rafId = requestAnimationFrame(drawCanvas);
}

function startCanvas() {
  sizeCanvas();
  if (!rafId && !reduced.matches) rafId = requestAnimationFrame(drawCanvas);
}

/* ---------------------------- install engine ----------------------------- */

let deferredPrompt = null;
let installState = 'idle';
const storeCard = $('#store-card');
const installNote = $('#install-note');

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = () => /Android/i.test(navigator.userAgent) && !isIOS();

function applyInstallCopy() {
  const labels = $$('[data-install-label]');
  for (const label of labels) {
    label.textContent = installState === 'downloading'
      ? t('Downloading…', 'ডাউনলোড হচ্ছে…')
      : isAndroid()
        ? t('Download APK', 'APK ডাউনলোড')
        : installState === 'done' || installState === 'standalone'
          ? t('Open app', 'অ্যাপ খুলুন')
          : installState === 'installing'
            ? t('Installing…', 'ইনস্টল হচ্ছে…')
            : t('Install app', 'ইনস্টল করুন');
  }
  const help = $('[data-install-help]');
  if (help) help.hidden = isAndroid() || !(installState === 'idle' || installState === 'done');
  if (!installNote) return;
  if (isAndroid()) {
    installNote.textContent = installState === 'downloading'
      ? t(
        'Download started. Open the APK file on your phone to install it. Allow install if Android asks.',
        'ডাউনলোড শুরু হয়েছে। ইন্সটল করতে ফোনে APK ফাইলটি খুলুন। Android জিজ্ঞেস করলে ইন্সটলের অনুমতি দিন।',
      )
      : t(
        'Android app: press Download APK to get the GitHub release file. Open it to install on your phone.',
        'Android অ্যাপ: GitHub রিলিজ ফাইল পেতে APK ডাউনলোড চাপুন। ফোনে ইন্সটল করতে ফাইলটি খুলুন।',
      );
  } else if (installState === 'standalone') {
    installNote.textContent = t(
      'Installed on this device. It opens full screen from your Home Screen.',
      'এই ডিভাইসে ইনস্টল করা আছে। হোম স্ক্রিন থেকে পুরো স্ক্রিনে খুলবে।',
    );
  } else if (installState === 'done') {
    installNote.textContent = t(
      'Installed ✓ — open it from your Home Screen, or press Open app.',
      'ইনস্টল হয়েছে ✓ — হোম স্ক্রিন থেকে খুলুন, অথবা “অ্যাপ খুলুন” চাপুন।',
    );
  } else if (isIOS()) {
    installNote.textContent = t(
      'On iPhone or iPad, press Install and follow the three Safari steps.',
      'আইফোন বা আইপ্যাডে ইনস্টল চাপুন, তারপর Safari-র তিনটি ধাপ অনুসরণ করুন।',
    );
  } else {
    installNote.textContent = t(
      'Free. No account needed to look around. Your entries stay on this device until you sync.',
      'ফ্রি। দেখতে অ্যাকাউন্ট লাগে না। সিঙ্ক না করলে এন্ট্রি এই ডিভাইসেই থাকে।',
    );
  }
}

function setInstallState(state) {
  installState = state;
  if (storeCard) storeCard.dataset.state = state;
  applyInstallCopy();
}

function setProgress(percent) {
  const circle = $('.store-ring circle');
  if (!circle) return;
  const circumference = 289;
  circle.style.strokeDashoffset = String(circumference * (1 - percent / 100));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runBrowserInstall() {
  const promptEvent = deferredPrompt;
  deferredPrompt = null;
  setInstallState('installing');
  const status = document.createElement('p');
  status.className = 'status-line';
  status.setAttribute('role', 'status');
  $('.store-action')?.appendChild(status);

  // The browser only opens its install dialog inside the click itself, so ask
  // first and let the progress ring play while the dialog is up.
  const promptCall = promptEvent.prompt();

  const phases = [
    [8, t('Preparing package…', 'প্যাকেজ তৈরি হচ্ছে…')],
    [42, t('Downloading (1.4 MB)…', 'ডাউনলোড হচ্ছে (১.৪ MB)…')],
    [72, t('Installing to Home Screen…', 'হোম স্ক্রিনে ইনস্টল হচ্ছে…')],
  ];
  for (const [value, text] of phases) {
    status.textContent = text;
    setProgress(value);
    await sleep(reduced.matches ? 120 : 620);
  }

  await promptCall.catch(() => {});
  const choice = await promptEvent.userChoice.catch(() => null);

  if (choice?.outcome === 'accepted') {
    setProgress(100);
    status.textContent = t('Installed ✓', 'ইনস্টল হয়েছে ✓');
    await sleep(320);
    status.remove();
    setInstallState('done');
  } else {
    setProgress(0);
    status.textContent = t('Install cancelled. Nothing changed.', 'ইনস্টল বাতিল হয়েছে। কিছু বদলায়নি।');
    await sleep(1400);
    status.remove();
    setInstallState('idle');
  }
}

function startInstall() {
  if (installState === 'installing' || installState === 'downloading') return;
  if (isAndroid()) {
    runAndroidDownload();
    return;
  }
  if (installState === 'done' || installState === 'standalone' || isStandalone()) {
    location.href = '/';
    return;
  }
  if (isIOS()) {
    openSheet('#ios-sheet');
    return;
  }
  if (deferredPrompt) {
    runBrowserInstall();
    return;
  }
  // Firefox and other browsers without the prompt: show the QR instead.
  openSheet('#qr-sheet');
}

async function resolveLatestApk() {
  const response = await fetch(GITHUB_RELEASE_API, {
    headers: { accept: 'application/vnd.github+json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`GitHub release check failed (${response.status})`);
  const release = await response.json();
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const apk = assets.find((asset) => (
    asset
    && typeof asset.name === 'string'
    && asset.name.toLowerCase().endsWith('.apk')
    && typeof asset.browser_download_url === 'string'
  ));
  return {
    url: apk ? apk.browser_download_url : (release.html_url || GITHUB_RELEASE_PAGE),
    name: apk ? apk.name : '',
  };
}

async function runAndroidDownload() {
  setInstallState('downloading');
  const status = document.createElement('p');
  status.className = 'status-line';
  status.setAttribute('role', 'status');
  status.textContent = t('Finding the latest release…', 'সর্বশেষ রিলিজ খোঁজা হচ্ছে…');
  $('.store-action')?.appendChild(status);

  let target = null;
  try {
    target = await resolveLatestApk();
  } catch (_) {
    target = null;
  }

  if (target) {
    const bridge = window.WalletPlannerUpdate;
    let startedNative = false;
    if (bridge && bridge.available === true && bridge.platform === 'android'
      && typeof bridge.downloadAndInstall === 'function' && /^https:\/\/github\.com\//.test(target.url)) {
      try {
        const result = await bridge.downloadAndInstall(target.url);
        startedNative = Boolean(result && result.ok !== false && !result.error);
      } catch { startedNative = false; }
    }
    status.textContent = t('Download started. Open the APK file to install.', 'ডাউনলোড শুরু হয়েছে। ইন্সটল করতে APK ফাইলটি খুলুন।');
    if (!startedNative) {
      const link = document.createElement('a');
      link.href = target.url;
      if (target.name) link.download = target.name;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
  } else {
    status.textContent = t('Could not load the latest release. Opening GitHub releases…', 'সর্বশেষ রিলিজ লোড হয়নি। GitHub রিলিজ খোলা হচ্ছে…');
    window.location.href = GITHUB_RELEASE_PAGE;
  }

  setTimeout(() => {
    status.remove();
    if (installState === 'downloading') setInstallState('idle');
  }, 3200);
}

/* -------------------------------- sheets --------------------------------- */

let lastFocus = null;

function openSheet(selector) {
  const sheet = $(selector);
  if (!sheet) return;
  lastFocus = document.activeElement;
  sheet.hidden = false;
  document.body.style.overflow = 'hidden';
  sheet.querySelector('button, [href]')?.focus({ preventScroll: true });
}

function closeSheet(sheet) {
  if (!sheet) return;
  sheet.hidden = true;
  document.body.style.overflow = '';
  lastFocus?.focus?.({ preventScroll: true });
}

/* ------------------------------- lightbox -------------------------------- */

let lbIndex = 0;

/** Draw the frame at `lbIndex`, with its caption and the position in the set. */
function paintLightbox() {
  const list = $$('.shot');
  const figure = list[lbIndex];
  const body = $('#lb-body');
  if (!figure || !body) return;
  const shot = $('img[data-slot]', figure);
  body.innerHTML = shot
    ? `<div class="shot-frame"><img src="${shot.src}" alt="${shot.alt}" /></div>`
    : '<p class="lb-caption">This screen has no capture yet.</p>';
  const caption = $('#lb-caption');
  if (caption) caption.textContent = $('figcaption strong', figure)?.textContent || '';
  const count = $('#lb-count');
  if (count) count.textContent = `${bn(lbIndex + 1)} / ${bn(list.length)}`;
  const prev = $('[data-lb-prev]');
  const next = $('[data-lb-next]');
  if (prev) prev.hidden = list.length < 2;
  if (next) next.hidden = list.length < 2;
}

/** Move one screenshot forward or back; wraps at both ends. */
function stepLightbox(delta) {
  const list = $$('.shot');
  if (list.length < 2) return;
  lbIndex = (lbIndex + delta + list.length) % list.length;
  paintLightbox();
  const body = $('#lb-body');
  if (body && !reduced.matches) {
    body.animate?.(
      [{ opacity: 0, transform: `translateX(${delta > 0 ? 22 : -22}px)` }, { opacity: 1, transform: 'none' }],
      { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
  }
}

function openLightbox(figure) {
  const box = $('#lightbox');
  if (!box) return;
  lbIndex = Math.max(0, $$('.shot').indexOf(figure));
  paintLightbox();
  box.hidden = false;
  document.body.style.overflow = 'hidden';
  $('.lb-close', box)?.focus({ preventScroll: true });
}

/* ------------------------------- boot ------------------------------------ */

function wire() {
  $('#theme-toggle')?.addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('wp_info_theme', theme);
    applyTheme();
    paintRig();
    if (!reduced.matches) {
      cancelAnimationFrame(rafId);
      rafId = 0;
      startCanvas();
    }
  });

  $('#lang-toggle')?.addEventListener('click', () => {
    lang = lang === 'bn' ? 'en' : 'bn';
    localStorage.setItem('wp_info_lang', lang);
    applyLanguage();
    paintRig();
  });

  for (const button of $$('[data-install]')) {
    button.addEventListener('click', startInstall);
  }
  if (COFFEE_URL) {
    for (const link of $$('[data-coffee]')) link.setAttribute('href', COFFEE_URL);
  }
  $('[data-install-help]')?.addEventListener('click', () => {
    if (isAndroid()) return;
    openSheet(isIOS() ? '#ios-sheet' : '#qr-sheet');
  });

  for (const tab of $$('[data-phone-tab]')) {
    tab.addEventListener('click', () => {
      phoneTab = tab.dataset.phoneTab;
      for (const other of $$('[data-phone-tab]')) {
        other.setAttribute('aria-pressed', String(other === tab));
      }
      paintPhone();
    });
  }

  const eye = $('#eye-toggle');
  eye?.addEventListener('click', () => {
    const shown = eye.getAttribute('aria-pressed') === 'true';
    eye.setAttribute('aria-pressed', String(!shown));
    const amount = $('#fc-amount');
    if (amount) amount.textContent = shown ? 'Tk 15,000.00' : 'Tk ••••••';
    eye.setAttribute('aria-label', shown ? 'Hide balance' : 'Show balance');
  });

  $('#reset-view')?.addEventListener('click', resetView);
  $('#auto-orbit')?.addEventListener('click', (event) => {
    autoOrbit = !autoOrbit;
    event.currentTarget.setAttribute('aria-pressed', String(autoOrbit));
  });

  stage?.addEventListener('pointermove', (event) => {
    stagePointerMove(event);
    stageDrag(event);
  });
  stage?.addEventListener('pointerdown', stageDown);
  stage?.addEventListener('pointerup', stageUp);
  stage?.addEventListener('pointercancel', stageUp);
  stage?.addEventListener('pointerleave', stageUp);

  // A mouse wheel over any screenshot rail moves it sideways with an eased
  // glide, the way a trackpad does. The page only takes the wheel once the row
  // has hit an end. Both the main and premium rails use the same behaviour.
  for (const rail of $$('.shot-rail')) {
    let railTarget = null;
    let railSettle = 0;

    rail.addEventListener('wheel', (event) => {
      if (event.ctrlKey) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const max = rail.scrollWidth - rail.clientWidth;
      // No overflow means nothing to move: let the page keep the wheel.
      if (max <= 0) return;
      const current = railTarget === null ? rail.scrollLeft : railTarget;
      const atStart = current <= 0.5 && event.deltaY < 0;
      const atEnd = current >= max - 0.5 && event.deltaY > 0;
      if (atStart || atEnd) return;
      event.preventDefault();
      railTarget = Math.max(0, Math.min(max, current + event.deltaY));
      // Native smooth scrolling eases the move and keeps scroll snapping happy.
      rail.scrollTo({ left: railTarget, behavior: reduced.matches ? 'auto' : 'smooth' });
      // Each wheel burst adds to the same goal, so fast scrolls do not fight.
      clearTimeout(railSettle);
      railSettle = setTimeout(() => { railTarget = null; }, 220);
    }, { passive: false });

    // Mouse drag also scrolls the rail sideways, like a finger on a phone.
    let dragFrom = null;
    let suppressClick = false;
    rail.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      dragFrom = { x: event.clientX, left: rail.scrollLeft, moved: false };
    });
    rail.addEventListener('pointermove', (event) => {
      if (!dragFrom) return;
      const dx = event.clientX - dragFrom.x;
      if (Math.abs(dx) > 4) dragFrom.moved = true;
      if (!dragFrom.moved) return;
      rail.scrollLeft = dragFrom.left - dx;
    });
    const endDrag = () => {
      if (dragFrom?.moved) {
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
      }
      dragFrom = null;
    };
    rail.addEventListener('pointerup', endDrag);
    rail.addEventListener('pointercancel', endDrag);
    rail.addEventListener('pointerleave', endDrag);
    rail.addEventListener('click', (event) => {
      if (!suppressClick) return;
      event.preventDefault();
      event.stopPropagation();
      suppressClick = false;
    }, true);
  }

  for (const figure of $$('.shot')) {
    figure.addEventListener('click', () => openLightbox(figure));
    figure.setAttribute('role', 'button');
    figure.tabIndex = 0;
    figure.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openLightbox(figure);
      }
    });
  }

  for (const button of $$('[data-close]')) {
    button.addEventListener('click', () => {
      closeSheet(button.closest('.sheet-backdrop'));
      const box = button.closest('.lightbox');
      if (box) {
        box.hidden = true;
        document.body.style.overflow = '';
      }
    });
  }
  for (const backdrop of $$('.sheet-backdrop')) {
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) closeSheet(backdrop);
    });
  }
  const lightbox = $('#lightbox');
  lightbox?.addEventListener('click', (event) => {
    if (event.target.id === 'lightbox') {
      event.target.hidden = true;
      document.body.style.overflow = '';
    }
  });

  $('[data-lb-prev]')?.addEventListener('click', () => stepLightbox(-1));
  $('[data-lb-next]')?.addEventListener('click', () => stepLightbox(1));

  // Swipe left or right on the full-screen view to move through the screens.
  // Touch uses touch events on purpose: Chrome cancels pointer events as soon
  // as the finger moves, so a pointer-only swipe never sees the end position.
  let swipeFrom = null;

  lightbox?.addEventListener('touchstart', (event) => {
    if (event.target.closest('button')) return;
    const touch = event.changedTouches[0];
    swipeFrom = { x: touch.clientX, y: touch.clientY };
  }, { passive: true });

  lightbox?.addEventListener('touchend', (event) => {
    if (!swipeFrom) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - swipeFrom.x;
    const dy = touch.clientY - swipeFrom.y;
    swipeFrom = null;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
    stepLightbox(dx < 0 ? 1 : -1);
  }, { passive: true });
  lightbox?.addEventListener('touchcancel', () => { swipeFrom = null; }, { passive: true });

  // Mouse and pen: same gesture with pointer events.
  lightbox?.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || event.target.closest('button')) return;
    swipeFrom = { x: event.clientX, y: event.clientY };
  });
  lightbox?.addEventListener('pointerup', (event) => {
    if (event.pointerType === 'touch' || !swipeFrom) return;
    const dx = event.clientX - swipeFrom.x;
    const dy = event.clientY - swipeFrom.y;
    swipeFrom = null;
    if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy)) return;
    stepLightbox(dx < 0 ? 1 : -1);
  });
  lightbox?.addEventListener('pointercancel', () => { swipeFrom = null; });

  document.addEventListener('keydown', (event) => {
    const box = $('#lightbox');
    if (box && !box.hidden) {
      if (event.key === 'ArrowRight') { event.preventDefault(); stepLightbox(1); return; }
      if (event.key === 'ArrowLeft') { event.preventDefault(); stepLightbox(-1); return; }
    }
    if (event.key !== 'Escape') return;
    for (const sheet of $$('.sheet-backdrop')) if (!sheet.hidden) closeSheet(sheet);
    if (box && !box.hidden) {
      box.hidden = true;
      document.body.style.overflow = '';
    }
  });

  // Mobile dock: shows once the store card has scrolled above the screen and
  // hides again at the footer, so the page never stacks two install buttons.
  const dock = $('#install-dock');
  const card = $('#store-card');

  const top = $('#site-top');
  const onScroll = () => {
    top?.classList.toggle('scrolled', window.scrollY > 8);
    scrollDepth = Math.min(1, window.scrollY / 900);
    if (dock && card) {
      // The bar follows the reader on every size once the store card is gone.
      dock.hidden = !(card.getBoundingClientRect().bottom < 40);
    }
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    setInstallState('done');
  });

  if ('serviceWorker' in navigator) {
    // The page works offline once the shell cache holds it.
    navigator.serviceWorker.ready.catch(() => {});
  }
}

function orbitLoop(timestamp) {
  if (autoOrbit && !reduced.matches && !dragging) {
    ry = -14 + Math.sin(timestamp / 2600) * 16;
    rx = Math.sin(timestamp / 4200) * 5;
    paintRig();
  }
  if (autoOrbit) requestAnimationFrame(orbitLoop);
}

applyTheme();
applyLanguage();
paintRig();
wire();
setInstallState(isStandalone() ? 'standalone' : 'idle');
startCanvas();
$('#auto-orbit')?.addEventListener('click', () => { if (autoOrbit) requestAnimationFrame(orbitLoop); });

window.addEventListener('resize', () => {
  sizeCanvas();
  if (!reduced.matches) {
    cancelAnimationFrame(rafId);
    rafId = 0;
    startCanvas();
  }
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (!localStorage.getItem('wp_info_theme')) {
    theme = prefersDark.matches ? 'dark' : 'light';
    applyTheme();
  }
});
