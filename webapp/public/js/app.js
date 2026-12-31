/**
 * Boot sequence: seed the mirror, paint the shell, start the router and the
 * background sync loop, and keep the topbar honest about offline state.
 */

import { seedDefaults, getSettings, outboxCount, getMeta, setMeta, getTripState, getActiveAccount, getActiveUserId, getDeviceAccounts, updateDeviceAccount, removeDeviceAccount } from './db-offline.js';
import { processAutomations } from './automation.js';
import { startRouter, refresh, navigate, reloadRoute } from './router.js';
import { initGlobalChatHead } from './trip-chat-global.js';
import { startSyncLoop, isOnline, syncNow, refreshProfile, request } from './api.js';
import { toast, isAccountActive, presenceDot, fmtWalletMoney, walletCurrency } from './ui.js';
import { startMotion } from './motion.js';
import { startGestures } from './gestures.js';
import { applyTheme } from './views/settings.js';
import { t, applyTranslations, localizeDigits } from './i18n.js';
import { initPassiveMrtScanListener } from './mrt-nfc-bridge.js';
import { applyMrtScanResult } from './mrt.js';
import { applyPerformanceMode, isLowEnd } from './perf.js';
import { initClipboardTx, runOneTimeClipboardCheck } from './clipboard-tx.js';

/**
 * Make the app feel like an installed mobile app, but keep pinch zoom and
 * browser accessibility working: no long-press menu or drag on links and
 * images. Form fields keep normal selection and menus.
 */
function lockBrowserGestures() {
  const editable = (node) => node instanceof Element && node.closest('input, textarea, select, [contenteditable="true"]');
  document.addEventListener('contextmenu', (event) => {
    if (editable(event.target)) return;
    event.preventDefault();
  });
  document.addEventListener('dragstart', (event) => {
    if (editable(event.target)) return;
    event.preventDefault();
  });
  document.addEventListener('dblclick', (event) => {
    if (editable(event.target)) return;
    event.preventDefault();
  }, { passive: false });
}

/** Keep local data when the phone runs out of space. No prompt, no dialog. */
function requestPersistentStorage() {
  navigator.storage?.persisted?.()
    .then((granted) => (granted ? true : navigator.storage.persist?.()))
    .catch(() => {});
}

let automationBusy = false;
async function runAutomations({ notify = true } = {}) {
  if (!getActiveUserId() || automationBusy) return { postedRecurring: 0, autoSaved: 0 };
  automationBusy = true;
  try {
    const result = await processAutomations();
    if (notify && (result.postedRecurring || result.autoSaved)) {
      window.dispatchEvent(new Event('wp:changed'));
    }
    return result;
  } catch (error) {
    console.warn('Automation failed', error);
    return { postedRecurring: 0, autoSaved: 0 };
  } finally {
    automationBusy = false;
  }
}

let tourMod = null;
let tourLoading = null;
function loadTour() {
  if (!tourLoading) tourLoading = import('./tour.js').then((mod) => { tourMod = mod; return mod; });
  return tourLoading;
}
function tourDone(userId) {
  try { return localStorage.getItem(`wp_tour_done_${userId || 'local'}`) === '1'; } catch { return false; }
}
function stopActiveTour() {
  if (tourMod?.isTourActive()) tourMod.stopTour({ markComplete: false });
}
function openEntryLazy(options) {
  import('./views/entry-sheet.js').then(({ openEntrySheet }) => openEntrySheet(options));
}
function openAccountLazy() {
  import('./views/auth.js').then(({ openAccountSheet }) => openAccountSheet());
}
function initNotificationsLazy() {
  // The mobile app always registers its device for chat notifications.
  // The web app checks the insights switch inside initNotifications().
  import('./notifications.js').then(({ initNotifications }) => initNotifications()).catch(() => {});
}

async function boot() {
  applyPerformanceMode();
  lockBrowserGestures();
  await seedDefaults();
  await runAutomations({ notify: false });
  applyTheme();
  applyTranslations(document);
  startRouter();
  initGlobalChatHead();
  if (!isLowEnd()) import('./updates.js').then(({ initAutoUpdateCheck }) => initAutoUpdateCheck()).catch(() => {});

  // First visit to Home starts the guided tour once per account. The tour
  // also stops cleanly if the session ends or the account changes.
  let tourAutoTimer = 0;
  const cancelAutoTour = () => {
    window.clearTimeout(tourAutoTimer);
    tourAutoTimer = 0;
  };
  const stopTourNow = () => {
    cancelAutoTour();
    stopActiveTour();
  };
  const maybeAutoStartTour = () => {
    cancelAutoTour();
    if (isLowEnd() || tourMod?.isTourActive()) return;
    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    if (path !== '/') return;
    if (document.body.classList.contains('is-onboarding')) return;
    if (document.querySelector('.view-onboarding, .view-auth')) return;
    const userId = getActiveUserId();
    if (!userId || tourDone(userId)) return;
    tourAutoTimer = window.setTimeout(async () => {
      tourAutoTimer = 0;
      if (!getActiveUserId() || tourDone(getActiveUserId()) || isLowEnd()) return;
      if (tourMod?.isTourActive()) return;
      if (document.body.classList.contains('is-onboarding')) return;
      if (document.querySelector('.view-onboarding, .view-auth')) return;
      const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
      if (currentPath !== '/') return;
      const tour = await loadTour();
      if (!getActiveUserId() || tourDone(getActiveUserId()) || isLowEnd()) return;
      tour.startTour();
    }, 800);
  };
  window.addEventListener('wp:route-rendered', maybeAutoStartTour);
  window.addEventListener('wp:ready', maybeAutoStartTour);

  // Notification taps from the Android app ask the router to open a page.
  // An update notification opens the in-app updater instead of a route.
  const openNotificationTarget = (path) => {
    if (typeof path !== 'string' || !path.startsWith('/')) return;
    if (path === '/update' || path.startsWith('/update?') || path.startsWith('/?update')) {
      import('./updates.js')
        .then(({ openUpdateFromNotification }) => openUpdateFromNotification())
        .catch(() => {});
      return;
    }
    navigate(path);
  };
  window.addEventListener('wp:open-route', (event) => {
    openNotificationTarget(event?.detail?.path);
  });
  const pendingOpenPath = window.__wpPendingRoute;
  if (typeof pendingOpenPath === 'string' && pendingOpenPath.startsWith('/')) {
    window.__wpPendingRoute = null;
    openNotificationTarget(pendingOpenPath);
  }
  // Web push notifications open the app at /?update=1.
  if (new URLSearchParams(window.location.search).get('update') === '1') {
    history.replaceState({}, '', '/');
    window.setTimeout(() => {
      import('./updates.js')
        .then(({ openUpdateFromNotification }) => openUpdateFromNotification())
        .catch(() => {});
    }, 600);
  }

  const fab = document.getElementById('fab');
  fab?.addEventListener('click', () => {
    const path = window.location.pathname.replace(/\/+$/, '');
    if (/^\/trip\/[^/]+$/.test(path) && path !== '/trip/join' && window.__wpTripOpenEntry?.()) return;
    openEntryLazy({ type: 'expense' });
  });

  paintAccount();
  // Pick up a new name or Google photo saved on another device.
  refreshProfile().then(() => paintAccount());
  startHeartbeat();
  window.addEventListener('wp:profile-changed', () => paintAccount());
  document.getElementById('account-btn')?.addEventListener('click', () => openAccountLazy());

  // The Worker rejected the token: keep local rows, ask for the password.
  window.addEventListener('wp:auth-expired', () => {
    stopTourNow();
    const account = getActiveAccount();
    if (account) updateDeviceAccount(account.id, { token: '' });
    toast(t('app.sessionExpired'), 'error');
    navigate('/auth');
  });
  // The account was deleted on the server: remove its local copy and saved entry.
  window.addEventListener('wp:account-deleted', async () => {
    stopTourNow();
    const id = getActiveUserId();
    if (id) await removeDeviceAccount(id, { wipe: true });
    toast(t('auth.accountDeleted'), 'error');
    navigate('/auth');
  });
  window.addEventListener('wp:auth-changed', () => {
    stopTourNow();
    reloadRoute();
    runAutomations();
    initNotificationsLazy();
  });

  // Ask the browser to keep this database when the device is low on space.
  requestPersistentStorage();
  startMotion();
  // Swipe between tabs, pull down to sync, hold a row for quick actions.
  startGestures({ onSync: runSync });

  // The topbar sync icon reports the state; tapping it reads the account again.
  document.getElementById('sync-chip')?.addEventListener('click', runSync);

  async function runSync() {
    const { pending, lastSync, online } = await syncFacts();
    if (!online) {
      toast(pending
        ? t(pending === 1 ? 'app.offlinePendingOne' : 'app.offlinePendingMany', { count: pending })
        : t('app.offlineSafe'));
      return;
    }
    if (!getActiveUserId()) {
      toast(t('app.signInToBackup'));
      return;
    }
    toast(pending ? t('app.sendingChanges') : t('app.checkingData'));
    const result = await syncNow({ force: true });
    if (!result || result.skipped || result.ok === false) {
      toast(result?.error || t('app.unreachable'), 'error');
      return;
    }
    if (result.pending) {
      toast(t(result.pending === 1 ? 'app.stillUploadingOne' : 'app.stillUploadingMany', { count: result.pending }));
      return;
    }
    toast(lastSync ? t('app.upToDate') : t('app.syncedBackedUp'));
  }

  window.addEventListener('wp:changed', () => {
    if (!getActiveUserId()) stopTourNow();
    refresh();
  });
  // A card tapped while the app is open (ambient Flutter NFC listener) syncs
  // the Metro Card in place, without opening the scan sheet.
  initPassiveMrtScanListener(async (scan) => {
    const result = await applyMrtScanResult(scan);
    const message = result.balanceKnown === false
      ? t('mrt.scanIdOnly', { imported: localizeDigits(result.imported) })
      : t('mrt.scanSaved', {
          balance: fmtWalletMoney(result.balance, walletCurrency(result.wallet)),
          imported: localizeDigits(result.imported),
        });
    toast(message);
    window.dispatchEvent(new Event('wp:changed'));
  });
  // A finished pull means other devices wrote rows: run due automations and
  // redraw what is on screen.
  window.addEventListener('wp:synced', async () => {
    await runAutomations();
    try {
      const tripState = await getTripState();
      const unreadChat = (tripState.notifications || [])
        .filter((row) => (row.kind === 'chat_message' || row.kind === 'chat_reaction') && !row.read_at)
        .sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0));
      const lastSeen = Number(await getMeta('trip_notif_seen_at', 0)) || 0;
      if (!lastSeen) {
        await setMeta('trip_notif_seen_at', Number(unreadChat[0]?.created_at || 0));
      } else if (unreadChat.length && Number(unreadChat[0].created_at || 0) > lastSeen) {
        const latest = unreadChat[0];
        const actor = String(latest.body || '').split(':')[0].trim() || t('trip.title');
        toast(t(latest.kind === 'chat_reaction' ? 'trip.newReactionToast' : 'trip.newChatToast', { name: actor }));
        await setMeta('trip_notif_seen_at', Number(latest.created_at || 0));
      }
    } catch (error) {
      console.warn('Trip notification check failed:', error.message);
    }
    // Keep the open group chat stable while the user reads older messages.
    if (document.body.classList.contains('is-chat-open')) return;
    refresh();
  });
  window.addEventListener('wp:sync', paintSyncState);
  window.addEventListener('wp:lang-changed', () => {
    applyTranslations(document);
    paintAccount();
    paintSyncState();
    refresh();
    initNotificationsLazy();
  });

  window.addEventListener('online', () => {
    paintSyncState();
    syncNow();
  });
  window.addEventListener('offline', paintSyncState);

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (getSettings().theme === 'auto') applyTheme();
  });

  startSyncLoop();
  paintSyncState();
  window.addEventListener('load', paintSyncState);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') runAutomations();
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') runAutomations();
  }, 5 * 60_000);

  initNotificationsLazy();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('Service worker registration failed', error);
    });
    // A new build took over from an older worker: load the fresh files once.
    // Without this, an installed app keeps running the first version it got,
    // because a phone rarely closes a home screen app completely.
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });
  }

  let installEvent = null;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installEvent = event;
    document.dispatchEvent(new CustomEvent('wp:installable', { detail: event }));
  });
  document.addEventListener('wp:install-request', async () => {
    if (!installEvent) {
      toast(t('app.installMenu'));
      return;
    }
    installEvent.prompt();
    const choice = await installEvent.userChoice;
    if (choice.outcome === 'accepted') toast(t('app.installed'));
    installEvent = null;
  });

  // One-time clipboard check per app open. It never runs in a timer loop.
  initClipboardTx();
  window.setTimeout(() => {
    runOneTimeClipboardCheck('launch').catch(() => {});
  }, 1200);
}

// Tell the server this user is active. Runs now and then about once a minute
// while the tab is visible, so the admin console can show the green dot.
let heartbeatTimer = null;
async function sendHeartbeat() {
  if (!getActiveUserId() || document.visibilityState === 'hidden' || !navigator.onLine) {
    paintPresenceDots();
    return;
  }
  try {
    await request('/api/auth/heartbeat', { method: 'POST', body: {} });
    const id = getActiveUserId();
    if (id) updateDeviceAccount(id, { last_active_at: Date.now() });
  } catch { /* offline or signed out: try again next time */ }
  paintAccount();
  paintPresenceDots();
}
function startHeartbeat() {
  if (heartbeatTimer) return;
  sendHeartbeat();
  heartbeatTimer = setInterval(sendHeartbeat, 60_000);
  setInterval(paintPresenceDots, 30_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sendHeartbeat();
    else paintPresenceDots();
  });
  window.addEventListener('online', paintPresenceDots);
  window.addEventListener('offline', paintPresenceDots);
}

function paintAccount() {
  const initial = document.getElementById('account-initial');
  const button = document.getElementById('account-btn');
  const account = getActiveAccount();
  const name = (account?.name || account?.email || '').trim();
  const photo = /^https:\/\//.test(account?.avatar || '') ? account.avatar : '';
  if (initial) {
    initial.textContent = name ? name.charAt(0).toUpperCase() : 'W';
    initial.hidden = Boolean(photo);
  }
  if (button) {
    button.querySelector('img.avatar-photo')?.remove();
    button.querySelector('.active-dot')?.remove();
    if (photo) {
      const img = document.createElement('img');
      img.className = 'avatar-photo';
      img.src = photo;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      button.prepend(img);
    }
    if (account && getActiveUserId()) {
      button.insertAdjacentHTML('beforeend', presenceDot(isAccountActive(account), t('common.activeNow'), t('common.offline'), account.id));
    }
  }
  if (button) button.setAttribute('aria-label', name ? t('app.accountAria').replace('{name}', name) : t('nav.account'));
  if (!getActiveUserId()) document.getElementById('account-btn')?.setAttribute('hidden', '');
}

/** Keep every profile-photo dot in step with the saved account and network state. */
function paintPresenceDots() {
  const accounts = getDeviceAccounts();
  document.querySelectorAll('.active-dot[data-presence-user]').forEach((dot) => {
    const id = dot.dataset.presenceUser;
    const account = accounts.find((entry) => entry.id === id);
    const active = Boolean(id) && isAccountActive(account);
    dot.classList.toggle('is-online', active);
    dot.classList.toggle('is-offline', !active);
    const label = active ? t('common.activeNow') : t('common.offline');
    dot.title = label;
    dot.setAttribute('aria-label', label);
  });
}

/** Short relative time, e.g. "4 min ago". */
function ago(ms) {
  const diff = Date.now() - Number(ms || 0);
  if (!Number.isFinite(diff) || diff < 0) return 'just now';
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`;
  return `${Math.round(diff / 86_400_000)} d ago`;
}

/** What the sync icon needs: online or not, what is queued, last backup. */
async function syncFacts() {
  return {
    online: isOnline(),
    pending: await outboxCount().catch(() => 0),
    lastSync: await getMeta('last_sync', 0).catch(() => 0),
  };
}

/**
 * Green while the app can reach the server, dim while offline. The button is a
 * status light only; entries save in the browser and upload in the background.
 */
async function paintSyncState() {
  const chip = document.getElementById('sync-chip');
  const label = document.getElementById('sync-label');
  if (!chip) return;
  const { pending, lastSync, online } = await syncFacts();

  if (!online) {
    chip.dataset.state = 'offline';
    if (label) label.textContent = pending ? t('app.queued', { count: pending }) : t('sync.offline');
    chip.setAttribute('aria-label', pending
      ? t(pending === 1 ? 'app.offlineWaitingOne' : 'app.offlineWaitingMany', { count: pending })
      : t('app.offlineAllSaved'));
    chip.title = t('app.syncStatusOffline');
    return;
  }

  chip.dataset.state = pending ? 'pending' : 'synced';
  const text = pending ? t('app.toSync', { count: pending }) : lastSync ? t('sync.synced') : t('app.online');
  if (label) label.textContent = text;
  chip.setAttribute('aria-label', t('app.syncStatus').replace('{text}', text));
  chip.title = t('app.syncStatusTitle').replace('{text}', text);
}

boot().catch((error) => {
  console.error('WalletPlanner failed to start', error);
  const main = document.getElementById('view');
  if (main) {
    main.innerHTML = `<div class="empty" style="margin-top:12vh">
      <h1>${t('app.startFailed')}</h1>
      <p></p>
      <button class="btn primary" type="button" data-reload>${t('common.retry')}</button>
    </div>`;
    // Text only: an error message must never become markup.
    main.querySelector('p').textContent = String(error.message || error);
    main.querySelector('[data-reload]')?.addEventListener('click', () => location.reload());
  }
});
