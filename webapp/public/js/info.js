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

const money = (minor = 0) => `Tk ${bn(new Intl.NumberFormat('en-US').format(Math.round(minor)))}`;

/** One product screen, drawn with divs and SVG so it stays sharp at any size. */
function screenMarkup(kind) {
  const head = (title, sub) => `
    <div class="m-top">
      <span class="m-hello">${t('Hello', 'হ্যালো')}${sub ? '' : ''}<strong>${title}</strong></span>
      <span class="m-ava" aria-hidden="true">A</span>
    </div>`;

  if (kind === 'home') {
    return `<div class="m-screen">
      ${head('আয়ান')}
      <div class="m-hero">
        <span class="lbl">${t('Total balance', 'মোট ব্যালেন্স')}</span>
        <span class="val">${money(15000)}</span>
        <div class="row"><span>↓ ${t('Income', 'আয়')} ${money(15000)}</span><span>↑ ${t('Expense', 'খরচ')} ${money(0)}</span></div>
      </div>
      <div class="m-card">
        <div class="m-row">
          <span class="m-ico green" aria-hidden="true">◔</span>
          <span class="grow"><span class="t">${t('Monthly budget', 'মাসিক বাজেট')}</span><span class="d">${t('Spent', 'খরচ')} ${money(0)} / ${money(6000)}</span></span>
          <span class="m-amt in">${money(6000)}</span>
        </div>
        <div class="m-bar"><span style="width:14%"></span></div>
      </div>
      <div class="m-card">
        <div class="m-row"><span class="m-ico orange" aria-hidden="true">✳</span>
          <span class="grow"><span class="t">${t('Pocket money', 'পকেট মানি')}</span><span class="d">10 Dec 2026</span></span>
          <span class="m-amt in">+${money(190)}</span></div>
        <div class="m-row" style="margin-top:8px"><span class="m-ico coral" aria-hidden="true">⌂</span>
          <span class="grow"><span class="t">${t('Food & drink', 'খাবার')}</span><span class="d">09 Dec 2026</span></span>
          <span class="m-amt out">−${money(250)}</span></div>
      </div>
    </div>`;
  }

  if (kind === 'budgets') {
    const pct = 25;
    const dash = 2 * Math.PI * 54;
    return `<div class="m-screen">
      ${head(t('December', 'ডিসেম্বর'))}
      <div class="m-card">
        <div class="m-ring-wrap">
          <div class="m-ring">
            <svg viewBox="0 0 132 132" aria-hidden="true">
              <circle class="bg" cx="66" cy="66" r="54" />
              <circle class="fg" cx="66" cy="66" r="54" stroke-dasharray="${dash.toFixed(0)}" stroke-dashoffset="${(dash * (1 - pct / 100)).toFixed(0)}" />
            </svg>
            <span class="mid"><strong>${money(6000)}</strong><span>${t('Left to spend', 'খরচের বাকি')}</span></span>
          </div>
        </div>
        <div class="m-split" style="margin-top:6px">
          <div><span class="d">${t('Spent', 'খরচ')}</span><div class="m-amt out">${money(1500)}</div></div>
          <span class="div"></span>
          <div style="text-align:right"><span class="d">${t('Monthly', 'মাসিক')}</span><div class="m-amt">${money(6000)}</div></div>
        </div>
      </div>
      <div class="m-card">
        <div class="m-row"><span class="m-ico orange" aria-hidden="true">⌂</span>
          <span class="grow"><span class="t">${t('Food & drink', 'খাবার')}</span><span class="d">${t('Spent', 'খরচ')} ${money(600)}</span></span>
          <span class="m-amt">${money(2000)}</span></div>
        <div class="m-bar"><span style="width:30%"></span></div>
      </div>
      <div class="m-card">
        <div class="m-row"><span class="m-ico blue" aria-hidden="true">▤</span>
          <span class="grow"><span class="t">${t('Transport', 'যাতায়াত')}</span><span class="d">${t('Spent', 'খরচ')} ${money(240)}</span></span>
          <span class="m-amt">${money(1200)}</span></div>
        <div class="m-bar"><span style="width:20%"></span></div>
      </div>
    </div>`;
  }

  if (kind === 'insights') {
    return `<div class="m-screen">
      ${head(t('Insights', 'ইনসাইট'), true)}
      <div class="m-card" style="padding:8px 10px">
        <div class="m-tabs" role="tablist"><span class="on">${t('Income', 'আয়')}</span><span>${t('Expense', 'খরচ')}</span></div>
        <div class="m-chart" data-chart>
          <svg viewBox="0 0 200 78" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id="mini-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#00C698" stop-opacity="0.42" />
              <stop offset="100%" stop-color="#00C698" stop-opacity="0" />
            </linearGradient></defs>
            <path d="M0 62 C18 58 26 34 40 34 S62 52 78 44 S104 16 120 22 S150 46 166 30 S188 12 200 18 L200 78 L0 78 Z" fill="url(#mini-fill)" />
            <path d="M0 62 C18 58 26 34 40 34 S62 52 78 44 S104 16 120 22 S150 46 166 30 S188 12 200 18" fill="none" stroke="#078A6E" stroke-width="2" stroke-linecap="round" />
            <circle data-dot cx="120" cy="22" r="3.4" fill="#078A6E" stroke="#fff" stroke-width="1.6" />
          </svg>
          <span class="tip" data-tip style="left:60%;top:22%">${money(1000)}</span>
        </div>
      </div>
      <div class="m-card">
        <div class="m-split">
          <div><span class="d">${t('Total income', 'মোট আয়')}</span><div class="m-amt in">${money(15000)}</div></div>
          <span class="div"></span>
          <div style="text-align:right"><span class="d">${t('Total expense', 'মোট খরচ')}</span><div class="m-amt out">${money(1500)}</div></div>
        </div>
      </div>
      <div class="m-card">
        <div class="m-row"><span class="m-ico amber" aria-hidden="true">◍</span>
          <span class="grow"><span class="t">${t('Category split', 'ক্যাটাগরি')}</span><span class="d">${t('Food 40% · Transport 16%', 'খাবার ৪০% · যাতায়াত ১৬%')}</span></span></div>
        <div class="m-bar"><span style="width:40%"></span></div>
      </div>
    </div>`;
  }

  if (kind === 'entry') {
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
    return `<div class="m-screen">
      <div class="m-top"><span class="m-hello">${t('New expense', 'নতুন খরচ')}<strong>${t('Calculator', 'ক্যালকুলেটর')}</strong></span>
        <span class="m-ava" aria-hidden="true">×</span></div>
      <div class="m-card"><div class="m-amount-big">${bn('60+90+80')}</div>
        <div class="m-row" style="justify-content:flex-end;gap:6px"><span class="d">${t('Total', 'মোট')}</span><span class="m-amt">${money(230)}</span></div></div>
      <div class="m-chips"><span class="m-chip">${t('Food', 'খাবার')}</span><span class="m-chip">${t('Cash', 'ক্যাশ')}</span><span class="m-chip off">${t('Note', 'নোট')}</span><span class="m-chip off">${t('Receipt', 'রসিদ')}</span></div>
      <div class="m-keypad">
        ${keys.map((k) => `<span class="m-key">${bn(k)}</span>`).join('')}
        <span class="m-key op">+</span><span class="m-key">${bn('0')}</span><span class="m-key go">${t('Save', 'সেভ')}</span>
      </div>
    </div>`;
  }

  if (kind === 'goals') {
    return `<div class="m-screen">
      ${head(t('My goals', 'আমার লক্ষ্য'))}
      <div class="m-card m-goal">
        <div class="head"><strong>${t('New phone', 'নতুন ফোন')}</strong><span>${money(18000)} / ${money(30000)}</span></div>
        <div class="m-bar"><span style="width:60%"></span></div>
        <span class="d">${t('Target', 'লক্ষ্য')} · Jun 2027</span>
      </div>
      <div class="m-card m-goal">
        <div class="head"><strong>${t('Trip to Cox', 'কক্সবাজার')}</strong><span>${money(4000)} / ${money(10000)}</span></div>
        <div class="m-bar"><span style="width:40%"></span></div>
        <span class="d">${t('Target', 'লক্ষ্য')} · Mar 2027</span>
      </div>
      <div class="m-card" style="display:grid;place-items:center;padding:14px">
        <span class="m-chip">+ ${t('Add funds', 'টাকা যোগ')}</span>
      </div>
    </div>`;
  }

  return `<div class="m-screen">
    <div class="m-top"><img src="/icons/logo-128.png" width="26" height="26" alt="" style="border-radius:8px" />
      <span class="m-badge">${t('Offline ready', 'অফলাইন রেডি')}</span></div>
    <div class="m-card" style="display:grid;gap:8px">
      <span class="m-google"><span aria-hidden="true">G</span> ${t('Continue with Google', 'গুগল দিয়ে চালিয়ে যান')}</span>
      <span class="d" style="text-align:center">${t('or email + 6-digit code', 'অথবা ইমেইল + ৬ ডিজিট কোড')}</span>
    </div>
    <div class="m-card" style="display:grid;gap:6px">
      <span class="d">${t('We sent a code to you@mail.com', 'আপনার মেইলে কোড পাঠানো হয়েছে')}</span>
      <div class="m-otp">${['4', '9', '2', '7', '1', '6'].map((d) => `<span>${bn(d)}</span>`).join('')}</div>
    </div>
    <div class="m-card m-row"><span class="m-ico slate" aria-hidden="true">⇄</span>
      <span class="grow"><span class="t">${t('Synced to cloud', 'ক্লাউডে সিঙ্ক')}</span><span class="d">${t('English · বাংলা', 'ইংরেজি · বাংলা')}</span></span>
      <span class="m-amt in">✓</span></div>
  </div>`;
}

function paintPhone() {
  const host = $('#phone-screen');
  if (!host) return;
  host.innerHTML = screenMarkup(phoneTab);
  bindChart(host);
}

let phoneTab = 'home';

/* ---------------------------- gallery previews ---------------------------- */

// Real captures from the app. A drop-in at /assets/screenshots/screen-N.png
// wins over the shipped file, so new captures need no code change.
const GALLERY = {
  home: { file: 'home', label: 'Home dashboard' },
  budgets: { file: 'budgets', label: 'Budget planner' },
  insights: { file: 'insights', label: 'Insights' },
  entry: { file: 'entry', label: 'Fast entry' },
  goals: { file: 'goals', label: 'Savings goals' },
  auth: { file: 'settings', label: 'Account and sync' },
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

/* --------------------------- chart scrubbing ----------------------------- */

function bindChart(root) {
  const chart = $('[data-chart]', root);
  if (!chart) return;
  const dot = $('[data-dot]', chart);
  const tip = $('[data-tip]', chart);
  const values = [0, 120, 90, 250, 600, 420, 900, 1000, 640, 320, 780, 1500, 1100];
  const cx = [0, 18, 34, 52, 68, 84, 100, 118, 136, 154, 172, 186, 200];
  const cy = [62, 58, 46, 40, 46, 44, 30, 24, 34, 30, 22, 16, 18];

  const scrub = (event) => {
    const rect = chart.getBoundingClientRect();
    const x = Math.min(Math.max(event.clientX - rect.left, 0), rect.width);
    let best = 0;
    for (let i = 1; i < cx.length; i += 1) {
      if (Math.abs(cx[i] / 200 * rect.width - x) < Math.abs(cx[best] / 200 * rect.width - x)) best = i;
    }
    if (dot) {
      dot.setAttribute('cx', String(cx[best]));
      dot.setAttribute('cy', String(cy[best]));
    }
    if (tip) {
      tip.textContent = money(values[best]);
      tip.style.left = `${(cx[best] / 200) * 100}%`;
      tip.style.top = `${(cy[best] / 78) * 100}%`;
    }
  };
  chart.addEventListener('pointerdown', scrub);
  chart.addEventListener('pointermove', (event) => { if (event.pointerType === 'mouse') scrub(event); });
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

function applyInstallCopy() {
  const labels = $$('[data-install-label]');
  for (const label of labels) {
    label.textContent = installState === 'done' || installState === 'standalone'
      ? t('Open app', 'অ্যাপ খুলুন')
      : installState === 'installing'
        ? t('Installing…', 'ইনস্টল হচ্ছে…')
        : isIOS() && installState === 'idle'
          ? t('Install app', 'ইনস্টল করুন')
          : t('Install app', 'ইনস্টল করুন');
  }
  const help = $('[data-install-help]');
  if (help) help.hidden = !(installState === 'idle' || installState === 'done');
  if (!installNote) return;
  if (installState === 'standalone') {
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
  if (installState === 'installing') return;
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

function openLightbox(figure) {
  const box = $('#lightbox');
  const body = $('#lb-body');
  if (!box || !body) return;
  const shot = $('img[data-slot]', figure);
  const label = $('figcaption strong', figure)?.textContent || '';
  body.innerHTML = shot
    ? `<div class="shot-frame"><img src="${shot.src}" alt="${shot.alt}" /></div>`
    : '<p class="lb-caption">This screen has no capture yet.</p>';
  const caption = $('#lb-caption');
  if (caption) caption.textContent = label;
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
  $('#lightbox')?.addEventListener('click', (event) => {
    if (event.target.id === 'lightbox') {
      event.target.hidden = true;
      document.body.style.overflow = '';
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    for (const sheet of $$('.sheet-backdrop')) if (!sheet.hidden) closeSheet(sheet);
    const box = $('#lightbox');
    if (box && !box.hidden) {
      box.hidden = true;
      document.body.style.overflow = '';
    }
  });

  // Mobile dock: shows once the store card has scrolled above the screen and
  // hides again at the footer, so the page never stacks two install buttons.
  const dock = $('#install-dock');
  const card = $('#store-card');
  const phoneWidth = window.matchMedia('(max-width: 760px)');

  const top = $('#site-top');
  const onScroll = () => {
    top?.classList.toggle('scrolled', window.scrollY > 8);
    scrollDepth = Math.min(1, window.scrollY / 900);
    if (dock && card) {
      const rect = card.getBoundingClientRect();
      const nearFooter = document.body.getBoundingClientRect().bottom - window.innerHeight < 620;
      dock.hidden = !(phoneWidth.matches && rect.bottom < 40 && !nearFooter);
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
