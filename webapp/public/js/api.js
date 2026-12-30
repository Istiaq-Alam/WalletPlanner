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
  mergeServerRows,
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
  getFamilyQueue,
  removeFamilyQueueItems,
  updateFamilyQueueItem,
  applyFamilySyncBatch,
  applyFamilyMeta,
  pruneFamilyCache,
  getTripTxQueue,
  removeTripTxQueueItems,
  updateTripTxQueueItem,
  getTripChatOutbox,
  removeTripChatOutboxItems,
  updateTripChatOutboxItem,
  applyTripSnapshot,
  purgeTripLocal,
  cacheTripMessage,
  removeTripMessageLocal,
} from './db-offline.js';

import { isLowEnd } from './perf.js';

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
    let details = null;
    try {
      const data = await response.json();
      message = data?.error?.message || message;
      code = data?.error?.code || '';
      details = data?.error?.details || null;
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
    error.details = details;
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

async function dispatchFamilyAction(item) {
  const action = item.action || item || {};
  const familyId = encodeURIComponent(action.family_id || '');
  if (action.type === 'tx_create') {
    return request(`/api/family/${familyId}/transactions`, { method: 'POST', body: action.data || {}, timeout: 25_000 });
  }
  if (action.type === 'tx_update') {
    return request(`/api/family/${familyId}/transactions/${encodeURIComponent(action.tx_id)}`, {
      method: 'PATCH', body: action.data || {}, timeout: 25_000,
    });
  }
  if (action.type === 'tx_delete') {
    return request(`/api/family/${familyId}/transactions/${encodeURIComponent(action.tx_id)}`, {
      method: 'DELETE', timeout: 25_000,
    });
  }
  if (action.type === 'reassign') {
    return request(`/api/family/${familyId}/transactions/${encodeURIComponent(action.tx_id)}/reassign-wallet`, {
      method: 'POST', body: action.data || {}, timeout: 25_000,
    });
  }
  if (action.type === 'member_update') {
    return request(`/api/family/${familyId}/members/${encodeURIComponent(action.member_user_id)}`, {
      method: 'PATCH', body: action.data || {}, timeout: 25_000,
    });
  }
  throw Object.assign(new Error('Unknown family action'), { status: 422 });
}

/** Drain queued offline family entries and transfers before the personal outbox. */
async function drainFamilyQueue(stillActive) {
  const items = await getFamilyQueue();
  if (!items.length) return { drained: 0, needFullPull: false };
  const done = [];
  let needFullPull = false;
  for (const original of items) {
    if (!stillActive()) break;
    let item = original;
    const action = item.action || item || {};
    try {
      if ((action.type === 'tx_create' || action.type === 'tx_update')
        && String(action.data?.receipt_key || '').startsWith('loc_')) {
        const local = await getLocalFile(action.data.receipt_key);
        let key = null;
        if (local) {
          const uploaded = await request(`/api/files/upload?family_id=${encodeURIComponent(action.family_id)}`, {
            method: 'POST', blob: local.blob, timeout: 25_000,
          });
          key = uploaded?.data?.key || null;
          if (key) await deleteLocalFile(local.id);
        }
        const nextAction = { ...action, data: { ...(action.data || {}), receipt_key: key } };
        await updateFamilyQueueItem(item.seq, { action: nextAction });
        item = { ...item, action: nextAction };
      }
      await dispatchFamilyAction(item);
      done.push(item.seq);
    } catch (error) {
      const status = Number(error?.status || 0);
      if (status >= 400 && status < 500 && status !== 401 && status !== 429) {
        // A business error will never succeed on retry. Drop the action and
        // roll back the optimistic local rows, then force a full refresh.
        const localRows = Array.isArray(item.local_rows) ? item.local_rows
          : (Array.isArray(action.local_rows) ? action.local_rows : []);
        for (const row of localRows) {
          if (row?.table && row?.id) await removeLocalRow(row.table, row.id);
        }
        needFullPull = true;
        done.push(item.seq);
        console.warn('Family action rejected:', error.message);
      } else {
        await removeFamilyQueueItems(done);
        throw error;
      }
    }
  }
  await removeFamilyQueueItems(done);
  return { drained: done.length, needFullPull };
}

/* ---------------- WalletTrip sync queues and snapshots ---------------- */

async function uploadTripFile(blob, tripId, kind) {
  const query = new URLSearchParams({ trip_id: tripId, trip_kind: kind === 'chat' ? 'chat' : 'receipts' });
  const result = await request(`/api/files/upload?${query.toString()}`, {
    method: 'POST', blob, timeout: 25_000,
  });
  return result?.data?.key || null;
}

async function dispatchTripTxAction(item) {
  const tripId = encodeURIComponent(item.trip_id || '');
  const data = item.data || {};
  if (item.type === 'tx_create') {
    return request(`/api/trips/${tripId}/transactions`, { method: 'POST', body: data, timeout: 25_000 });
  }
  if (item.type === 'tx_update') {
    return request(`/api/trips/${tripId}/transactions/${encodeURIComponent(item.tx_id)}`, {
      method: 'PATCH', body: data, timeout: 25_000,
    });
  }
  if (item.type === 'tx_delete') {
    return request(`/api/trips/${tripId}/transactions/${encodeURIComponent(item.tx_id)}`, {
      method: 'DELETE', timeout: 25_000,
    });
  }
  throw Object.assign(new Error('Unknown trip action'), { status: 422 });
}

async function drainTripTxQueue() {
  const items = await getTripTxQueue();
  if (!items.length) return { drained: 0 };
  const done = [];
  for (let item of items) {
    try {
      if ((item.type === 'tx_create' || item.type === 'tx_update')
        && String(item.data?.receipt_key || '').startsWith('loc_')) {
        const local = await getLocalFile(item.data.receipt_key);
        let key = null;
        if (local) {
          key = await uploadTripFile(local.blob, item.trip_id, 'receipts');
          if (key) await deleteLocalFile(local.id);
        }
        const nextData = { ...(item.data || {}), receipt_key: key };
        await updateTripTxQueueItem(item.seq, { data: nextData });
        item = { ...item, data: nextData };
      }
      await dispatchTripTxAction(item);
      done.push(item.seq);
    } catch (error) {
      const status = Number(error?.status || 0);
      if (status >= 400 && status < 500 && status !== 401 && status !== 429) {
        // Drop business errors; the next snapshot rolls back the optimistic row.
        done.push(item.seq);
        console.warn('Trip action rejected:', error.message);
      } else {
        await removeTripTxQueueItems(done);
        throw error;
      }
    }
  }
  await removeTripTxQueueItems(done);
  return { drained: done.length };
}

async function postTripMessage(item) {
  const tripId = encodeURIComponent(item.trip_id || '');
  const message = { ...(item.message || {}) };
  if (String(message.receipt_key || '').startsWith('loc_')) {
    const local = await getLocalFile(message.receipt_key);
    let key = null;
    if (local) {
      key = await uploadTripFile(local.blob, item.trip_id, 'chat');
      if (key) await deleteLocalFile(local.id);
    }
    message.receipt_key = key;
  }
  return request(`/api/trips/${tripId}/messages`, {
    method: 'POST', timeout: 25_000,
    body: {
      id: message.id,
      body: message.body || '',
      reply_to_id: message.reply_to_id || null,
      receipt_key: message.receipt_key || null,
      client_ts: message.client_ts,
    },
  });
}

async function drainTripChatQueue({ tripId = null } = {}) {
  const items = await getTripChatOutbox();
  const scoped = items.filter((item) => !tripId || item.trip_id === tripId);
  if (!scoped.length) return { drained: 0 };
  const liveSeqs = new Set(items.map((item) => item.seq));
  const deletedIds = new Set(items.filter((item) => item.action === 'chat_delete').map((item) => item.message_id).filter(Boolean));
  const done = [];
  let needRefresh = false;
  for (const item of scoped) {
    try {
      // The list can be stale if the user deleted a message while the drain
      // was running. Never send a message or delete that is no longer queued.
      if (!liveSeqs.has(item.seq)) continue;
      if (item.action === 'chat_delete') {
        try {
          await request(`/api/trips/${encodeURIComponent(item.trip_id || '')}/messages/${encodeURIComponent(item.message_id || '')}`, { method: 'DELETE', timeout: 25_000 });
          done.push(item.seq);
          needRefresh = true;
          continue;
        } catch (error) {
          const status = Number(error?.status || 0);
          if (status === 404) {
            // A message sent just before the delete may not be stored yet.
            // Retry a few times before treating it as already gone.
            const attempts = Number(item.attempts || 0) + 1;
            if (attempts < 3) {
              await updateTripChatOutboxItem(item.seq, { attempts });
              throw Object.assign(new Error('Chat delete will retry'), { status: 503 });
            }
            done.push(item.seq);
            needRefresh = true;
            continue;
          }
          throw error;
        }
      }
      if (deletedIds.has(item.message?.id)) continue;
      const response = await postTripMessage(item);
      const saved = response?.data?.message;
      if (saved?.id) {
        await cacheTripMessage({ ...(item.message || {}), ...saved, status: 'sent' });
      }
      done.push(item.seq);
      needRefresh = true;
    } catch (error) {
      const status = Number(error?.status || 0);
      if (status === 410 || status === 403 || status === 404) {
        // Chat expired or membership changed: remove the queued message.
        const id = item.message?.id;
        if (id) await removeTripMessageLocal(id);
        done.push(item.seq);
        needRefresh = true;
      } else {
        await removeTripChatOutboxItems(done);
        throw error;
      }
    }
  }
  await removeTripChatOutboxItems(done);
  return { drained: done.length, needRefresh };
}

/** Flush queued offline chat messages now (called when the socket opens). */
export async function flushTripChatOutbox(tripId = null) {
  if (!isOnline() || !authToken()) return { drained: 0 };
  try {
    return await drainTripChatQueue({ tripId });
  } catch (error) {
    console.warn('Trip chat flush failed:', error.message);
    return { drained: 0 };
  }
}

/** Pull the full WalletTrip snapshot into IndexedDB. */
export async function refreshTrips() {
  if (!isOnline() || !authToken()) return null;
  try {
    const response = await request('/api/trips', { timeout: 25_000 });
    const payload = response?.data || null;
    if (!payload) return null;
    await applyTripSnapshot(payload);
    return payload;
  } catch {
    return null;
  }
}

/** Pull one trip (members, transactions, budgets, invites) and cache it. */
export async function refreshTripDetail(tripId) {
  if (!isOnline() || !authToken() || !tripId) return null;
  try {
    const response = await request(`/api/trips/${encodeURIComponent(tripId)}`, { timeout: 25_000 });
    const payload = response?.data || null;
    if (!payload) return null;
    await applyTripSnapshot(payload);
    return payload;
  } catch {
    return null;
  }
}

/** Fetch chat history for a trip (REST fallback + offline cache). */
export async function refreshTripMessages(tripId, { afterTs = 0 } = {}) {
  if (!isOnline() || !authToken() || !tripId) return null;
  try {
    const query = new URLSearchParams({ limit: '200' });
    if (afterTs) query.set('after_ts', String(afterTs));
    const response = await request(`/api/trips/${encodeURIComponent(tripId)}/messages?${query.toString()}`);
    return response?.data || null;
  } catch {
    return null;
  }
}

export async function markTripNotificationsRead(id = null) {
  if (!isOnline() || !authToken()) return false;
  try {
    await request('/api/notifications/read', { method: 'POST', body: id ? { id } : {} });
    return true;
  } catch {
    return false;
  }
}

export async function refreshEntitlements() {
  if (!isOnline() || !authToken()) return getMeta('entitlements', null);
  try {
    const response = await request('/api/entitlements');
    if (response?.data) {
      await setMeta('entitlements', response.data);
      return response.data;
    }
  } catch { /* offline or older server: keep cached plan */ }
  return getMeta('entitlements', null);
}

/** Cache plan pricing, payment instructions and the user's order history. */
export async function refreshPremiumCache() {
  if (!isOnline() || !authToken()) return;
  try {
    const [plansRes, ordersRes] = await Promise.all([
      request('/api/plans'),
      request('/api/subscription/orders'),
    ]);
    if (Array.isArray(plansRes?.data?.plans)) await setMeta('plans_cache', plansRes.data.plans);
    if (plansRes?.data?.payment) await setMeta('payment_config', plansRes.data.payment);
    if (Array.isArray(ordersRes?.data?.orders)) await setMeta('subscription_orders_cache', ordersRes.data.orders);
    if (ordersRes?.data?.payment) await setMeta('payment_config', ordersRes.data.payment);
    if (plansRes?.data?.entitlements) await setMeta('entitlements', plansRes.data.entitlements);
  } catch { /* offline or older server: keep cached pricing and orders */ }
}

/** Cache pending invites for owner/admin screens; invites are not ledger rows. */
async function refreshFamilyDetails() {
  if (!isOnline() || !authToken()) return;
  try {
    const response = await request('/api/family');
    const families = response?.data?.families || [];
    const cache = {};
    for (const family of families) cache[family.id] = Array.isArray(family.invites) ? family.invites : [];
    await setMeta('family_invites_cache', cache);
    await applyFamilyMeta(families);
  } catch { /* offline or older server: keep cached invites */ }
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
      const familyDrain = await drainFamilyQueue(stillActive);
      let tripDrain = { drained: 0 };
      try {
        tripDrain = await drainTripTxQueue();
        const chatDrain = await drainTripChatQueue();
        tripDrain.drained += chatDrain.drained;
      } catch (error) {
        console.warn('Trip queue will retry later:', error.message);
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
        const appliedRows = response?.data?.applied || [];
        const applied = new Set(appliedRows.map((a) => `${a.table}:${a.id}`));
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
        // The server matched this row to an existing transaction (same TrxID
        // or same amount and timestamp). Drop the local duplicate; the pull
        // below brings the stored row back.
        for (const row of appliedRows) {
          if (row?.duplicate && row.table === 'transactions' && row.id) {
            await removeLocalRow('transactions', row.id);
          }
        }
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
      const full = force || !offered || familyDrain.needFullPull;
      let pageCursor = full ? 0 : ((await getMeta('sync_cursor', 0)) || 0);
      const savedFamilyCursor = full
        ? { since: 0, id: '' }
        : ((await getMeta('family_sync_cursor', null)) || { since: 0, id: '' });
      let familySince = Number(savedFamilyCursor.since) || 0;
      let familyId = String(savedFamilyCursor.id || '');
      const seen = new Set();
      for (let page = 0; page < 200; page += 1) {
        const query = new URLSearchParams({
          since: String(pageCursor),
          family_since: String(familySince),
          family_id: familyId,
        });
        const pull = await request(`/api/sync?${query.toString()}`, { timeout: 25_000 });
        const payload = pull?.data || {};
        if (!stillActive()) return { skipped: true, reason: 'account-switched' };
        for (const table of TABLES) {
          const rows = payload[table] || [];
          for (const row of rows) {
            if (!stillActive()) return { skipped: true, reason: 'account-switched' };
            if (!row?.id) continue;
            seen.add(`${table}:${row.id}`);
            if (row.deleted_at) await removeLocalRow(table, row.id);
          }
          // A queued local edit stays the newer copy; the server gets it next push.
          await mergeServerRows(table, rows);
          if (table === 'settings') {
            for (const row of rows) {
              if (row && !row.deleted_at) adoptSettingsRow(row);
            }
          }
        }
        for (const item of payload.deleted || []) {
          if (!item || !item.id || !TABLES.includes(item.table)) continue;
          // A row already deleted on the server must not be offered back by the
          // first-sync local snapshot below.
          seen.add(`${item.table}:${item.id}`);
          await removeLocalRow(item.table, item.id);
        }
        await applyFamilySyncBatch(payload);
        if (payload.family_has_more) {
          familySince = Number(payload.next_family_since) || 0;
          familyId = String(payload.next_family_id || '');
          pageCursor = Number(payload.server_time) || pageCursor;
          continue;
        }
        if (Array.isArray(payload.family_ids)) await pruneFamilyCache(payload.family_ids);
        if (payload.server_time) {
          pageCursor = Number(payload.server_time) || pageCursor;
          await setMeta('sync_cursor', pageCursor);
        }
        if (payload.next_family_since !== undefined) {
          await setMeta('family_sync_cursor', {
            since: Number(payload.next_family_since) || 0,
            id: String(payload.next_family_id || ''),
          });
        }
        break;
      }
      await setMeta('last_sync', Date.now());
      const ent = await refreshEntitlements();
      const features = ent?.features && typeof ent.features === 'object' ? ent.features : {};
      const entActive = Boolean(ent && (ent.status === 'active' || ent.status === 'grace'));
      // Only fetch the paid sections this account can use. Plan prices and
      // orders change rarely, so refresh them at most once every 10 minutes.
      const premiumAt = Number(await getMeta('premium_cache_at', 0)) || 0;
      if (force || !premiumAt || Date.now() - premiumAt > 10 * 60_000) {
        await refreshPremiumCache();
        await setMeta('premium_cache_at', Date.now());
      }
      if (entActive && features.wallet_family) await refreshFamilyDetails();
      if (entActive && features.wallet_trip) await refreshTrips();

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
      return { ok: true, pending: remaining, pulled: seen.size, pushed: outbox.length + familyDrain.drained + tripDrain.drained };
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
      if (table === 'transactions' && (row.family_id || row.family_tx_id || row.family_kind
        || String(row.external_ref || '').startsWith('fam_'))) continue;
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
    for (const row of response?.data?.applied || []) {
      if (row?.duplicate && row.table === 'transactions' && row.id) {
        await removeLocalRow('transactions', row.id);
      }
    }
  }
  await setMeta(SNAPSHOT_FLAG, true);
  return changes.length;
}

export async function uploadReceipt(blob, { familyId = '', tripId = '', tripKind = '' } = {}) {
  const query = new URLSearchParams();
  if (familyId) query.set('family_id', familyId);
  if (tripId) {
    query.set('trip_id', tripId);
    query.set('trip_kind', tripKind === 'chat' ? 'chat' : 'receipts');
  }
  const suffix = query.toString() ? `?${query.toString()}` : '';
  const result = await request(`/api/files/upload${suffix}`, { method: 'POST', blob, timeout: 25_000 });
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

/** Drop the cached image after its message or receipt is deleted. */
export function forgetReceiptObject(key) {
  if (!key || key.startsWith('loc_')) return;
  const url = receiptBlobs.get(key);
  if (!url) return;
  receiptBlobs.delete(key);
  try { URL.revokeObjectURL(url); } catch { /* ignore */ }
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

  let lastAutoSync = 0;
  // Automatic syncs run every 60 s. Lite mode slows them to about 3 minutes.
  // Local edits and the sync button always sync at once.
  const safeSync = () => {
    if (document.visibilityState !== 'visible') return;
    if (isLowEnd() && Date.now() - lastAutoSync < 170_000) return;
    lastAutoSync = Date.now();
    syncNow();
  };
  window.addEventListener('online', safeSync);
  window.addEventListener('offline', () => emitSync({ state: 'offline', pending: 0 }));
  document.addEventListener('visibilitychange', safeSync);
  window.addEventListener('wp:changed', () => {
    lastAutoSync = Date.now();
    const active = Boolean(syncing);
    const run = syncNow();
    // A change queued while a sync was already running needs one more pass.
    if (active) run.then(() => { if (!syncing) syncNow(); }).catch(() => {});
  });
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
