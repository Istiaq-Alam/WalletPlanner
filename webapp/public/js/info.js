/**
 * /info — landing and install page.
 *
 * Vanilla ES module, no build step and no framework. Three parts:
 *   1. the 3D stage (Three.js phone, scroll-driven screen swipe, drag orbit,
 *      CSS fallback rig when WebGL is unavailable)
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
    // Use the shipped file first so normal loads never hit a 404. A drop-in
    // capture at /assets/screenshots/screen-N.png still works as a fallback.
    const sources = [`/screenshots/${entry.file}.png`, `/assets/screenshots/screen-${number}.png`];

    body.innerHTML = '';
    const img = document.createElement('img');
    img.alt = `${entry.label} in WalletPlanner`;
    // Load eagerly: lazy images inside a sideways rail can stay unloaded.
    img.loading = 'eager';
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

// Five real app screens, linked to the page scroll: as the page scrolls the
// phone turns and the next screen swipes up. Three.js and the WebGL renderer
// are loaded on demand, so the rest of the page still works if 3D cannot start.
const SCREEN_KEYS = ['home', 'metro', 'budgets', 'insights', 'goals'];
const stage = $('#stage');
const heroScroll = $('#hero-scroll');
const stageCenter = $('#stage-center');
const stageCanvas = $('#stage-canvas');
const fallbackRig = $('#stage-rig');

let activeScreen = 'home';
let autoOrbit = false;
let stage3d = null;
let fallbackControls = false;
let fallbackOrbitRaf = 0;
let fbRy = -14;
let fbRx = 0;
let fbDrag = null;

const clampValue = (value, min, max) => Math.max(min, Math.min(max, value));

function absTop(el) {
  let y = 0;
  let node = el;
  while (node) {
    y += node.offsetTop || 0;
    node = node.offsetParent;
  }
  return y;
}

let fbRange = null;

function measureFallbackRange() {
  if (!heroScroll || !stage) return { start: 0, end: 1 };
  const stickyTop = parseFloat(getComputedStyle(stage).top) || 0;
  // Read the un-stuck layout top: offsetTop of a stuck element follows the scroll.
  const prevStyle = stage.getAttribute('style') || '';
  stage.style.position = 'static';
  stage.style.top = 'auto';
  const start = absTop(stage) - stickyTop;
  if (prevStyle) stage.setAttribute('style', prevStyle);
  else stage.removeAttribute('style');
  const end = absTop(heroScroll) + heroScroll.offsetHeight - stickyTop - stage.offsetHeight;
  fbRange = { start, end: Math.max(start + 1, end) };
  return fbRange;
}

function fallbackScrollRange() {
  return fbRange || measureFallbackRange();
}

function setPressedTab(key) {
  if (activeScreen === key) return;
  activeScreen = key;
  phoneTab = key;
  for (const tab of $$('[data-phone-tab]')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.phoneTab === key));
  }
  if (stage) stage.dataset.screen = key;
  if (!stage3d) paintPhone();
}

function paintFallbackRig() {
  if (!fallbackRig) return;
  const ry = clampValue(fbRy, -34, 34);
  const rx = clampValue(fbRx, -18, 18);
  fallbackRig.style.setProperty('--ry', `${ry.toFixed(2)}deg`);
  fallbackRig.style.setProperty('--rx', `${rx.toFixed(2)}deg`);
  for (const card of $$('.float-card')) {
    card.style.transform = `translate3d(${(ry * 0.14).toFixed(1)}px, ${(-rx * 0.16).toFixed(1)}px, 0)`;
  }
}

function fallbackOrbitLoop(now) {
  if (!autoOrbit || reduced.matches || stage3d) return;
  fbRy = -14 + Math.sin(now / 2600) * 16;
  fbRx = Math.sin(now / 4200) * 5;
  paintFallbackRig();
  fallbackOrbitRaf = requestAnimationFrame(fallbackOrbitLoop);
}

function resetView() {
  autoOrbit = false;
  $('#auto-orbit')?.setAttribute('aria-pressed', 'false');
  if (stage3d) stage3d.resetOrbit();
  fbRy = -14;
  fbRx = 0;
  paintFallbackRig();
}

function goToScreen(key) {
  if (!SCREEN_KEYS.includes(key)) return;
  const index = SCREEN_KEYS.indexOf(key);
  const range = stage3d
    ? { start: stage3d.scrollStart, end: stage3d.scrollEnd }
    : fallbackScrollRange();
  const top = range.start + (index / (SCREEN_KEYS.length - 1)) * (range.end - range.start);
  if (stage3d) stage3d.setTarget(index);
  else setPressedTab(key);
  window.scrollTo({
    top: Math.max(0, Math.round(top)),
    behavior: reduced.matches ? 'auto' : 'smooth',
  });
}

// Keep the fallback CSS rig usable when WebGL or the Three.js module fails.
function enableFallbackStage(reason) {
  if (stage3d) return;
  console.warn('2D fallback stage:', reason);
  stage?.classList.add('no-webgl');
  if (fallbackRig) fallbackRig.hidden = false;
  paintPhone();
  paintFallbackRig();
  if (fallbackControls || !stage) return;
  fallbackControls = true;
  const syncFromScroll = () => {
    const { start, end } = measureFallbackRange();
    const frac = clampValue((window.scrollY - start) / (end - start), 0, 1);
    setPressedTab(SCREEN_KEYS[Math.round(frac * (SCREEN_KEYS.length - 1))]);
    paintFallbackRig();
  };
  window.addEventListener('scroll', () => {
    const { start, end } = fallbackScrollRange();
    const frac = clampValue((window.scrollY - start) / (end - start), 0, 1);
    setPressedTab(SCREEN_KEYS[Math.round(frac * (SCREEN_KEYS.length - 1))]);
    paintFallbackRig();
  }, { passive: true });
  window.addEventListener('resize', syncFromScroll);
  syncFromScroll();
  stage.addEventListener('pointerdown', (event) => {
    if (reduced.matches) return;
    if (event.target.closest('button, a, .float-card, .phone-tabs')) return;
    fbDrag = { x: event.clientX, y: event.clientY };
  });
  stage.addEventListener('pointermove', (event) => {
    if (reduced.matches) return;
    if (fbDrag) {
      fbRy += (event.clientX - fbDrag.x) * 0.4;
      fbRx -= (event.clientY - fbDrag.y) * 0.3;
      fbDrag.x = event.clientX;
      fbDrag.y = event.clientY;
    } else if (event.pointerType !== 'touch') {
      const rect = stage.getBoundingClientRect();
      const dx = (event.clientX - rect.left) / rect.width - 0.5;
      const dy = (event.clientY - rect.top) / rect.height - 0.5;
      fbRy = -14 + dx * 30;
      fbRx = -dy * 18;
    }
    paintFallbackRig();
  });
  const endDrag = () => { fbDrag = null; };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('pointerleave', endDrag);
}

function syncStageTheme() {
  fbRange = null;
  if (stage3d) stage3d.applyTheme();
  paintFallbackRig();
}

function roundedShape(THREE, width, height, radius) {
  const shape = new THREE.Shape();
  const x = -width / 2;
  const y = -height / 2;
  const r = radius;
  shape.moveTo(x + r, y);
  shape.lineTo(x + width - r, y);
  shape.quadraticCurveTo(x + width, y, x + width, y + r);
  shape.lineTo(x + width, y + height - r);
  shape.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  shape.lineTo(x + r, y + height);
  shape.quadraticCurveTo(x, y + height, x, y + height - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  return shape;
}

async function initStage3d() {
  if (!stage || !stageCanvas || !stageCenter) {
    enableFallbackStage('stage markup missing');
    return;
  }
  let THREE;
  try {
    THREE = await import('/vendor/three.module.js');
  } catch (error) {
    enableFallbackStage(error);
    return;
  }
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas: stageCanvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
  } catch (error) {
    enableFallbackStage(error);
    return;
  }

  const SHOT_W = 780;
  const SHOT_H = 1688;
  const PHONE_W = 2.52;
  const PHONE_H = 5.24;
  const LAST_INDEX = SCREEN_KEYS.length - 1;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = reduced.matches;

  const readColors = () => {
    const styles = getComputedStyle(document.documentElement);
    return {
      accent: styles.getPropertyValue('--accent-bright').trim() || '#00C698',
      accentPrimary: styles.getPropertyValue('--accent-primary').trim() || '#078A6E',
      dark: document.documentElement.dataset.theme === 'dark',
    };
  };
  const colors = readColors();

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 80);
  camera.position.set(0, 0, 13);
  const root = new THREE.Group();
  scene.add(root);

  // Lights: soft studio key, mint rim and a low emerald glow.
  scene.add(new THREE.AmbientLight(0xffffff, 1.15));
  const keyLight = new THREE.DirectionalLight(0xffffff, 3.2);
  keyLight.position.set(3.4, 5.4, 7.5);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.radius = 6;
  keyLight.shadow.camera.left = -8;
  keyLight.shadow.camera.right = 8;
  keyLight.shadow.camera.top = 8;
  keyLight.shadow.camera.bottom = -8;
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 32;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0xbff5e8, 1.6);
  rimLight.position.set(-5, 2.5, 3);
  scene.add(rimLight);
  const accentLight = new THREE.PointLight(colors.accent, 12, 18, 2);
  accentLight.position.set(-3.4, -1.6, 3.2);
  scene.add(accentLight);

  // Phone materials.
  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: colors.dark ? '#22322c' : '#1c2a25',
    metalness: 0.55,
    roughness: 0.3,
    clearcoat: 0.6,
    clearcoatRoughness: 0.3,
  });
  const buttonMat = new THREE.MeshStandardMaterial({
    color: '#3a4b44', metalness: 0.7, roughness: 0.28,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: '#070c0a', metalness: 0.3, roughness: 0.14,
  });

  // Screen texture on a 2D canvas so two captures can slide during a swipe.
  const texCanvas = document.createElement('canvas');
  texCanvas.width = SHOT_W;
  texCanvas.height = SHOT_H;
  const texCtx = texCanvas.getContext('2d');
  const screenTexture = new THREE.CanvasTexture(texCanvas);
  screenTexture.colorSpace = THREE.SRGBColorSpace;
  screenTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();

  const phone = new THREE.Group();
  root.add(phone);

  const bodyGeo = new THREE.ExtrudeGeometry(roundedShape(THREE, PHONE_W, PHONE_H, 0.46), {
    depth: 0.24,
    bevelEnabled: true,
    bevelThickness: 0.06,
    bevelSize: 0.06,
    bevelSegments: 4,
    curveSegments: 20,
  });
  bodyGeo.center();
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true;
  phone.add(bodyMesh);

  const glassMesh = new THREE.Mesh(
    new THREE.ShapeGeometry(roundedShape(THREE, 2.4, 5.08, 0.39), 20),
    glassMat,
  );
  glassMesh.position.z = 0.186;
  phone.add(glassMesh);

  const screenMat = new THREE.MeshBasicMaterial({
    map: screenTexture,
    transparent: true,
    toneMapped: false,
  });
  const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.28, 4.94), screenMat);
  screenMesh.position.z = 0.192;
  phone.add(screenMesh);

  // Side buttons give the frame a real edge when it turns.
  const edgeX = PHONE_W / 2 + 0.06;
  const power = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.62, 0.15), buttonMat);
  power.position.set(edgeX, 0.45, 0);
  phone.add(power);
  const volume = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.46, 0.15), buttonMat);
  volume.position.set(-edgeX, 0.56, 0);
  phone.add(volume);
  const volume2 = volume.clone();
  volume2.position.y = -0.02;
  phone.add(volume2);

  // Soft contact shadow under the phone.
  const floorMat = new THREE.ShadowMaterial({ opacity: colors.dark ? 0.36 : 0.16 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -3.32, -0.4);
  floor.receiveShadow = true;
  root.add(floor);

  // Orbit rings, depth particles and two floating coins behind the phone.
  const decor = new THREE.Group();
  root.add(decor);
  const ringMat = new THREE.MeshBasicMaterial({
    color: colors.accent, transparent: true, opacity: 0.5, toneMapped: false,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(2.0, 0.028, 20, 160), ringMat);
  ring.position.set(0, 0, -0.9);
  ring.rotation.set(0.3, -0.18, 0.15);
  decor.add(ring);
  const ringMat2 = new THREE.MeshBasicMaterial({
    color: colors.accentPrimary, transparent: true, opacity: 0.22, toneMapped: false,
  });
  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(2.55, 0.014, 12, 160), ringMat2);
  ring2.position.set(0, 0, -1.35);
  ring2.rotation.set(-0.25, 0.22, 0);
  decor.add(ring2);

  const dotPositions = new Float32Array(70 * 3);
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 70; i += 1) {
    dotPositions[i * 3] = (rand() - 0.5) * 7.2;
    dotPositions[i * 3 + 1] = (rand() - 0.5) * 6.4;
    dotPositions[i * 3 + 2] = -2.5 + rand() * 1.9;
  }
  const dotGeo = new THREE.BufferGeometry();
  dotGeo.setAttribute('position', new THREE.BufferAttribute(dotPositions, 3));
  const dotMat = new THREE.PointsMaterial({
    color: colors.accent, size: 0.05, transparent: true, opacity: 0.6,
    depthWrite: false, toneMapped: false,
  });
  const dots = new THREE.Points(dotGeo, dotMat);
  decor.add(dots);

  const coinMat = new THREE.MeshStandardMaterial({
    color: colors.accent, metalness: 0.65, roughness: 0.25,
    emissive: colors.accentPrimary, emissiveIntensity: 0.3,
  });
  const goldMat = new THREE.MeshStandardMaterial({
    color: '#f2b84b', metalness: 0.7, roughness: 0.3,
    emissive: '#6b4200', emissiveIntensity: 0.25,
  });
  const coinGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.04, 36);
  const coinA = new THREE.Mesh(coinGeo, coinMat);
  coinA.rotation.x = Math.PI / 2 - 0.25;
  coinA.position.set(-1.72, 1.25, 0.45);
  coinA.castShadow = true;
  decor.add(coinA);
  const coinB = new THREE.Mesh(coinGeo, goldMat);
  coinB.rotation.x = Math.PI / 2 + 0.2;
  coinB.position.set(1.78, -1.1, 0.32);
  coinB.castShadow = true;
  decor.add(coinB);
  const coinC = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.03, 28), goldMat);
  coinC.rotation.x = Math.PI / 2;
  coinC.position.set(1.55, 1.6, 0.1);
  decor.add(coinC);

  // Screenshot textures and the swipe painter.
  const shots = {};
  let shotsLoaded = 0;
  const shotsReady = Object.keys(PHONE_SHOTS).map((key) => new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      shots[key] = img;
      shotsLoaded += 1;
      lastScreenKey = '';
      resolve();
    };
    img.onerror = () => resolve();
    img.src = PHONE_SHOTS[key];
  }));

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  let lastScreenKey = '';
  let currentProgress = 0;
  let targetProgress = 0;

  function drawShot(img, y) {
    if (img && img.complete && img.naturalWidth) {
      texCtx.drawImage(img, 0, y, SHOT_W, SHOT_H);
    } else {
      texCtx.fillStyle = '#0f1412';
      texCtx.fillRect(0, y, SHOT_W, SHOT_H);
    }
  }

  function paintScreen(progress, force = false) {
    const clamped = clampValue(progress, 0, LAST_INDEX);
    const idx = Math.min(LAST_INDEX - 1, Math.floor(clamped));
    const raw = clamped - idx;
    const frac = raw <= 0 || raw >= 1 ? raw : raw * raw * (3 - 2 * raw);
    const key = `${idx}:${Math.round(frac * 500)}:${shotsLoaded}`;
    if (!force && key === lastScreenKey) return false;
    lastScreenKey = key;

    texCtx.clearRect(0, 0, SHOT_W, SHOT_H);
    texCtx.save();
    roundRectPath(texCtx, 0, 0, SHOT_W, SHOT_H, 92);
    texCtx.clip();
    texCtx.fillStyle = '#0f1412';
    texCtx.fillRect(0, 0, SHOT_W, SHOT_H);
    const cur = shots[SCREEN_KEYS[idx]];
    const next = shots[SCREEN_KEYS[Math.min(LAST_INDEX, idx + 1)]];
    drawShot(cur, -frac * SHOT_H);
    if (frac > 0) drawShot(next, (1 - frac) * SHOT_H);
    texCtx.restore();
    screenTexture.needsUpdate = true;
    return true;
  }

  // Scroll journey range: from when the stage pins to when it releases.
  let scrollStart = 0;
  let scrollEnd = 1;
  function docTop(el) {
    let y = 0;
    let node = el;
    while (node) {
      y += node.offsetTop || 0;
      node = node.offsetParent;
    }
    return y;
  }
  function readProgress() {
    const t = (window.scrollY - scrollStart) / Math.max(1, scrollEnd - scrollStart);
    return clampValue(t, 0, 1) * LAST_INDEX;
  }
  function measureScroll() {
    if (!heroScroll) {
      scrollStart = 0;
      scrollEnd = 1;
      return;
    }
    const stickyTop = parseFloat(getComputedStyle(stage).top) || 0;
    scrollStart = docTop(stage) - stickyTop;
    scrollEnd = docTop(heroScroll) + heroScroll.offsetHeight - stickyTop - stage.offsetHeight;
    if (!Number.isFinite(scrollEnd) || scrollEnd <= scrollStart + 20) {
      scrollEnd = scrollStart + Math.max(240, heroScroll.offsetHeight - stage.offsetHeight);
    }
  }

  // Pointer / drag orbit state.
  let orbitY = 0;
  let orbitX = 0;
  let hoverY = 0;
  let hoverX = 0;
  let dragging = false;
  let dragState = null;
  let inView = true;
  let needsRender = true;
  let lastFrame = performance.now();
  const markDirty = () => { needsRender = true; };

  function resize() {
    const rect = stage.getBoundingClientRect();
    const cRect = stageCenter.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // 6% margin so the rendered phone (which leans toward the camera) never
    // touches the tab bar below its layout box.
    const visibleHeight = PHONE_H * 1.06 * (h / Math.max(1, cRect.height));
    const dist = visibleHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    camera.position.set(0, 0, dist);
    camera.lookAt(0, 0, 0);
    // Line the rendered phone up with the HTML card overlay (.stage-center).
    const deltaPx = (rect.top + rect.height / 2) - (cRect.top + cRect.height / 2);
    root.position.y = (deltaPx / h) * visibleHeight;
    const visibleWidth = visibleHeight * camera.aspect;
    decor.scale.setScalar(clampValue(visibleWidth / 4.8, 0.62, 1));
  }

  function updateFloaters(now, motion) {
    const ry = phone.rotation.y;
    const rx = phone.rotation.x;
    for (const card of $$('.float-card')) {
      const depth = Number(card.dataset.depth || 0);
      const bob = motion ? Math.sin(now / 1700 + depth) * 0.2 : 0;
      const dx = (ry + 0.18) * 80 + bob * 3;
      const dy = rx * -70 + bob * 4;
      card.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
    }
  }

  function applyTheme() {
    const c = readColors();
    ringMat.color.set(c.accent);
    ringMat2.color.set(c.accentPrimary);
    dotMat.color.set(c.accent);
    coinMat.color.set(c.accent);
    coinMat.emissive.set(c.accentPrimary);
    accentLight.color.set(c.accent);
    floorMat.opacity = c.dark ? 0.36 : 0.16;
    bodyMat.color.set(c.dark ? '#22322c' : '#1c2a25');
    markDirty();
  }

  function resetOrbit() {
    orbitY = 0;
    orbitX = 0;
    hoverY = 0;
    hoverX = 0;
    markDirty();
  }

  function tick(now) {
    requestAnimationFrame(tick);
    if (!inView) return;
    if (reduced.matches !== reducedMotion) {
      reducedMotion = reduced.matches;
      markDirty();
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;
    const motion = !reducedMotion;
    const goal = motion ? targetProgress : Math.round(targetProgress);
    if (!motion) {
      currentProgress = goal;
    } else {
      currentProgress += (goal - currentProgress) * (1 - Math.exp(-dt * 12));
      if (Math.abs(goal - currentProgress) < 0.0008) currentProgress = goal;
    }
    const screenChanged = paintScreen(currentProgress);
    const activeIndex = Math.round(clampValue(currentProgress, 0, LAST_INDEX));
    setPressedTab(SCREEN_KEYS[activeIndex]);
    if (!motion && !needsRender && !screenChanged) return;
    needsRender = false;

    const time = now / 1000;
    const baseY = -0.18;
    const scrollTurn = (currentProgress / LAST_INDEX - 0.5) * 0.26;
    const autoY = motion && autoOrbit ? Math.sin(time * 0.55) * 0.42 : 0;
    const targetY = baseY + scrollTurn + orbitY + hoverY + autoY;
    const targetX = orbitX + hoverX + (motion ? Math.sin(time * 0.7) * 0.012 : 0);
    const ease = motion ? 1 - Math.exp(-dt * 8) : 1;
    phone.rotation.y += (targetY - phone.rotation.y) * ease;
    phone.rotation.x += (targetX - phone.rotation.x) * ease;
    phone.position.y = motion ? Math.sin(time * 0.9) * 0.035 : 0;

    if (motion) {
      ring.rotation.z = 0.15 + Math.sin(time * 0.25) * 0.08;
      ring2.rotation.z = -0.1 - time * 0.04;
      dots.rotation.z = Math.sin(time * 0.12) * 0.05;
      coinA.position.y = 1.25 + Math.sin(time * 1.1) * 0.08;
      coinA.rotation.y = time * 0.6;
      coinB.position.y = -1.1 + Math.cos(time * 0.9) * 0.08;
      coinB.rotation.y = -time * 0.5;
      coinC.position.y = 1.6 + Math.sin(time * 0.8 + 1) * 0.06;
    }
    updateFloaters(now, motion);
    renderer.render(scene, camera);
  }

  // Events.
  stage.classList.add('has-3d');
  if (fallbackRig) fallbackRig.hidden = true;
  stage.dataset.screen = SCREEN_KEYS[0];

  const onScroll = () => {
    targetProgress = readProgress();
    markDirty();
  };
  window.addEventListener('scroll', onScroll, { passive: true });

  stage.addEventListener('pointerdown', (event) => {
    if (reduced.matches) return;
    if (event.target.closest('button, a, .float-card')) return;
    dragging = true;
    dragState = { id: event.pointerId, x: event.clientX, y: event.clientY };
    stage.classList.add('dragging');
    try { stage.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  });
  stage.addEventListener('pointermove', (event) => {
    if (reduced.matches) return;
    if (dragging && dragState && event.pointerId === dragState.id) {
      orbitY = clampValue(orbitY + (event.clientX - dragState.x) * 0.006, -0.85, 0.85);
      orbitX = clampValue(orbitX + (event.clientY - dragState.y) * 0.004, -0.4, 0.4);
      dragState.x = event.clientX;
      dragState.y = event.clientY;
    } else if (event.pointerType !== 'touch') {
      const rect = stage.getBoundingClientRect();
      hoverY = ((event.clientX - rect.left) / rect.width - 0.5) * 0.24;
      hoverX = ((event.clientY - rect.top) / rect.height - 0.5) * 0.18;
    }
    markDirty();
  });
  const endDrag = (event) => {
    if (!dragging) return;
    dragging = false;
    dragState = null;
    stage.classList.remove('dragging');
    if (event?.pointerId != null) {
      try { stage.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    }
    markDirty();
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('pointerleave', () => {
    hoverY = 0;
    hoverX = 0;
    if (!reduced.matches) markDirty();
  });

  const observer = new IntersectionObserver((entries) => {
    inView = entries.some((entry) => entry.isIntersecting);
    if (inView) {
      lastFrame = performance.now();
      markDirty();
    }
  }, { rootMargin: '80px' });
  observer.observe(stage);

  const remeasure = () => {
    resize();
    measureScroll();
    targetProgress = readProgress();
    markDirty();
  };
  const resizeObserver = new ResizeObserver(remeasure);
  resizeObserver.observe(stage);
  resizeObserver.observe(stageCenter);
  resizeObserver.observe(heroScroll);
  const copy = $('.hero-copy');
  if (copy) resizeObserver.observe(copy);
  window.addEventListener('resize', remeasure);
  document.fonts?.ready.then(remeasure).catch(() => {});
  reduced.addEventListener?.('change', () => { reducedMotion = reduced.matches; markDirty(); });
  Promise.all(shotsReady).then(() => { lastScreenKey = ''; markDirty(); });

  stage3d = {
    get scrollStart() { return scrollStart; },
    get scrollEnd() { return scrollEnd; },
    setTarget(value) { targetProgress = value; markDirty(); },
    resetOrbit,
    applyTheme,
    measure: remeasure,
    markDirty,
  };

  resize();
  measureScroll();
  targetProgress = readProgress();
  currentProgress = reduced.matches ? Math.round(targetProgress) : targetProgress;
  phone.rotation.y = -0.18;
  paintScreen(currentProgress, true);
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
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
    syncStageTheme();
  });

  $('#lang-toggle')?.addEventListener('click', () => {
    lang = lang === 'bn' ? 'en' : 'bn';
    localStorage.setItem('wp_info_lang', lang);
    applyLanguage();
    syncStageTheme();
    stage3d?.measure?.();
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
    tab.addEventListener('click', () => goToScreen(tab.dataset.phoneTab));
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
    cancelAnimationFrame(fallbackOrbitRaf);
    if (autoOrbit && !stage3d && !reduced.matches) {
      fallbackOrbitRaf = requestAnimationFrame(fallbackOrbitLoop);
    }
  });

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

applyTheme();
applyLanguage();
paintFallbackRig();
wire();
setInstallState(isStandalone() ? 'standalone' : 'idle');
initStage3d().catch((error) => enableFallbackStage(error));

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (!localStorage.getItem('wp_info_theme')) {
    theme = prefersDark.matches ? 'dark' : 'light';
    applyTheme();
    syncStageTheme();
  }
});
