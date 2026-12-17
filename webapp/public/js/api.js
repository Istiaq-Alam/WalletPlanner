/**
 * REST client and offline sync engine.
 *
 * - Every UI write goes to IndexedDB first (see db-offline.js).
 * - syncNow() pushes the outbox to /api/sync, then pulls changes since the
 *   stored server cursor. It runs on start, on reconnect, on tab focus and
 *   every 60 seconds.
 */

import {
  TABLES,
  getOutbox,
  removeOutbox,
  queueDefaultCategoryEdits,
  getMeta,
  setMeta,
  mergeServerRow,
  removeLocalRow,
  getLocalFile,
  deleteLocalFile,
  outboxCount,
  getActiveUserId,
  getActiveAccount,
  updateDeviceAccount,
  allLocalRows,
  settingsRowFromLocal,
  adoptSettingsRow,
  getSettings,
  queueSettings,
} from './db-offline.js';

const TABLE_ORDER = ['categories', 'wallets', 'transactions', 'transfers', 'budgets', 'budget_details', 'goals', 'goal_details', 'recurring_transactions', 'settings'];
const SYNC_INTERVAL_MS = 60_000;

/** Set once this device has offered its local rows to the account. */
const SNAPSHOT_FLAG = 'full_push_v1';
const SNAPSHOT_BATCH = 200;

/** Set once this device has queued its shared settings (income) for the account. */
const SETTINGS_FLAG = 'settings_push_v1';

/** Set once local edits to built-in categories were offered to the account. */
const CATEGORY_OVERRIDE_FLAG = 'category_override_push_v1';

export function isOnline() {
  return navigator.onLine !== false;
}

export function apiBase() {
  return (localStorage.getItem('wp_api_base') || '').replace(/\/+$/, '');
}

export function authToken() {
  const account = getActiveAccount();
  // wp_api_token is the older single-user shared secret; keep it as fallback.
  return (account && account.token) || localStorage.getItem('wp_api_token') || '';
}

export async function request(path, { method = 'GET', body, form, blob, timeout = 15_000 } = {}) {
  const headers = {};
  const token = authToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) {
    payload = form;
  } else if (blob) {
    payload = blob;
    if (blob.type) headers['content-type'] = blob.type;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      method, headers, body: payload, signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code = '';
    try {
      const data = await response.json();
      message = data?.error?.message || message;
      code = data?.error?.code || '';
    } catch { /* not JSON */ }
    if (response.status === 401) {
      // Keep queued offline changes; the UI asks the user to sign in again.
      // A deleted account must leave this device completely, not stay offline.
      const eventName = code === 'account_deleted' ? 'wp:account-deleted' : 'wp:auth-expired';
      window.dispatchEvent(new CustomEvent(eventName, { detail: { message } }));
    }
    const error = new Error(message);
    error.status = response.status;
    error.code = code;
    throw error;
  }
  if (response.status === 204) return null;
  const type = response.headers.get('content-type') || '';
  return type.includes('application/json') ? response.json() : response;
}

function emitSync(detail) {
  window.dispatchEvent(new CustomEvent('wp:sync', { detail }));
}

async function uploadPendingReceipts(changes) {
  for (const change of changes) {
    const data = change.data;
    if (change.table !== 'transactions' || !data || !data.receipt_key) continue;
    if (!data.receipt_key.startsWith('loc_')) continue;
    const local = await getLocalFile(data.receipt_key);
    if (!local) continue;
    const result = await request('/api/files/upload', { blob: local.blob, method: 'POST' });
    const key = result?.data?.key;
    if (key) {
      data.receipt_key = key;
      await deleteLocalFile(local.id);
    }
  }
}

let syncing = null;

export function syncNow({ force = false } = {}) {
  if (syncing) return syncing;
  syncing = (async () => {
    // Snapshot the account: a switch during the network call must not write
    // one user's rows into another user's database.
    const syncUserId = getActiveUserId();
    const stillActive = () => getActiveUserId() === syncUserId;
    if (!syncUserId || !authToken()) {
      return { skipped: true, pending: 0, reason: 'signed-out' };
    }
    try {
      const pending = await outboxCount();
      if (!isOnline()) {
        emitSync({ state: 'offline', pending });
        return { skipped: true, pending };
      }
      emitSync({ state: 'syncing', pending });
      // One-time fix: income saved before settings sync existed stayed in this
      // browser. Queue it once, before the push and the pull, so it reaches the
      // account. A device with no income set does not overwrite the account.
      if (!(await getMeta(SETTINGS_FLAG, false))) {
        if (Number(getSettings().monthly_income_minor) > 0) await queueSettings();
        await setMeta(SETTINGS_FLAG, true);
      }
      // One-time fix: edits to built-in categories that the server rejected
      // before overrides existed are still on this device only. Queue them so
      // the account (and every other device) gets them.
      let rescueCategoryEdit = false;
      if (!(await getMeta(CATEGORY_OVERRIDE_FLAG, false))) {
        await queueDefaultCategoryEdits();
        rescueCategoryEdit = true;
      }
      const outbox = await getOutbox();
      if (outbox.length) {
        const ordered = outbox.slice().sort((a, b) => {
          const ta = TABLE_ORDER.indexOf(a.table);
          const tb = TABLE_ORDER.indexOf(b.table);
          return ta === tb ? a.seq - b.seq : ta - tb;
        });
        try {
          await uploadPendingReceipts(ordered);
        } catch (error) {
          console.warn('Receipt upload failed, will retry later:', error.message);
        }
        const response = await request('/api/sync', {
          method: 'POST',
          body: { changes: ordered.map(({ table, op, data }) => ({ table, op, data })) },
          timeout: 25_000,
        });
        const applied = new Set((response?.data?.applied || []).map((a) => `${a.table}:${a.id}`));
        const rejected = response?.data?.rejected || [];
        const rejectedKeys = new Set(rejected.map((r) => `${r.table}:${r.id}`));
        if (!stillActive()) return { skipped: true, reason: 'account-switched' };
        const seqs = ordered
          .filter((item) => {
            const id = item.data?.id || item.id;
            // Rejected changes are dropped too: the server already said why,
            // and retrying them forever would jam the queue.
            return applied.has(`${item.table}:${id}`) || rejectedKeys.has(`${item.table}:${id}`);
          })
          .map((item) => item.seq);
        await removeOutbox(seqs);
        if (rejected.length) {
          emitSync({ state: 'error', pending: Math.max(ordered.length - seqs.length, 0), message: rejected[0].error });
        }
      }
      if (rescueCategoryEdit) await setMeta(CATEGORY_OVERRIDE_FLAG, true);

      // force=true (the sync button) reads the whole account again, so a
      // stale cursor on this device can never hide a row saved elsewhere.
      // A device that has never offered its rows needs the whole account in
      // memory first, so local-only rows can be told apart from shared ones.
      const offered = Boolean(await getMeta(SNAPSHOT_FLAG, false));
      const cursor = force || !offered ? 0 : ((await getMeta('sync_cursor', 0)) || 0);
      const pull = await request(`/api/sync?since=${encodeURIComponent(cursor)}`, { timeout: 25_000 });
      const payload = pull?.data || {};
      if (!stillActive()) return { skipped: true, reason: 'account-switched' };
      const seen = new Set();
      for (const table of TABLES) {
        const rows = payload[table] || [];
        for (const row of rows) {
          if (!stillActive()) return { skipped: true, reason: 'account-switched' };
          seen.add(`${table}:${row.id}`);
          const merged = await mergeServerRow(table, row);
          // A queued local edit stays the newer copy; the server gets it next push.
          if (merged && table === 'settings') adoptSettingsRow(row);
        }
      }
      for (const item of payload.deleted || []) {
        if (!item || !item.id || !TABLES.includes(item.table)) continue;
        // A row already deleted on the server must not be offered back by the
        // first-sync local snapshot below.
        seen.add(`${item.table}:${item.id}`);
        await removeLocalRow(item.table, item.id);
      }
      if (payload.server_time) await setMeta('sync_cursor', payload.server_time);
      await setMeta('last_sync', Date.now());

      // First sync on this device: hand the account every row it does not have
      // yet, so data saved before sign-in (or restored from a backup) is shared.
      if (!offered) {
        try {
          await pushLocalSnapshot(syncUserId, seen);
        } catch (error) {
          console.warn('Local data hand-over failed, will retry:', error.message);
        }
      }

      const remaining = await outboxCount();
      emitSync({ state: remaining ? 'pending' : 'synced', pending: remaining });
      // Tell the open screen to redraw from the rows just merged.
      if (getActiveUserId() === syncUserId) window.dispatchEvent(new CustomEvent('wp:synced'));
      return { ok: true, pending: remaining, pulled: Object.keys(payload).length, pushed: outbox.length };
    } catch (error) {
      const remaining = await outboxCount();
      emitSync({ state: 'error', pending: remaining, message: error.message });
      return { ok: false, error: error.message, pending: remaining };
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/**
 * Offer this device's local rows to the account once.
 * Rows the account already has (seen in the pull) are left alone, so an old
 * copy on this device can never overwrite a newer edit from another device.
 */
async function pushLocalSnapshot(userId, seen) {
  const snapshot = await allLocalRows();
  if (!snapshot.settings?.length) {
    const row = settingsRowFromLocal(userId);
    if (row) snapshot.settings = [row];
  }
  const changes = [];
  for (const table of TABLES) {
    for (const row of snapshot[table] || []) {
      if (!row || !row.id) continue;
      // Shared read-only defaults are not the property of this account.
      if (table === 'categories' && !row.user_id && Number(row.is_default)) continue;
      if (row.user_id && row.user_id !== userId) continue;
      if (seen.has(`${table}:${row.id}`)) continue;
      changes.push({ table, op: 'upsert', data: { ...row, user_id: userId } });
    }
  }
  for (let index = 0; index < changes.length; index += SNAPSHOT_BATCH) {
    const response = await request('/api/sync', {
      method: 'POST',
      body: { changes: changes.slice(index, index + SNAPSHOT_BATCH) },
      timeout: 30_000,
    });
    const rejected = response?.data?.rejected || [];
    if (rejected.length) console.warn('Rows the server would not take:', rejected.slice(0, 5));
  }
  await setMeta(SNAPSHOT_FLAG, true);
  return changes.length;
}

export async function uploadReceipt(blob) {
  const result = await request('/api/files/upload', { method: 'POST', blob });
  return result?.data?.key || null;
}

export async function deleteReceipt(key) {
  if (!key || key.startsWith('loc_')) return;
  try {
    await request(`/api/files/${key}`, { method: 'DELETE' });
  } catch (error) {
    console.warn('Receipt delete failed:', error.message);
  }
}

export function receiptUrl(key) {
  if (!key) return null;
  if (key.startsWith('loc_')) return null;
  return `${apiBase()}/api/files/${key}`;
}

/**
 * Private receipts need the bearer token, so an <img src> cannot load them.
 * Fetch the blob once and hand back an object URL that the view can show.
 */
const receiptBlobs = new Map();

export async function receiptObjectUrl(key) {
  if (!key || key.startsWith('loc_')) return null;
  if (receiptBlobs.has(key)) return receiptBlobs.get(key);
  const response = await request(`/api/files/${key}`, { timeout: 20_000 });
  if (!response || typeof response.blob !== 'function') return null;
  const url = URL.createObjectURL(await response.blob());
  receiptBlobs.set(key, url);
  return url;
}

let started = false;
let retryTimer = null;

/**
 * Refresh the saved account from the server: name, role and Google photo.
 * A phone that signed in earlier can hold an old avatar URL or none at all,
 * so call this at boot and after a sync.
 */
export async function refreshProfile() {
  if (!getActiveUserId() || !isOnline()) return null;
  try {
    const { data } = await request('/api/auth/me');
    const user = data?.user;
    if (!user?.id) return null;
    const patch = {};
    if (user.name && user.name !== getActiveAccount()?.name) patch.name = user.name;
    if (user.role && user.role !== getActiveAccount()?.role) patch.role = user.role;
    const avatar = /^https:\/\//.test(user.avatar_url || '') ? user.avatar_url : '';
    if (avatar && avatar !== getActiveAccount()?.avatar) patch.avatar = avatar;
    if (Object.keys(patch).length) {
      updateDeviceAccount(user.id, patch);
      window.dispatchEvent(new CustomEvent('wp:profile-changed'));
    }
    return user;
  } catch {
    return null; // offline or an expired token: the saved values stay
  }
}

/** Wait before retrying a queue that is still pending. */
const RETRY_DELAY_MS = 15_000;

export function startSyncLoop() {
  if (started) return;
  started = true;

  const safeSync = () => {
    if (document.visibilityState === 'visible') syncNow();
  };
  window.addEventListener('online', safeSync);
  window.addEventListener('offline', () => emitSync({ state: 'offline', pending: 0 }));
  document.addEventListener('visibilitychange', safeSync);
  window.addEventListener('wp:changed', () => { syncNow(); });
  // Queued changes that could not go up (offline, server down) retry sooner
  // than the regular interval.
  window.addEventListener('wp:sync', (event) => {
    if (!event.detail?.pending || !isOnline()) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(safeSync, RETRY_DELAY_MS);
  });
  setInterval(safeSync, SYNC_INTERVAL_MS);

  // Signed out there is no database to open yet: wait for a sign-in.
  if (!getActiveUserId()) return;
  outboxCount()
    .then((pending) => emitSync({ state: isOnline() ? 'pending' : 'offline', pending }))
    .catch(() => {});
  syncNow();
}
