/**
 * Finger gestures that make the web app feel installed:
 * - swipe left or right to move between the four tabs
 * - pull down at the top of a page to sync
 * - press and hold a row for quick actions
 *
 * Every gesture is careful: it needs a clear movement, it ignores sheets,
 * form fields and horizontal scrollers, and it does nothing on a mouse.
 */

import { haptic } from './motion.js';
import { isTourActive } from './tour.js';

const TABS = ['/', '/budgets', '/analytics', '/transactions'];
const SWIPE_MIN = 46;
const SWIPE_MAX_MS = 900;
const LOCK_MIN = 14;
const EDGE = 18;
const PULL_MIN = 72;

function sheetOpen() {
  return Boolean(document.querySelector('.sheet-backdrop'));
}

function blockedTarget(node) {
  return node instanceof Element && Boolean(node.closest(
    'input, textarea, select, [contenteditable="true"], .sheet, .sheet-backdrop, [data-no-swipe], .segmented, .keypad, .trip-chat-screen, .walletner-screen',
  ));
}

/** True when the finger landed on a row that scrolls sideways by itself. */
function sidewaysScroller(node) {
  let el = node instanceof Element ? node : null;
  while (el && el !== document.body) {
    const style = getComputedStyle(el);
    if (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 4) return true;
    el = el.parentElement;
  }
  return false;
}

export function startGestures({ onSync } = {}) {
  swipeTabs();
  pullToSync(onSync);
  longPressRows();
}

/* ---------------------------------------------------------------- swipe --- */

function swipeTabs() {
  let start = null;
  let last = null;
  let locked = false;

  const finish = () => {
    const from = start;
    const to = last;
    const sideways = locked;
    start = null;
    last = null;
    locked = false;
    if (!from || !to || !sideways) return;

    const dx = to.x - from.x;
    const elapsed = Date.now() - from.at;
    if (elapsed > SWIPE_MAX_MS || Math.abs(dx) < SWIPE_MIN) return;
    // A swipe from the very left edge belongs to the browser: it goes back.
    if (from.x < EDGE && dx > 0) return;

    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    const index = TABS.indexOf(path);
    if (index === -1) return;
    const next = TABS[index + (dx < 0 ? 1 : -1)];
    if (!next) return;

    haptic(10);
    import('./router.js').then(({ navigate }) => navigate(next));
  };

  // Touch events keep coming while the page scrolls. Pointer events do not:
  // the browser cancels them as soon as it takes the gesture for a scroll, and
  // that is why a real finger swipe with a little up or down drift did nothing.
  document.addEventListener('touchstart', (event) => {
    start = null;
    last = null;
    locked = false;
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    if (isTourActive() || sheetOpen() || blockedTarget(event.target) || sidewaysScroller(event.target)) return;
    start = { x: touch.clientX, y: touch.clientY, at: Date.now() };
    last = { x: touch.clientX, y: touch.clientY };
  }, { passive: true });

  document.addEventListener('touchmove', (event) => {
    if (!start || event.touches.length !== 1) return;
    const touch = event.touches[0];
    last = { x: touch.clientX, y: touch.clientY };
    const dx = last.x - start.x;
    const dy = last.y - start.y;
    // Decide once: a mostly sideways move is a tab swipe, and drift up or down
    // must not cancel it. A mostly vertical move is a scroll, so let it be.
    if (!locked && Math.abs(dx) > LOCK_MIN && Math.abs(dx) > Math.abs(dy)) locked = true;
  }, { passive: true });

  document.addEventListener('touchend', finish, { passive: true });
  // The system can take the gesture away mid-move. Keep a swipe that already
  // went sideways, because the finger did travel across the screen.
  document.addEventListener('touchcancel', finish, { passive: true });
}

/* ------------------------------------------------------------- pull down --- */

function pullToSync(onSync) {
  const indicator = document.createElement('div');
  indicator.className = 'pull-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  indicator.innerHTML = '<span class="pull-loader"><svg viewBox="0 0 24 24" aria-hidden="true"><circle class="pull-track" cx="12" cy="12" r="9"/><circle class="pull-arc" cx="12" cy="12" r="9"/></svg></span><span class="pull-text">Pull to sync</span>';
  document.body.append(indicator);

  let startY = null;
  let pulled = 0;
  let busy = false;

  const reset = () => {
    pulled = 0;
    indicator.classList.remove('is-visible', 'is-ready');
    indicator.style.transform = '';
    indicator.style.setProperty('--pull-progress', '0');
  };

  document.addEventListener('touchstart', (event) => {
    if (busy || isTourActive() || event.touches.length !== 1 || sheetOpen() || blockedTarget(event.target)
      || document.body.classList.contains('is-chat-open') || window.scrollY > 0) {
      startY = null;
      reset();
      return;
    }
    startY = event.touches[0].clientY;
  }, { passive: true });

  document.addEventListener('touchmove', (event) => {
    if (startY === null) return;
    const dy = event.touches[0].clientY - startY;
    if (dy <= 0) { reset(); return; }
    pulled = Math.min(dy * 0.5, 110);
    if (pulled < 8) { reset(); return; }
    indicator.classList.add('is-visible');
    indicator.classList.toggle('is-ready', pulled >= PULL_MIN);
    indicator.style.setProperty('--pull-progress', String(Math.min(pulled / PULL_MIN, 1)));
    indicator.style.transform = `translate(-50%, ${pulled - 60}px)`;
  }, { passive: true });

  document.addEventListener('touchend', async () => {
    const ready = pulled >= PULL_MIN;
    startY = null;
    if (!ready) { reset(); return; }
    busy = true;
    indicator.classList.add('is-busy');
    indicator.style.setProperty('--pull-progress', '1');
    indicator.style.transform = 'translate(-50%, 0)';
    const text = indicator.querySelector('.pull-text');
    if (text) text.textContent = 'Syncing…';
    haptic(14);
    try {
      await onSync?.();
    } finally {
      busy = false;
      indicator.classList.remove('is-busy', 'is-visible', 'is-ready');
      if (text) text.textContent = 'Pull to sync';
      reset();
    }
  }, { passive: true });
}

/* ------------------------------------------------------------ long press --- */

function longPressRows() {
  let timer = null;
  let origin = null;
  let row = null;

  const cancel = () => {
    window.clearTimeout(timer);
    timer = null;
    origin = null;
    row = null;
  };

  document.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse') return;
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest('[data-tx]');
    if (!target || sheetOpen() || isTourActive()) return;
    row = target;
    origin = { x: event.clientX, y: event.clientY };
    timer = window.setTimeout(() => {
      const el = row;
      cancel();
      if (!el) return;
      haptic(16);
      el.classList.add('is-pressed');
      window.setTimeout(() => el.classList.remove('is-pressed'), 180);
      quickActions(el.dataset.tx);
    }, 480);
  }, { passive: true });

  document.addEventListener('pointermove', (event) => {
    if (!origin) return;
    if (Math.abs(event.clientX - origin.x) > 10 || Math.abs(event.clientY - origin.y) > 10) cancel();
  }, { passive: true });

  document.addEventListener('pointerup', cancel, { passive: true });
  document.addEventListener('pointercancel', cancel, { passive: true });
}

async function quickActions(id) {
  if (!id) return;
  const [{ getRow, getAll, softDeleteRow }, { openSheet, confirmSheet, toast, fmtMoney, fmtDate, escapeHtml, walletCurrency }, api, entry] = await Promise.all([
    import('./db-offline.js'),
    import('./ui.js'),
    import('./api.js'),
    import('./views/entry-sheet.js'),
  ]);
  const tx = await getRow('transactions', id);
  if (!tx || tx.deleted_at) return;
  const txWallet = tx.wallet_id ? (await getAll('wallets')).find((wallet) => wallet.id === tx.wallet_id) : null;
  const txCurrency = txWallet ? walletCurrency(txWallet) : undefined;

  openSheet({
    title: 'Quick actions',
    render: (close) => `
      <div class="sheet-head">
        <div>
          <p class="field-hint">${escapeHtml(fmtDate(tx.transaction_at, 'long'))}</p>
          <h2 class="sheet-title">${fmtMoney(tx.amount_minor, { currency: txCurrency })}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">✕</button>
      </div>
      <div class="sheet-body sheet-body-tight">
        <button class="btn" type="button" data-act="edit">Edit this entry</button>
        <button class="btn danger" type="button" data-act="delete">Delete this entry</button>
        <button class="btn ghost" type="button" data-act="close">Cancel</button>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-act="edit"]').addEventListener('click', () => {
        close();
        entry.openEntrySheet({ transaction: tx });
      });
      sheet.querySelector('[data-act="delete"]').addEventListener('click', async () => {
        close();
        const ok = await confirmSheet({
          title: 'Delete transaction?',
          message: 'It disappears from your totals on every device. This cannot be undone.',
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return;
        await softDeleteRow('transactions', tx.id);
        const { syncMrtCard } = await import('./mrt.js');
        await syncMrtCard(tx, null);
        if (tx.receipt_key) await api.deleteReceipt(tx.receipt_key).catch(() => {});
        toast('Entry deleted.');
        window.dispatchEvent(new Event('wp:changed'));
      });
    },
  });
}
