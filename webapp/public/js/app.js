/**
 * Boot sequence: seed the mirror, paint the shell, start the router and the
 * background sync loop, and keep the topbar honest about offline state.
 */

import { seedDefaults, getSettings, outboxCount, getMeta, getActiveAccount, getActiveUserId, updateDeviceAccount } from './db-offline.js';
import { startRouter, refresh, navigate, reloadRoute } from './router.js';
import { startSyncLoop, isOnline, syncNow } from './api.js';
import { toast } from './ui.js';
import { applyTheme } from './views/settings.js';
import { openEntrySheet } from './views/entry-sheet.js';
import { openAccountSheet } from './views/auth.js';

async function boot() {
  await seedDefaults();
  applyTheme();
  startRouter();

  const fab = document.getElementById('fab');
  fab?.addEventListener('click', () => openEntrySheet({ type: 'expense' }));

  paintAccount();
  document.getElementById('account-btn')?.addEventListener('click', () => openAccountSheet());

  // The Worker rejected the token: keep local rows, ask for the password.
  window.addEventListener('wp:auth-expired', () => {
    const account = getActiveAccount();
    if (account) updateDeviceAccount(account.id, { token: '' });
    toast('Session expired. Sign in again.', 'error');
    navigate('/auth');
  });
  window.addEventListener('wp:auth-changed', () => reloadRoute());

  const chip = document.getElementById('sync-chip');
  chip?.addEventListener('click', async () => {
    if (!getSettings().api_base) {
      navigate('/settings');
      toast('Add a backup server to sync.');
      return;
    }
    const result = await syncNow();
    if (result.ok) toast('Sync complete.');
    else if (!result.skipped) toast(`Sync failed. ${result.error}`, 'error');
  });

  window.addEventListener('wp:changed', () => refresh());
  window.addEventListener('wp:sync', paintSyncState);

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

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('Service worker registration failed', error);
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
      toast('Use your browser menu to add WalletPlanner to the home screen.');
      return;
    }
    installEvent.prompt();
    const choice = await installEvent.userChoice;
    if (choice.outcome === 'accepted') toast('WalletPlanner installed.');
    installEvent = null;
  });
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
    if (photo) {
      const img = document.createElement('img');
      img.className = 'avatar-photo';
      img.src = photo;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      button.prepend(img);
    }
  }
  if (button) button.setAttribute('aria-label', name ? `Account: ${name}` : 'Your account');
  if (!getActiveUserId()) document.getElementById('account-btn')?.setAttribute('hidden', '');
}

async function paintSyncState() {
  const chip = document.getElementById('sync-chip');
  const label = document.getElementById('sync-label');
  if (!chip || !label) return;
  const settings = getSettings();
  const pending = await outboxCount().catch(() => 0);
  const lastSync = await getMeta('last_sync', 0).catch(() => 0);

  if (!isOnline()) {
    chip.dataset.state = 'offline';
    label.textContent = pending ? `${pending} queued` : 'Offline';
    chip.setAttribute('aria-label', `Offline. ${pending} change${pending === 1 ? '' : 's'} waiting to sync.`);
    return;
  }
  if (!settings.api_base) {
    chip.dataset.state = 'local';
    label.textContent = 'On device';
    chip.setAttribute('aria-label', 'Saved on this device. No backup server configured.');
    return;
  }
  if (pending) {
    chip.dataset.state = 'pending';
    label.textContent = `${pending} to sync`;
    chip.setAttribute('aria-label', `${pending} change${pending === 1 ? '' : 's'} waiting to sync. Tap to sync now.`);
    return;
  }
  chip.dataset.state = 'synced';
  label.textContent = lastSync ? 'Synced' : 'Ready';
  chip.setAttribute('aria-label', lastSync ? 'All changes synced.' : 'Ready to sync.');
}

boot().catch((error) => {
  console.error('WalletPlanner failed to start', error);
  const main = document.getElementById('view');
  if (main) {
    main.innerHTML = `<div class="empty" style="margin-top:12vh">
      <h1>WalletPlanner could not start</h1>
      <p>${String(error.message || error)}</p>
      <button class="btn primary" type="button" onclick="location.reload()">Reload</button>
    </div>`;
  }
});
