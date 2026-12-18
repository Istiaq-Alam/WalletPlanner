/**
 * Guided onboarding tour.
 *
 * A spotlight overlay walks a new user through the main screens in their
 * selected language. The tooltip is a dialog, the cut-out lets the current
 * target receive real pointer events, and every visible string comes from
 * the `tour` locale namespace so `wp:lang-changed` updates it live.
 */

import { t } from './i18n.js';
import { closeSheet, toast, icon, escapeHtml } from './ui.js';
import { reducedMotion } from './animate.js';
import { getMrtNfcStatus } from './mrt-nfc-bridge.js';
import { getActiveUserId } from './db-offline.js';

const DONE_PREFIX = 'wp_tour_done_';
const TARGET_TIMEOUT_MS = 2500;
const MORPH_MS = 440;
const FLIP_MS = 430;

const TAP_ICON = 'sparkles';

let active = false;
let index = 0;
let token = 0;
let rootEl = null;
let scrimEl = null;
let scrimFillEl = null;
let maskEl = null;
let maskBgEl = null;
let holeRect = null;
let ringEl = null;
let gestureEl = null;
let tipEl = null;
let blockers = [];
let currentTarget = null;
let currentHole = null;
let currentResolved = null;
let holeRaf = 0;
let repositionRaf = 0;
let resizeObserver = null;
let stepAbort = null;
let globalAbort = null;
let preparing = false;

/* ------------------------------ easing / utils ---------------------------- */

function makeBezierEase(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (time) => ((ax * time + bx) * time + cx) * time;
  const sampleY = (time) => ((ay * time + by) * time + cy) * time;
  const sampleDX = (time) => (3 * ax * time + 2 * bx) * time + cx;
  return (x) => {
    let time = x;
    for (let step = 0; step < 6; step += 1) {
      const slope = sampleDX(time);
      if (Math.abs(slope) < 1e-6) break;
      time -= (sampleX(time) - x) / slope;
    }
    return sampleY(Math.max(0, Math.min(1, time)));
  };
}

const morphEase = makeBezierEase(0.22, 1, 0.36, 1);

function normalizePath(pathname) {
  return String(pathname || '/').replace(/\/+$/, '') || '/';
}

function viewportSize() {
  const width = rootEl?.clientWidth || document.documentElement.clientWidth || window.innerWidth;
  const height = rootEl?.clientHeight || window.innerHeight;
  return { width, height };
}

function nextFrames(count = 1) {
  return new Promise((resolve) => {
    let left = Math.max(1, count);
    const tick = () => {
      left -= 1;
      if (left <= 0) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

function storageKey(userId) {
  return `${DONE_PREFIX}${userId || 'local'}`;
}

/* ------------------------------- public API ------------------------------- */

export function hasCompletedTour(userId = getActiveUserId()) {
  try {
    return localStorage.getItem(storageKey(userId)) === '1';
  } catch {
    return false;
  }
}

export function resetTour(userId = getActiveUserId()) {
  try {
    localStorage.removeItem(storageKey(userId));
  } catch { /* storage can be unavailable in private mode */ }
}

function markTourDone(userId = getActiveUserId()) {
  try {
    localStorage.setItem(storageKey(userId), '1');
  } catch { /* storage can be unavailable in private mode */ }
}

export function isTourActive() {
  return active;
}

export function skipTour() {
  if (!active) return;
  stopTour({ markComplete: true });
}

export function stopTour({ markComplete = false } = {}) {
  if (markComplete) markTourDone();
  if (!active && !rootEl) return;
  if (active) {
    const leavingStep = STEPS[index];
    if (leavingStep?.onLeave) {
      try { leavingStep.onLeave(); } catch { /* closing an optional sheet must not stop cleanup */ }
    }
  }
  active = false;
  preparing = false;
  token += 1;
  cancelAnimationFrame(holeRaf);
  holeRaf = 0;
  cancelAnimationFrame(repositionRaf);
  repositionRaf = 0;
  globalAbort?.abort();
  globalAbort = null;
  cleanupStep();
  resizeObserver?.disconnect();
  resizeObserver = null;
  const leaving = rootEl;
  rootEl = null;
  scrimEl = null;
  scrimFillEl = null;
  maskEl = null;
  maskBgEl = null;
  holeRect = null;
  ringEl = null;
  gestureEl = null;
  tipEl = null;
  blockers = [];
  currentTarget = null;
  currentHole = null;
  currentResolved = null;
  if (leaving) {
    leaving.classList.add('is-leaving');
    window.setTimeout(() => leaving.remove(), reducedMotion() ? 0 : 170);
  }
}

export function startTour({ force = false, startIndex = 0 } = {}) {
  if (!force && hasCompletedTour()) return false;
  if (active) stopTour({ markComplete: false });
  if (!document.body) return false;
  const nextIndex = Math.max(0, Math.min(Math.round(Number(startIndex) || 0), STEPS.length - 1));
  active = true;
  index = nextIndex;
  token += 1;
  currentHole = null;
  currentResolved = null;
  currentTarget = null;
  createOverlay();
  attachGlobal();
  goTo(nextIndex, { initial: true });
  return true;
}

/* --------------------------------- steps ---------------------------------- */

function ensureBalanceFront() {
  const deck = document.querySelector('[data-card-deck]');
  if (!deck?.classList.contains('is-flipped')) return;
  const back = deck.querySelector('[data-mrt-flip-back]');
  if (back) back.click();
}

function openNfcSettings() {
  const bridge = window.WalletPlannerNFC;
  if (bridge && typeof bridge.openNfcSettings === 'function') {
    try {
      bridge.openNfcSettings();
    } catch { /* the native shell may be unavailable in a browser */ }
  }
}

function safeNfcStatus() {
  try {
    const status = getMrtNfcStatus();
    return {
      supported: Boolean(status?.supported),
      enabled: Boolean(status?.supported && status.enabled),
      mode: status?.mode || '',
    };
  } catch {
    return { supported: false, enabled: false, mode: '' };
  }
}

function closeTourMetro() {
  if (document.querySelector('.sheet-backdrop')) closeSheet();
  const deck = document.querySelector('[data-card-deck]');
  if (deck?.classList.contains('is-flipped')) {
    deck.querySelector('[data-mrt-flip-back]')?.click();
  }
}

function closeTourEntry() {
  if (document.querySelector('.sheet-backdrop')) closeSheet();
}

const STEPS = [
  {
    id: 'balance',
    route: '/',
    target: '[data-tour="balance-card"]',
    titleKey: 'tour.stepBalanceTitle',
    bodyKey: 'tour.stepBalanceBody',
    ensureFront: true,
  },
  {
    id: 'goals',
    route: '/',
    target: '[data-tour="goals-section"]',
    titleKey: 'tour.stepGoalsTitle',
    bodyKey: 'tour.stepGoalsBody',
  },
  {
    id: 'goalsAuto',
    route: '/',
    target: '[data-tour="goals-section"]',
    titleKey: 'tour.stepGoalsAutoTitle',
    bodyKey: 'tour.stepGoalsAutoBody',
  },
  {
    id: 'settings',
    route: '/',
    target: '[data-tour="settings-btn"]',
    titleKey: 'tour.stepSettingsTitle',
    bodyKey: 'tour.stepSettingsBody',
    hintKey: 'tour.tapHint',
    interactive: true,
    listen: (target, abort) => {
      target.addEventListener('click', () => goTo('income'), { signal: abort.signal, once: true });
    },
  },
  {
    id: 'income',
    route: '/settings',
    target: '[data-tour="setting-income"]',
    titleKey: 'tour.stepIncomeTitle',
    bodyKey: 'tour.stepIncomeBody',
  },
  {
    id: 'wallets',
    route: '/settings',
    target: '[data-tour="setting-wallets"]',
    titleKey: 'tour.stepWalletsTitle',
    bodyKey: 'tour.stepWalletsBody',
  },
  {
    id: 'categories',
    route: '/settings',
    target: '[data-tour="setting-categories"]',
    titleKey: 'tour.stepCategoriesTitle',
    bodyKey: 'tour.stepCategoriesBody',
  },
  {
    id: 'recurring',
    route: '/settings',
    target: '[data-tour="setting-recurring"]',
    titleKey: 'tour.stepRecurringTitle',
    bodyKey: 'tour.stepRecurringBody',
  },
  {
    id: 'notifications',
    route: '/settings',
    target: '[data-tour="setting-notifications"]',
    titleKey: 'tour.stepNotificationsTitle',
    bodyKey: 'tour.stepNotificationsBody',
  },
  {
    id: 'backup',
    route: '/settings',
    target: '[data-tour="setting-backup"]',
    titleKey: 'tour.stepBackupTitle',
    bodyKey: 'tour.stepBackupBody',
  },
  {
    id: 'metro',
    route: '/',
    target: '[data-tour="balance-card"]',
    titleKey: 'tour.stepMetroTitle',
    bodyKey: 'tour.stepMetroBody',
    hintKey: 'tour.doubleTapHint',
    gesture: 'doubleTap',
    interactive: true,
    ensureFront: true,
    onNext: () => {
      window.dispatchEvent(new CustomEvent('wp:tour-mrt-open'));
    },
    listen: (target, abort) => {
      window.addEventListener('wp:mrt-opened', () => {
        if (active) goTo('nfc');
      }, { signal: abort.signal, once: true });
    },
  },
  {
    id: 'nfc',
    route: '/',
    target: '[data-tour="mrt-nfc-action"]',
    dynamic: 'nfc',
    ensureMrt: true,
    titleKey: 'tour.nfcEnabledTitle',
    bodyKey: 'tour.nfcEnabledBody',
    onLeave: () => closeTourMetro(),
  },
  {
    id: 'add',
    route: '/',
    target: '[data-tour="nav-add"]',
    titleKey: 'tour.stepAddTitle',
    bodyKey: 'tour.stepAddBody',
    hintKey: 'tour.tapHint',
    interactive: true,
    listen: (target, abort) => {
      target.addEventListener('click', () => goTo('entry'), { signal: abort.signal, once: true });
    },
  },
  {
    id: 'entry',
    route: '/',
    target: '[data-tour="entry-fields"]',
    titleKey: 'tour.stepEntryTitle',
    bodyKey: 'tour.stepEntryBody',
    onEnter: async () => {
      await nextFrames(1);
      if (!findVisibleTarget('[data-tour="entry-fields"]') && !document.querySelector('.sheet-backdrop')) {
        document.getElementById('fab')?.click();
      }
    },
    onLeave: ({ nextId } = {}) => {
      if (nextId !== 'transfer') closeTourEntry();
    },
  },
  {
    id: 'transfer',
    route: '/',
    target: '[data-tour="entry-transfer"]',
    titleKey: 'tour.stepTransferTitle',
    bodyKey: 'tour.stepTransferBody',
    onEnter: async () => {
      await nextFrames(1);
      if (!findVisibleTarget('[data-tour="entry-transfer"]') && !document.querySelector('.sheet-backdrop')) {
        document.getElementById('fab')?.click();
      }
    },
    onLeave: () => closeTourEntry(),
  },
  {
    id: 'budgetNav',
    route: '/',
    target: '[data-tour="nav-budget"]',
    titleKey: 'tour.stepBudgetNavTitle',
    bodyKey: 'tour.stepBudgetNavBody',
    hintKey: 'tour.tapHint',
    interactive: true,
    listen: (target, abort) => {
      target.addEventListener('click', () => goTo('budget'), { signal: abort.signal, once: true });
    },
  },
  {
    id: 'budget',
    route: '/budgets',
    target: '[data-tour="budget-ring"]',
    titleKey: 'tour.stepBudgetTitle',
    bodyKey: 'tour.stepBudgetBody',
  },
  {
    id: 'insightsNav',
    route: '/budgets',
    target: '[data-tour="nav-insights"]',
    titleKey: 'tour.stepInsightsNavTitle',
    bodyKey: 'tour.stepInsightsNavBody',
    hintKey: 'tour.tapHint',
    interactive: true,
    listen: (target, abort) => {
      target.addEventListener('click', () => goTo('insights'), { signal: abort.signal, once: true });
    },
  },
  {
    id: 'insights',
    route: '/analytics',
    target: '[data-tour="insights-overview"]',
    titleKey: 'tour.stepInsightsTitle',
    bodyKey: 'tour.stepInsightsBody',
  },
  {
    id: 'activityNav',
    route: '/analytics',
    target: '[data-tour="nav-activity"]',
    titleKey: 'tour.stepActivityNavTitle',
    bodyKey: 'tour.stepActivityNavBody',
    hintKey: 'tour.tapHint',
    interactive: true,
    listen: (target, abort) => {
      target.addEventListener('click', () => goTo('activity'), { signal: abort.signal, once: true });
    },
  },
  {
    id: 'activity',
    route: '/transactions',
    target: '[data-tour="activity-ledger"]',
    titleKey: 'tour.stepActivityTitle',
    bodyKey: 'tour.stepActivityBody',
  },
  {
    id: 'sync',
    route: '/',
    target: '[data-tour="sync-btn"]',
    titleKey: 'tour.stepSyncTitle',
    bodyKey: 'tour.stepSyncBody',
  },
  {
    id: 'paidNav',
    route: '/settings',
    target: '[data-tour="settings-paid"]',
    titleKey: 'tour.stepPaidNavTitle',
    bodyKey: 'tour.stepPaidNavBody',
  },
  {
    id: 'premium',
    route: '/settings',
    target: '[data-tour="premium-plan"]',
    titleKey: 'tour.stepPremiumTitle',
    bodyKey: 'tour.stepPremiumBody',
    onEnter: async () => {
      const { openPremiumSheet } = await import('./views/family.js');
      await openPremiumSheet({});
      await nextFrames(1);
    },
    onLeave: () => closeTourEntry(),
  },
];

function findStepIndex(id) {
  return STEPS.findIndex((step) => step.id === id);
}

function resolveStep(step) {
  if (!step) return { titleKey: 'tour.stepBalanceTitle', bodyKey: 'tour.stepBalanceBody' };
  if (step.dynamic !== 'nfc') {
    return { titleKey: step.titleKey, bodyKey: step.bodyKey };
  }
  const status = safeNfcStatus();
  if (!status.supported) {
    return { titleKey: 'tour.nfcUnsupportedTitle', bodyKey: 'tour.nfcUnsupportedBody' };
  }
  if (!status.enabled) {
    const bridge = window.WalletPlannerNFC;
    const canOpen = Boolean(bridge && typeof bridge.openNfcSettings === 'function');
    return {
      titleKey: 'tour.nfcDisabledTitle',
      bodyKey: 'tour.nfcDisabledBody',
      action: canOpen ? { labelKey: 'tour.nfcDisabledAction', run: openNfcSettings } : null,
    };
  }
  return { titleKey: 'tour.nfcEnabledTitle', bodyKey: 'tour.nfcEnabledBody' };
}

/* ------------------------------ target finding ----------------------------- */

function isVisible(el) {
  if (!(el instanceof Element) || !el.isConnected) return false;
  if (el.closest('[inert]')) return false;
  if (el.closest('[hidden], [aria-hidden="true"]')) return false;
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

function findVisibleTarget(selector) {
  if (!selector) return null;
  try {
    const nodes = document.querySelectorAll(selector);
    for (const node of nodes) {
      if (isVisible(node)) return node;
    }
  } catch { /* the selector is static, so this should never happen */ }
  return null;
}

function waitForTarget(selector, timeoutMs, myToken, step = null) {
  return new Promise((resolve) => {
    let settled = false;
    let raf = 0;
    let interval = 0;
    let observer = null;

    const cleanup = () => {
      cancelAnimationFrame(raf);
      clearInterval(interval);
      observer?.disconnect();
      window.removeEventListener('wp:route-rendered', check);
    };

    const finish = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const check = () => {
      if (!active || myToken !== token) {
        finish(null);
        return;
      }
      if (step?.ensureFront) ensureBalanceFront();
      const found = findVisibleTarget(selector);
      if (found) {
        finish(found);
        return;
      }
      if (performance.now() - startedAt > timeoutMs) finish(null);
    };

    const startedAt = performance.now();
    check();
    if (settled) return;
    raf = requestAnimationFrame(check);
    interval = window.setInterval(check, 100);
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(check);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden'],
      });
    }
    window.addEventListener('wp:route-rendered', check);
  });
}

/* --------------------------------- overlay -------------------------------- */

function createOverlay() {
  rootEl = document.createElement('div');
  rootEl.className = 'tour-root';
  rootEl.setAttribute('data-tour-root', '');
  rootEl.innerHTML = `
    <svg class="tour-scrim" aria-hidden="true" focusable="false">
      <defs>
        <mask id="tour-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
          <rect class="tour-mask-bg" x="0" y="0" width="100%" height="100%" fill="#fff"></rect>
          <rect class="tour-hole" x="0" y="0" width="0" height="0" rx="0" ry="0" fill="#000"></rect>
        </mask>
      </defs>
      <rect class="tour-scrim-fill" x="0" y="0" width="100%" height="100%" mask="url(#tour-mask)"></rect>
    </svg>
    <span class="tour-ring is-hidden" aria-hidden="true"></span>
    <div class="tour-gesture" aria-hidden="true" hidden>
      <span class="tour-ripple"></span>
      <span class="tour-ripple tour-ripple-2"></span>
      <svg class="tour-hand" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
        <path d="M12 15V8.5a2 2 0 0 1 4 0V14m0 0V6.5a2 2 0 0 1 4 0V14m0 0V8a2 2 0 0 1 4 0v9.5c0 5-3 8.5-8 8.5h-1.5c-2.8 0-4.8-1.4-6.3-4L5 18.2a1.8 1.8 0 0 1 3-2L10 19V9.5a2 2 0 0 1 4 0V14z"></path>
      </svg>
    </div>
    <div class="tour-blocker" data-tour-blocker="0"></div>
    <div class="tour-blocker" data-tour-blocker="1"></div>
    <div class="tour-blocker" data-tour-blocker="2"></div>
    <div class="tour-blocker" data-tour-blocker="3"></div>
    <div class="tour-tip" role="dialog" aria-modal="true" aria-live="polite" aria-labelledby="tour-title" aria-describedby="tour-body" tabindex="-1"></div>
  `;
  document.body.append(rootEl);
  scrimEl = rootEl.querySelector('.tour-scrim');
  scrimFillEl = rootEl.querySelector('.tour-scrim-fill');
  maskEl = rootEl.querySelector('#tour-mask');
  maskBgEl = rootEl.querySelector('.tour-mask-bg');
  holeRect = rootEl.querySelector('.tour-hole');
  ringEl = rootEl.querySelector('.tour-ring');
  gestureEl = rootEl.querySelector('.tour-gesture');
  blockers = [...rootEl.querySelectorAll('[data-tour-blocker]')];
  tipEl = rootEl.querySelector('.tour-tip');
  tipEl.classList.add('is-initial');
  blockers.forEach((blocker) => {
    blocker.addEventListener('pointerdown', (event) => event.preventDefault());
    blocker.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
  });
  tipEl.addEventListener('click', onTipClick);
  updateMaskViewport();
  updateBlockers({ x: 0, y: 0, w: 0, h: 0 });
}

function updateMaskViewport() {
  const { width, height } = viewportSize();
  for (const node of [scrimEl, scrimFillEl, maskEl, maskBgEl]) {
    if (!node) continue;
    node.setAttribute('x', '0');
    node.setAttribute('y', '0');
    node.setAttribute('width', String(width));
    node.setAttribute('height', String(height));
  }
}

/* ------------------------------ step lifecycle ---------------------------- */

function cleanupStep() {
  stepAbort?.abort();
  stepAbort = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
}

function attachResizeObserver(target) {
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (typeof ResizeObserver === 'undefined' || !target) return;
  resizeObserver = new ResizeObserver(() => scheduleReposition());
  resizeObserver.observe(target);
}

function attachGlobal() {
  globalAbort?.abort();
  globalAbort = new AbortController();
  const { signal } = globalAbort;
  document.addEventListener('keydown', onKeydown, { signal });
  window.addEventListener('resize', scheduleReposition, { signal });
  window.addEventListener('orientationchange', scheduleReposition, { signal });
  window.addEventListener('scroll', scheduleReposition, { signal, capture: true, passive: true });
  window.addEventListener('wp:lang-changed', onLanguageChange, { signal });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', scheduleReposition, { signal });
    window.visualViewport.addEventListener('scroll', scheduleReposition, { signal });
  }
}

async function bringIntoView(el, myToken) {
  el.style.scrollMarginTop = '84px';
  el.style.scrollMarginBottom = '120px';
  const rect = el.getBoundingClientRect();
  const height = window.innerHeight || viewportSize().height;
  const alreadyVisible = rect.top >= 72 && rect.bottom <= height - 88;
  if (alreadyVisible) return;
  el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
  const startedAt = performance.now();
  await new Promise((resolve) => {
    const tick = () => {
      if (!active || myToken !== token || performance.now() - startedAt > FLIP_MS) {
        resolve();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await nextFrames(2);
}

async function goTo(next, { initial = false } = {}) {
  if (!active) return;
  const nextIndex = typeof next === 'string' ? findStepIndex(next) : Number(next);
  if (!Number.isFinite(nextIndex) || nextIndex < 0) return;
  const clamped = Math.max(0, Math.min(Math.round(nextIndex), STEPS.length - 1));
  const myToken = ++token;
  preparing = true;
  cancelAnimationFrame(holeRaf);
  holeRaf = 0;
  const previous = STEPS[index];
  cleanupStep();
  if (!initial && previous?.onLeave) {
    try {
      previous.onLeave({ nextId: STEPS[clamped]?.id });
    } catch { /* closing an optional sheet must not stop the tour */ }
  }
  index = clamped;
  const step = STEPS[index];
  currentResolved = resolveStep(step);

  if (step.route) {
    if (normalizePath(window.location.pathname) !== step.route) {
      const { navigate } = await import('./router.js');
      if (!active || myToken !== token) return;
      // The router may already have handled the click while the module loaded.
      if (normalizePath(window.location.pathname) !== step.route) {
        navigate(step.route);
        await nextFrames(2);
        if (!active || myToken !== token) return;
      }
    }
  }

  if (step.onEnter) {
    try { await step.onEnter(myToken); } catch { /* ignored: target wait handles the rest */ }
    if (!active || myToken !== token) return;
  }

  if (step.ensureFront) {
    ensureBalanceFront();
    await nextFrames(1);
    if (!active || myToken !== token) return;
  }

  if (step.ensureMrt) {
    await nextFrames(2);
    if (!active || myToken !== token) return;
    if (!findVisibleTarget(step.target) && !document.querySelector('.sheet-backdrop')) {
      window.dispatchEvent(new CustomEvent('wp:tour-mrt-open'));
    }
  }

  let target = null;
  if (step.target) {
    target = await waitForTarget(step.target, TARGET_TIMEOUT_MS, myToken, step);
    if (!active || myToken !== token) return;
  }
  if (target) {
    await bringIntoView(target, myToken);
    if (!active || myToken !== token) return;
    target = findVisibleTarget(step.target) || target;
  }
  currentTarget = target || null;
  if (currentTarget) attachResizeObserver(currentTarget);
  preparing = false;

  // The step's own pointer listener only lives while that step is showing.
  stepAbort = new AbortController();
  if (step.listen && currentTarget) {
    try { step.listen(currentTarget, stepAbort); } catch { /* ignored */ }
  }

  renderTooltip({ focus: true });
  measureAndApply({ animate: !initial && Boolean(currentHole) });
  positionTooltip();
  updateGesture();
  if (initial) {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (active && myToken === token && tipEl) tipEl.classList.remove('is-initial');
      });
    });
  }
}

function advance() {
  if (!active) return;
  const step = STEPS[index];
  if (index >= STEPS.length - 1) {
    finishTour({ toastOnComplete: true });
    return;
  }
  if (step?.onNext) {
    try { step.onNext(); } catch { /* ignored */ }
  }
  goTo(index + 1);
}

function finishTour({ toastOnComplete = false } = {}) {
  const wasActive = active;
  stopTour({ markComplete: true });
  if (toastOnComplete && wasActive) toast(t('tour.completedToast'), 'success');
}

/* --------------------------------- tooltip -------------------------------- */

function notificationsAvailable() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

function notificationInlineHtml() {
  if (!notificationsAvailable()) {
    return `<p class="tour-note">${escapeHtml(t('tour.notifyUnsupportedNote'))}</p>`;
  }
  const permission = Notification.permission;
  if (permission === 'granted') {
    return `<div class="tour-badge" role="status">${icon('check', 16)}<span>${escapeHtml(t('tour.notifyEnabledBadge'))}</span></div>`;
  }
  if (permission === 'denied') {
    return `<p class="tour-note">${escapeHtml(t('tour.notifyBlockedNote'))}</p>`;
  }
  return `<button class="tour-inline-btn" type="button" data-tour-action="notify">${icon('bell', 16)}<span>${escapeHtml(t('tour.notifyEnableBtn'))}</span></button>`;
}

function renderTooltip({ focus = true } = {}) {
  if (!tipEl || !active) return;
  const step = STEPS[index];
  const resolved = currentResolved || resolveStep(step);
  const total = STEPS.length;
  const isFirst = index === 0;
  const isLast = index === total - 1;
  const extras = [];
  if (step.id === 'notifications') extras.push(notificationInlineHtml());
  if (resolved.action) {
    extras.push(`<button class="tour-inline-btn" type="button" data-tour-action="nfc">${icon('info', 16)}<span>${escapeHtml(t(resolved.action.labelKey))}</span></button>`);
  }
  const hint = step.hintKey
    ? `<p class="tour-hint">${icon(step.gesture === 'doubleTap' ? 'card' : TAP_ICON, 15)}<span>${escapeHtml(t(step.hintKey))}</span></p>`
    : '';
  const counter = t('tour.stepCounter', { current: index + 1, total });
  tipEl.innerHTML = `
    <div class="tour-tip-inner">
      <div class="tour-top">
        <span class="tour-counter" aria-hidden="true">${escapeHtml(counter)}</span>
        <button class="tour-skip" type="button" data-tour-skip>${escapeHtml(t('tour.skip'))}</button>
      </div>
      <div class="tour-progress" role="progressbar" aria-valuemin="1" aria-valuemax="${total}" aria-valuenow="${index + 1}" aria-label="${escapeHtml(counter)}">
        <span style="transform:scaleX(${((index + 1) / total).toFixed(4)})"></span>
      </div>
      <h2 class="tour-title" id="tour-title">${escapeHtml(t(resolved.titleKey))}</h2>
      <p class="tour-body" id="tour-body">${escapeHtml(t(resolved.bodyKey))}</p>
      ${hint}
      ${extras.filter(Boolean).join('')}
      <div class="tour-controls">
        <button class="tour-btn tour-btn-ghost" type="button" data-tour-back ${isFirst ? 'disabled' : ''}>${icon('arrowLeft', 16)}<span>${escapeHtml(t('tour.back'))}</span></button>
        <button class="tour-btn tour-btn-primary" type="button" data-tour-next>
          <span>${escapeHtml(isLast ? t('tour.startUsing') : t('tour.next'))}</span>${icon(isLast ? 'check' : 'arrowRight', 16)}
        </button>
      </div>
    </div>`;
  if (focus) {
    window.requestAnimationFrame(() => {
      if (!active || !tipEl) return;
      if (!tipEl.contains(document.activeElement)) tipEl.focus({ preventScroll: true });
    });
  }
}

function onTipClick(event) {
  if (!(event.target instanceof Element) || !tipEl) return;
  const button = event.target.closest('button');
  if (!button || !tipEl.contains(button)) return;
  if (button.hasAttribute('data-tour-skip')) {
    skipTour();
    return;
  }
  if (button.hasAttribute('data-tour-back')) {
    if (index > 0) goTo(index - 1);
    return;
  }
  if (button.hasAttribute('data-tour-next')) {
    advance();
    return;
  }
  const action = button.dataset.tourAction;
  if (action === 'notify') {
    requestNotifyPermission(button);
    return;
  }
  if (action === 'nfc') {
    try { currentResolved?.action?.run?.(); } catch { /* ignored */ }
  }
}

async function requestNotifyPermission(button) {
  if (!notificationsAvailable()) {
    renderTooltip({ focus: false });
    positionTooltip();
    return;
  }
  button.disabled = true;
  await new Promise((resolve) => {
    let settled = false;
    let timer = 0;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve();
    };
    timer = window.setTimeout(finish, 2500);
    try {
      const result = Notification.requestPermission(finish);
      if (result && typeof result.then === 'function') result.then(finish, finish);
    } catch {
      finish();
    }
  });
  if (!active) return;
  if (STEPS[index]?.id !== 'notifications') return;
  renderTooltip({ focus: false });
  positionTooltip();
  if (!tipEl?.contains(document.activeElement)) tipEl?.focus({ preventScroll: true });
}

/* ------------------------------ spotlight math ---------------------------- */

function measureHole(el, step) {
  const { width: vw, height: vh } = viewportSize();
  const raw = el.getBoundingClientRect();
  const pad = Number(step?.pad) || 8;
  const left = Math.max(0, Math.min(raw.left - pad, vw));
  const top = Math.max(0, Math.min(raw.top - pad, vh));
  const right = Math.max(0, Math.min(raw.right + pad, vw));
  const bottom = Math.max(0, Math.min(raw.bottom + pad, vh));
  const style = getComputedStyle(el);
  const radiusText = style.borderTopLeftRadius || '16px';
  const radiusBase = radiusText.trim().endsWith('%')
    ? (parseFloat(radiusText) / 100) * Math.min(raw.width, raw.height)
    : parseFloat(radiusText);
  const radius = Math.max(0, Math.min(Number.isFinite(radiusBase) ? radiusBase : 16, Math.min(raw.width, raw.height) / 2));
  return {
    x: left,
    y: top,
    w: Math.max(0, right - left),
    h: Math.max(0, bottom - top),
    r: radius,
  };
}

function applyHole(hole) {
  if (!holeRect) return;
  const round = (value) => (Number.isFinite(value) ? Math.max(0, value) : 0).toFixed(2);
  holeRect.setAttribute('x', round(hole.x));
  holeRect.setAttribute('y', round(hole.y));
  holeRect.setAttribute('width', round(hole.w));
  holeRect.setAttribute('height', round(hole.h));
  holeRect.setAttribute('rx', round(hole.r));
  holeRect.setAttribute('ry', round(hole.r));

  const tiny = hole.w < 2 || hole.h < 2;
  ringEl?.classList.toggle('is-hidden', tiny);
  if (ringEl && !tiny) {
    ringEl.style.width = `${round(hole.w)}px`;
    ringEl.style.height = `${round(hole.h)}px`;
    ringEl.style.borderRadius = `${round(hole.r)}px`;
    ringEl.style.transform = `translate3d(${round(hole.x)}px, ${round(hole.y)}px, 0)`;
  }
  updateBlockers(hole);
}

function setBlocker(blocker, x, y, width, height) {
  if (!blocker) return;
  blocker.style.left = `${Math.round(x)}px`;
  blocker.style.top = `${Math.round(y)}px`;
  blocker.style.width = `${Math.max(0, Math.round(width))}px`;
  blocker.style.height = `${Math.max(0, Math.round(height))}px`;
}

function updateBlockers(hole) {
  if (!blockers.length) return;
  const { width: vw, height: vh } = viewportSize();
  const interactive = Boolean(STEPS[index]?.interactive && hole.w >= 2 && hole.h >= 2);
  if (!interactive) {
    setBlocker(blockers[0], 0, 0, vw, vh);
    setBlocker(blockers[1], 0, 0, 0, 0);
    setBlocker(blockers[2], 0, 0, 0, 0);
    setBlocker(blockers[3], 0, 0, 0, 0);
    return;
  }
  const left = Math.max(0, Math.min(hole.x, vw));
  const top = Math.max(0, Math.min(hole.y, vh));
  const right = Math.max(0, Math.min(hole.x + hole.w, vw));
  const bottom = Math.max(0, Math.min(hole.y + hole.h, vh));
  setBlocker(blockers[0], 0, 0, vw, top);
  setBlocker(blockers[1], 0, top, left, bottom - top);
  setBlocker(blockers[2], right, top, vw - right, bottom - top);
  setBlocker(blockers[3], 0, bottom, vw, vh - bottom);
}

function animateHole(next) {
  cancelAnimationFrame(holeRaf);
  const from = currentHole || next;
  const startedAt = performance.now();
  const tick = (now) => {
    if (!active) return;
    const progress = Math.min(1, (now - startedAt) / MORPH_MS);
    const eased = morphEase(progress);
    const value = {
      x: from.x + (next.x - from.x) * eased,
      y: from.y + (next.y - from.y) * eased,
      w: from.w + (next.w - from.w) * eased,
      h: from.h + (next.h - from.h) * eased,
      r: from.r + (next.r - from.r) * eased,
    };
    currentHole = value;
    applyHole(value);
    if (progress < 1) holeRaf = requestAnimationFrame(tick);
    else holeRaf = 0;
  };
  holeRaf = requestAnimationFrame(tick);
}

function measureAndApply({ animate = false } = {}) {
  if (!active) return;
  updateMaskViewport();
  const step = STEPS[index];
  let next;
  if (currentTarget && isVisible(currentTarget)) {
    next = measureHole(currentTarget, step);
  } else {
    const { width: vw, height: vh } = viewportSize();
    next = { x: vw / 2, y: vh / 2, w: 0, h: 0, r: 0 };
  }
  if (animate && !reducedMotion() && currentHole) {
    animateHole(next);
  } else {
    cancelAnimationFrame(holeRaf);
    holeRaf = 0;
    currentHole = next;
    applyHole(next);
  }
}

/* ---------------------------- tooltip positioning ------------------------- */

function safeInsets() {
  if (!rootEl) return { top: 0, right: 0, bottom: 0, left: 0 };
  const style = getComputedStyle(rootEl);
  const read = (name) => {
    const value = parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : 0;
  };
  return {
    top: read('--tour-safe-top'),
    right: read('--tour-safe-right'),
    bottom: read('--tour-safe-bottom'),
    left: read('--tour-safe-left'),
  };
}

function positionTooltip() {
  if (!tipEl || !active) return;
  const { width: rootW, height: rootH } = viewportSize();
  const vw = Math.max(240, rootW);
  const vh = Math.max(240, rootH);
  const margin = 12;
  const gap = 14;
  const inset = safeInsets();
  const marginLeft = margin + inset.left;
  const marginRight = margin + inset.right;
  const marginTop = margin + inset.top;
  const marginBottom = margin + inset.bottom;

  tipEl.classList.remove('is-docked', 'is-docked-top');
  tipEl.style.width = '';
  tipEl.style.maxHeight = '';

  let rect = null;
  if (currentTarget && isVisible(currentTarget)) {
    rect = currentTarget.getBoundingClientRect();
  } else if (currentHole && currentHole.w > 2 && currentHole.h > 2) {
    rect = { left: currentHole.x, top: currentHole.y, right: currentHole.x + currentHole.w, bottom: currentHole.y + currentHole.h, width: currentHole.w, height: currentHole.h };
  }

  if (!rect) {
    // No target: sit in the safe middle of the screen.
    tipEl.style.maxHeight = `${Math.max(160, Math.floor(vh * 0.5))}px`;
    const tipW = tipEl.offsetWidth;
    const tipH = tipEl.offsetHeight;
    const left = Math.max(marginLeft, Math.min(Math.round((vw - tipW) / 2), vw - marginRight - tipW));
    const top = Math.max(marginTop, Math.round((vh - tipH) / 2));
    tipEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    return;
  }

  const belowSpace = Math.max(0, vh - rect.bottom - gap - marginBottom);
  const aboveSpace = Math.max(0, rect.top - gap - marginTop);
  const tall = rect.height > vh * 0.52;
  const noRoom = Math.max(belowSpace, aboveSpace) < 150;

  if (tall || noRoom) {
    const dockTop = tall ? false : rect.top + rect.height / 2 >= vh / 2;
    tipEl.style.transform = '';
    tipEl.classList.add(dockTop ? 'is-docked-top' : 'is-docked');
    return;
  }

  let tipW = tipEl.offsetWidth;
  let tipH = tipEl.offsetHeight;
  const maxW = Math.max(180, vw - marginLeft - marginRight);
  if (tipW > maxW) {
    tipEl.style.width = `${maxW}px`;
    tipW = tipEl.offsetWidth;
    tipH = tipEl.offsetHeight;
  }

  const placeBelow = belowSpace >= tipH || belowSpace >= aboveSpace;
  const available = placeBelow ? belowSpace : aboveSpace;
  if (tipH > available) {
    tipEl.style.maxHeight = `${Math.max(120, Math.floor(available))}px`;
    tipH = tipEl.offsetHeight;
  }

  if (placeBelow) {
    let top = rect.bottom + gap;
    if (top + tipH > vh - marginBottom) top = vh - marginBottom - tipH;
    top = Math.max(marginTop, top);
    const centered = rect.left + rect.width / 2 - tipW / 2;
    const left = Math.max(marginLeft, Math.min(centered, vw - marginRight - tipW));
    tipEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
    return;
  }

  let top = rect.top - gap - tipH;
  if (top < marginTop) top = marginTop;
  const centered = rect.left + rect.width / 2 - tipW / 2;
  const left = Math.max(marginLeft, Math.min(centered, vw - marginRight - tipW));
  tipEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}

function updateGesture() {
  if (!gestureEl) return;
  const step = STEPS[index];
  const show = Boolean(step?.gesture === 'doubleTap' && currentTarget && isVisible(currentTarget));
  gestureEl.hidden = !show;
  if (!show) {
    gestureEl.style.left = '';
    gestureEl.style.top = '';
    return;
  }
  const rect = currentTarget.getBoundingClientRect();
  const { width: vw, height: vh } = viewportSize();
  const x = Math.max(56, Math.min(rect.left + rect.width / 2, vw - 56));
  const y = Math.max(56, Math.min(rect.top + rect.height / 2, vh - 56));
  gestureEl.style.left = `${Math.round(x)}px`;
  gestureEl.style.top = `${Math.round(y)}px`;
}

/* ------------------------------- live updates ----------------------------- */

function scheduleReposition() {
  if (!active || preparing || repositionRaf) return;
  repositionRaf = requestAnimationFrame(() => {
    repositionRaf = 0;
    if (!active) return;
    const step = STEPS[index];
    if (step?.target) {
      if (currentTarget && isVisible(currentTarget)) {
        measureAndApply({ animate: false });
      } else {
        const next = findVisibleTarget(step.target);
        if (next) {
          currentTarget = next;
          attachResizeObserver(next);
          measureAndApply({ animate: false });
        }
      }
    }
    positionTooltip();
    updateGesture();
  });
}

function onLanguageChange() {
  if (!active) return;
  const myToken = token;
  currentResolved = resolveStep(STEPS[index]);
  renderTooltip({ focus: false });
  positionTooltip();
  updateGesture();
  const step = STEPS[index];
  if (!step?.target) return;
  // The app redraws the current view for the new language; wait for the
  // anchor again so the spotlight and tooltip stay attached to it.
  window.setTimeout(async () => {
    if (!active || myToken !== token) return;
    const target = await waitForTarget(step.target, 2500, myToken, step);
    if (!active || myToken !== token) return;
    currentTarget = target || null;
    if (target) {
      attachResizeObserver(target);
      currentTarget = findVisibleTarget(step.target) || target;
      measureAndApply({ animate: false });
    } else {
      measureAndApply({ animate: false });
    }
    positionTooltip();
    updateGesture();
  }, 80);
}

function onKeydown(event) {
  if (!active) return;
  const key = event.key;
  if (key === 'Escape') {
    event.preventDefault();
    skipTour();
    return;
  }
  if (key === 'ArrowRight') {
    event.preventDefault();
    advance();
    return;
  }
  if (key === 'ArrowLeft') {
    event.preventDefault();
    if (index > 0) goTo(index - 1);
    return;
  }
  if (key === 'Enter') {
    const node = event.target;
    const onControl = node instanceof Element && Boolean(node.closest('button, a, input, select, textarea'));
    if (onControl || event.defaultPrevented) return;
    event.preventDefault();
    advance();
  }
}
