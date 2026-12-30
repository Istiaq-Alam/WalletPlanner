/**
 * IndexedDB layer for WalletPlanner.
 *
 * Every account gets its own database, `wallet_planner_u_<user_id>`, so two
 * users on one device never share a row. The UI always reads from this local
 * mirror, so the app works with no network. Writes update the mirror and
 * append to the `outbox`; api.js flushes it to the Worker.
 *
 * The saved-account vault (`localStorage.wp_accounts`) keeps one entry per
 * account that signed in on this device, with a local password verifier so
 * the user can unlock it again while offline.
 */

export const TABLES = [
  'categories',
  'wallets',
  'transactions',
  'transfers',
  'budgets',
  'budget_details',
  'goals',
  'goal_details',
  'recurring_transactions',
  'settings',
];

export const FAMILY_TABLES = ['families', 'family_members', 'family_transactions'];
export const TRIP_TABLES = [
  'trips', 'trip_category_budgets', 'trip_members', 'trip_transactions', 'trip_messages', 'trip_notifications',
];
const DB_PREFIX = 'wallet_planner_u_';
const DB_VERSION = 7;
const STORES = [
  ...TABLES, ...FAMILY_TABLES, ...TRIP_TABLES,
  'family_queue', 'trip_tx_queue', 'trip_chat_outbox', 'walletner_messages', 'outbox', 'meta', 'files',
];
const ACTIVE_KEY = 'wp_active_user_id';
const ACCOUNTS_KEY = 'wp_accounts';

/** Default categories, identical to the seed rows in migrations/0001_init.sql. */
export const DEFAULT_CATEGORIES = [
  ['cat_salary', 'Salary', 'income', 'briefcase', '#1f7a5a'],
  ['cat_pocket', 'Pocket Money', 'income', 'coin', '#2f9e6e'],
  ['cat_allowance', 'Allowance', 'income', 'gift', '#1c6fa8'],
  ['cat_gift_in', 'Gifts In', 'income', 'gift', '#9a6a12'],
  ['cat_food', 'Food & Drink', 'expense', 'cutlery', '#c2410c'],
  ['cat_groceries', 'Groceries', 'expense', 'basket', '#a16207'],
  ['cat_utilities', 'Utility Bills', 'expense', 'bolt', '#0e7490'],
  ['cat_transport', 'Transport', 'expense', 'bus', '#1d6fb8'],
  ['cat_school', 'School', 'expense', 'book', '#7c5c2e'],
  ['cat_fun', 'Fun & Games', 'expense', 'gamepad', '#b45309'],
  ['cat_health', 'Health', 'expense', 'heart', '#b23a48'],
  ['cat_shopping', 'Shopping', 'expense', 'bag', '#b35c44'],
  ['cat_savings', 'Savings', 'expense', 'piggy', '#0f6f5c'],
  ['cat_mrt_recharge', 'MRT Recharge', 'expense', 'train', '#0f766e'],
  ['cat_family_transfer_out', 'Family Transfer Sent', 'expense', 'walletArrow', '#0f766e'],
  ['cat_family_transfer_in', 'Family Transfer Received', 'income', 'walletArrow', '#078a6e'],
];

/** Wallet template. The real row id is `wal_<user_id>_cash`. */
export const DEFAULT_WALLET = {
  id: 'wal_cash',
  name: 'Cash',
  type: 'cash',
  currency: null,
  opening_balance_minor: 0,
  color_hex: '#0f6f5c',
  is_default: 1,
  created_at: 0,
  updated_at: 0,
  deleted_at: null,
};

let dbPromise = null;
let activeUserId = (() => {
  try {
    return localStorage.getItem(ACTIVE_KEY) || null;
  } catch {
    return null;
  }
})();

export function databaseName(userId = activeUserId) {
  return `${DB_PREFIX}${userId || 'unset'}`;
}

export function getActiveUserId() {
  return activeUserId;
}

export function defaultWalletId(userId = activeUserId) {
  return userId ? `wal_${userId}_cash` : DEFAULT_WALLET.id;
}

/** Close the open database so a switch cannot write into the old store. */
export async function closeDb() {
  const pending = dbPromise;
  dbPromise = null;
  if (!pending) return;
  try {
    const db = await pending;
    db.close();
  } catch { /* already closed */ }
}

/** Point the storage layer at one account and seed its empty database. */
export async function setActiveUser(userId) {
  if (!userId) throw new Error('setActiveUser needs a user id');
  if (userId !== activeUserId) {
    await closeDb();
    activeUserId = userId;
    try {
      localStorage.setItem(ACTIVE_KEY, userId);
    } catch { /* storage blocked */ }
  }
  await seedDefaults();
  return activeUserId;
}

export async function clearActiveUser() {
  await closeDb();
  activeUserId = null;
  try {
    localStorage.removeItem(ACTIVE_KEY);
  } catch { /* storage blocked */ }
}

function openDb() {
  if (!activeUserId) return Promise.reject(new Error('Sign in to open the ledger.'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName(), DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store)) {
          const auto = store === 'outbox' || store === 'family_queue'
            || store === 'trip_tx_queue' || store === 'trip_chat_outbox';
          const keyPath = auto ? 'seq' : store === 'meta' ? 'key' : 'id';
          db.createObjectStore(store, { keyPath, autoIncrement: auto });
        }
      }
      const transaction = request.transaction;
      const txStore = transaction.objectStore('transactions');
      if (!txStore.indexNames.contains('by_time')) txStore.createIndex('by_time', 'transaction_at');
      if (!txStore.indexNames.contains('by_category')) txStore.createIndex('by_category', 'category_id');
      const memberStore = transaction.objectStore('family_members');
      if (!memberStore.indexNames.contains('by_family')) memberStore.createIndex('by_family', 'family_id');
      const familyTxStore = transaction.objectStore('family_transactions');
      if (!familyTxStore.indexNames.contains('by_family_time')) familyTxStore.createIndex('by_family_time', ['family_id', 'transaction_at']);
      if (!familyTxStore.indexNames.contains('by_family')) familyTxStore.createIndex('by_family', 'family_id');
      const tripMsgStore = transaction.objectStore('trip_messages');
      if (!tripMsgStore.indexNames.contains('by_trip_time')) tripMsgStore.createIndex('by_trip_time', ['trip_id', 'client_ts']);
      if (!tripMsgStore.indexNames.contains('by_trip')) tripMsgStore.createIndex('by_trip', 'trip_id');
      const walletnerStore = transaction.objectStore('walletner_messages');
      if (!walletnerStore.indexNames.contains('by_created_at')) walletnerStore.createIndex('by_created_at', 'created_at');
      for (const [name, field] of [
        ['trip_members', 'trip_id'], ['trip_transactions', 'trip_id'],
        ['trip_category_budgets', 'trip_id'], ['trip_notifications', 'trip_id'],
      ]) {
        const store = transaction.objectStore(name);
        if (!store.indexNames.contains('by_trip')) store.createIndex('by_trip', field);
      }
      // Drop old local soft-deleted tombstones so backups and the new snapshot
      // push cannot upload dead rows again.
      if (request.oldVersion > 0 && request.oldVersion < 4) {
        for (const table of TABLES) {
          const cursorRequest = transaction.objectStore(table).openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            if (cursor.value?.deleted_at) cursor.delete();
            cursor.continue();
          };
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function tx(store, mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const target = Array.isArray(store) ? store.map((s) => transaction.objectStore(s)) : transaction.objectStore(store);
    let result;
    try {
      result = run(target, transaction);
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function getAll(table) {
  const db = await openDb();
  return req(db.transaction(table, 'readonly').objectStore(table).getAll());
}

export async function getRow(table, id) {
  const db = await openDb();
  return req(db.transaction(table, 'readonly').objectStore(table).get(id));
}

/** Write a row locally. Pass {queue:true} to also queue it for the server. */
export async function putRow(table, row, { queue = true, op = 'upsert' } = {}) {
  const record = { ...row };
  const now = Date.now();
  if (!record.id) record.id = `${table.slice(0, 3)}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  if (!record.created_at) record.created_at = now;
  if (activeUserId) record.user_id = activeUserId;
  record.updated_at = now;
  await tx(table, 'readwrite', (store) => store.put(record));
  if (queue) await enqueue({ table, op, data: record });
  return record;
}

export async function softDeleteRow(table, id, { queue = true } = {}) {
  const existing = await getRow(table, id);
  if (!existing) return null;
  const record = { ...existing, deleted_at: Date.now(), updated_at: Date.now() };
  // Remove the local copy now; the queued delete removes it from D1 too.
  await tx(table, 'readwrite', (store) => store.delete(id));
  if (queue) await enqueue({ table, op: 'delete', data: { id } });
  return record;
}

/** Walletner chat history lives per account on this device only (not synced). */
export async function getWalletnerMessages() {
  const rows = await getAll('walletner_messages');
  return rows.sort((a, b) => (Number(a.created_at) || 0) - (Number(b.created_at) || 0));
}

export async function putWalletnerMessage(message) {
  const record = { ...message };
  if (!record.id) record.id = `wnm_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  if (!record.created_at) record.created_at = Date.now();
  return putRow('walletner_messages', record, { queue: false });
}

export async function clearWalletnerMessages() {
  await tx('walletner_messages', 'readwrite', (store) => store.clear());
}

/** Keep only the newest `max` Walletner messages for this account. */
export async function trimWalletnerMessages(max = 80) {
  const rows = await getWalletnerMessages();
  if (rows.length <= max) return;
  const remove = rows.slice(0, rows.length - max);
  await tx('walletner_messages', 'readwrite', (store) => {
    for (const row of remove) store.delete(row.id);
  });
}

/** Rows written by a sync pull must not be queued again. */
/** Remove a row after the server reports a tombstone, and drop queued edits for it. */
export async function removeLocalRow(table, id) {
  await tx(table, 'readwrite', (store) => store.delete(id));
  const items = await getAll('outbox');
  const seqs = items
    .filter((item) => item.table === table && (item.data?.id === id || item.id === id))
    .map((item) => item.seq);
  await removeOutbox(seqs);
}

export async function mergeServerRow(table, row) {
  if (row && row.deleted_at) {
    await removeLocalRow(table, row.id);
    return true;
  }
  const pending = await pendingIds(table);
  if (pending.has(row.id)) return false;
  let next = row;
  // Older server rows have no wallet currency. Keep the value saved on this
  // device and queue it again, so a failed sync never loses it.
  if (table === 'wallets' && !row.currency && (row.type === 'bank' || row.type === 'card')) {
    const local = await getRow('wallets', row.id);
    if (local?.currency) {
      next = { ...row, currency: local.currency };
      await enqueue({ table: 'wallets', op: 'upsert', data: next });
    }
  }
  await tx(table, 'readwrite', (store) => store.put(next));
  return true;
}

/**
 * Write many pulled rows in one IndexedDB transaction. This replaces one
 * transaction plus one outbox read per row, which was slow on weak phones.
 */
export async function mergeServerRows(table, rows) {
  const list = Array.isArray(rows) ? rows.filter((row) => row && row.id) : [];
  if (!list.length) return 0;
  const pending = await pendingIds(table);
  let accepted = list.filter((row) => !row.deleted_at && !pending.has(row.id));
  if (!accepted.length) return 0;
  if (table === 'wallets') {
    const locals = await getAll('wallets');
    const localMap = new Map(locals.map((row) => [row.id, row]));
    const next = [];
    for (const row of accepted) {
      let copy = row;
      if (!row.currency && (row.type === 'bank' || row.type === 'card') && localMap.get(row.id)?.currency) {
        copy = { ...row, currency: localMap.get(row.id).currency };
        await enqueue({ table: 'wallets', op: 'upsert', data: copy });
      }
      next.push(copy);
    }
    accepted = next;
  }
  await tx(table, 'readwrite', (store) => {
    for (const row of accepted) store.put(row);
  });
  return accepted.length;
}

/** Is this row still waiting in the outbox? */
export async function hasPendingChange(table, id) {
  return (await pendingIds(table)).has(id);
}

async function pendingIds(table) {
  const items = await getAll('outbox');
  const ids = new Set();
  for (const item of items) {
    if (item.table === table && item.data && item.data.id) ids.add(item.data.id);
  }
  return ids;
}

/**
 * Queue local edits to built-in categories that never reached the account.
 * putRow stamps them with the active user id, while shared default rows keep
 * a null owner, so those local edits can be found without a pending item.
 */
export async function queueDefaultCategoryEdits() {
  if (!activeUserId) return 0;
  const rows = await getAll('categories');
  const pending = await pendingIds('categories');
  let queued = 0;
  for (const row of rows) {
    if (Number(row.is_default) !== 1 || row.deleted_at) continue;
    if (row.user_id !== activeUserId || pending.has(row.id)) continue;
    await enqueue({ table: 'categories', op: 'upsert', data: row });
    queued += 1;
  }
  return queued;
}

export function enqueue(change) {
  return tx('outbox', 'readwrite', (store) => store.add({ ...change, ts: Date.now() }));
}

export async function getOutbox() {
  const items = await getAll('outbox');
  return items.sort((a, b) => a.seq - b.seq);
}

export async function removeOutbox(seqs) {
  if (!seqs.length) return;
  await tx('outbox', 'readwrite', (store) => {
    for (const seq of seqs) store.delete(seq);
  });
}

export async function outboxCount() {
  const db = await openDb();
  const normal = await req(db.transaction('outbox', 'readonly').objectStore('outbox').count());
  let family = 0;
  if (db.objectStoreNames.contains('family_queue')) {
    family = await req(db.transaction('family_queue', 'readonly').objectStore('family_queue').count());
  }
  let trips = 0;
  for (const name of ['trip_tx_queue', 'trip_chat_outbox']) {
    if (db.objectStoreNames.contains(name)) {
      trips += await req(db.transaction(name, 'readonly').objectStore(name).count());
    }
  }
  return normal + family + trips;
}

export async function getMeta(key, fallback = null) {
  const row = await (async () => {
    const db = await openDb();
    return req(db.transaction('meta', 'readonly').objectStore('meta').get(key));
  })();
  return row ? row.value : fallback;
}

export async function setMeta(key, value) {
  await tx('meta', 'readwrite', (store) => store.put({ key, value }));
}

/* ---------------- WalletFamily offline cache and queue ---------------- */

export async function getFamilyQueue() {
  const items = await getAll('family_queue');
  return items.sort((a, b) => a.seq - b.seq);
}

export async function familyQueueCount() {
  const db = await openDb();
  return req(db.transaction('family_queue', 'readonly').objectStore('family_queue').count());
}

export async function queueFamilyAction(input) {
  const db = await openDb();
  const raw = input || {};
  const { local_rows = raw.local_rows || [], ...rest } = raw;
  const entry = rest.action
    ? { action: rest.action, local_rows: rest.local_rows || local_rows }
    : { action: rest, local_rows };
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('family_queue', 'readwrite');
    const request = transaction.objectStore('family_queue').add({ ...entry, created_at: Date.now() });
    let seq = null;
    request.onsuccess = () => { seq = request.result; };
    transaction.oncomplete = () => resolve(seq);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function updateFamilyQueueItem(seq, patch) {
  const db = await openDb();
  const existing = await req(db.transaction('family_queue', 'readonly').objectStore('family_queue').get(seq));
  if (!existing) return null;
  const next = { ...existing, ...patch };
  await tx('family_queue', 'readwrite', (store) => store.put(next));
  return next;
}

export async function removeFamilyQueueItems(seqs) {
  if (!seqs.length) return;
  await tx('family_queue', 'readwrite', (store) => {
    for (const seq of seqs) store.delete(seq);
  });
}

export async function getFamilyState() {
  const [families, members, transactions, queue, entitlements, cursor] = await Promise.all([
    getAll('families'),
    getAll('family_members'),
    getAll('family_transactions'),
    getFamilyQueue(),
    getMeta('entitlements', null),
    getMeta('family_sync_cursor', null),
  ]);
  const liveRows = (rows) => (rows || []).filter((row) => !row.deleted_at);
  return {
    families: liveRows(families),
    members: liveRows(members),
    transactions: liveRows(transactions),
    queue,
    entitlements,
    cursor,
  };
}

/** Merge family deltas from /api/sync into the local cache. */
export async function applyFamilySyncBatch(batch) {
  if (!batch || typeof batch !== 'object') return 0;
  const db = await openDb();
  let applied = 0;
  const writeStore = (storeName, rows, removeDeleted = true) => new Promise((resolve, reject) => {
    if (!Array.isArray(rows) || (!rows.length && !removeDeleted)) { resolve(); return; }
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    for (const row of rows) {
      if (!row || !row.id) continue;
      if (removeDeleted && row.deleted_at) {
        store.delete(row.id);
      } else {
        store.put(row);
      }
      applied += 1;
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  await writeStore('families', batch.families || []);
  await writeStore('family_members', batch.family_members || []);
  await writeStore('family_transactions', batch.family_transactions || []);
  return applied;
}

/** Refresh plan flags on cached families without touching their records. */
export async function applyFamilyMeta(families) {
  if (!Array.isArray(families)) return;
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction('families', 'readwrite');
    const store = transaction.objectStore('families');
    for (const family of families) {
      if (!family?.id) continue;
      const req = store.get(family.id);
      req.onsuccess = () => {
        const local = req.result;
        if (!local) return;
        store.put({
          ...local,
          can_write: family.can_write,
          status: family.status ?? local.status,
          owner_entitlement_status: family.owner_entitlement_status ?? local.owner_entitlement_status,
          owner_plan_code: family.owner_plan_code ?? local.owner_plan_code,
          owner_entitlement_expires_at: family.owner_entitlement_expires_at ?? null,
          owner_entitlement_grace_until: family.owner_entitlement_grace_until ?? null,
        });
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/** Drop cached family data for families the user no longer belongs to. */
export async function pruneFamilyCache(activeFamilyIds) {
  if (!Array.isArray(activeFamilyIds)) return;
  const keep = new Set(activeFamilyIds);
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(['families', 'family_members', 'family_transactions'], 'readwrite');
    const families = transaction.objectStore('families');
    const members = transaction.objectStore('family_members');
    const txs = transaction.objectStore('family_transactions');
    const famReq = families.getAll();
    famReq.onsuccess = () => {
      for (const row of famReq.result || []) {
        if (!keep.has(row.id)) families.delete(row.id);
      }
    };
    for (const [store, key] of [[members, 'family_id'], [txs, 'family_id']]) {
      const listReq = store.getAll();
      listReq.onsuccess = () => {
        for (const row of listReq.result || []) {
          if (!keep.has(row[key])) store.delete(row.id);
        }
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/** Remove one deleted family and its rows from the local cache. */
export async function removeFamilyLocal(familyId) {
  if (!familyId) return;
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(['families', 'family_members', 'family_transactions', 'transactions', 'family_queue'], 'readwrite');
    transaction.objectStore('families').delete(familyId);
    for (const [storeName, key] of [['family_members', 'family_id'], ['family_transactions', 'family_id'], ['transactions', 'family_id']]) {
      const store = transaction.objectStore(storeName);
      const listReq = store.getAll();
      listReq.onsuccess = () => {
        for (const row of listReq.result || []) {
          if (row[key] === familyId) store.delete(row.id);
        }
      };
    }
    const queueStore = transaction.objectStore('family_queue');
    const queueReq = queueStore.getAll();
    queueReq.onsuccess = () => {
      for (const item of queueReq.result || []) {
        if ((item.action || item)?.family_id === familyId) queueStore.delete(item.seq);
      }
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/* ---------------- WalletTrip offline cache and queues ---------------- */

async function queueAdd(storeName, entry) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const request = transaction.objectStore(storeName).add({ ...entry, created_at: Date.now() });
    let seq = null;
    request.onsuccess = () => { seq = request.result; };
    transaction.oncomplete = () => resolve(seq);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function queueList(storeName) {
  const items = await getAll(storeName);
  return items.sort((a, b) => a.seq - b.seq);
}

async function queuePatch(storeName, seq, patch) {
  const db = await openDb();
  const existing = await req(db.transaction(storeName, 'readonly').objectStore(storeName).get(seq));
  if (!existing) return null;
  const next = { ...existing, ...patch };
  await tx(storeName, 'readwrite', (store) => store.put(next));
  return next;
}

async function queueRemove(storeName, seqs) {
  if (!seqs.length) return;
  await tx(storeName, 'readwrite', (store) => {
    for (const seq of seqs) store.delete(seq);
  });
}

export function getTripTxQueue() { return queueList('trip_tx_queue'); }
export function queueTripTx(entry) { return queueAdd('trip_tx_queue', entry); }
export function updateTripTxQueueItem(seq, patch) { return queuePatch('trip_tx_queue', seq, patch); }
export function removeTripTxQueueItems(seqs) { return queueRemove('trip_tx_queue', seqs); }
export function getTripChatOutbox() { return queueList('trip_chat_outbox'); }
export function queueTripChat(entry) { return queueAdd('trip_chat_outbox', entry); }
export function updateTripChatOutboxItem(seq, patch) { return queuePatch('trip_chat_outbox', seq, patch); }
export function removeTripChatOutboxItems(seqs) { return queueRemove('trip_chat_outbox', seqs); }

export async function getTripState() {
  const [trips, budgets, members, transactions, messages, notifications, txQueue, chatQueue, entitlements, quota] = await Promise.all([
    getAll('trips'), getAll('trip_category_budgets'), getAll('trip_members'),
    getAll('trip_transactions'), getAll('trip_messages'), getAll('trip_notifications'),
    getTripTxQueue(), getTripChatOutbox(), getMeta('entitlements', null), getMeta('trip_quota_cache', null),
  ]);
  const live = (rows) => (rows || []).filter((row) => !row.deleted_at);
  return {
    trips: live(trips),
    categoryBudgets: live(budgets),
    members: live(members),
    transactions: live(transactions),
    messages: messages || [],
    notifications: notifications || [],
    txQueue,
    chatQueue,
    entitlements,
    quota,
  };
}

export async function putTripLocalRow(storeName, row) {
  if (!row) return;
  await tx(storeName, 'readwrite', (store) => store.put(row));
}

export async function removeTripLocalRow(storeName, id) {
  if (!id) return;
  await tx(storeName, 'readwrite', (store) => store.delete(id));
}

export async function cacheTripMessage(message) {
  if (!message?.id) return;
  await tx('trip_messages', 'readwrite', (store) => store.put(message));
}

export async function removeTripMessageLocal(id) {
  if (!id) return;
  await tx('trip_messages', 'readwrite', (store) => store.delete(id));
}

export async function cacheTripNotification(notification) {
  if (!notification?.id) return;
  await tx('trip_notifications', 'readwrite', (store) => store.put(notification));
}

/** Save a full /api/trips or /api/trips/:id snapshot, keeping pending local rows. */
export async function applyTripSnapshot(payload) {
  if (!payload || typeof payload !== 'object') return 0;
  const db = await openDb();
  const txQueue = await getTripTxQueue();
  const chatQueue = await getTripChatOutbox();
  const pendingTxIds = new Set(txQueue.map((item) => item.data?.id).filter(Boolean));
  const pendingMsgIds = new Set(chatQueue.map((item) => item.message?.id).filter(Boolean));

  const replaceScoped = (storeName, rows, scopeKey = null, scopeIds = null) => new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    const incoming = new Map((rows || []).filter((row) => row?.id).map((row) => [row.id, row]));
    const allReq = store.getAll();
    allReq.onsuccess = () => {
      for (const local of allReq.result || []) {
        const inScope = scopeKey && scopeIds ? scopeIds.has(local[scopeKey]) : true;
        if (!inScope) continue;
        if (storeName === 'trip_transactions' && pendingTxIds.has(local.id)) continue;
        if (storeName === 'trip_messages' && pendingMsgIds.has(local.id)) continue;
        if (!incoming.has(local.id) || incoming.get(local.id).deleted_at) store.delete(local.id);
      }
      for (const row of incoming.values()) {
        if (!row || row.deleted_at) continue;
        if (storeName === 'trip_transactions' && pendingTxIds.has(row.id)) continue;
        if (storeName === 'trip_messages' && pendingMsgIds.has(row.id)) continue;
        store.put(row);
      }
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });

  // Whole-list snapshots (from GET /api/trips) also prune trips removed remotely.
  if (Array.isArray(payload.trips)) {
    const ids = new Set(payload.trips.map((trip) => trip.id));
    const singleTrip = payload.trip ? payload.trip.id : null;
    if (singleTrip) { ids.add(singleTrip); payload.trips = [...payload.trips, payload.trip]; }
    await deleteStaleTripRows(db, ids, pendingTxIds, pendingMsgIds);
  }
  const scopeIds = Array.isArray(payload.trips)
    ? new Set([...payload.trips.map((trip) => trip.id), ...(payload.trip ? [payload.trip.id] : [])])
    : (payload.trip ? new Set([payload.trip.id]) : null);

  const tripRows = payload.trip
    ? [...(payload.trips || []).filter((t) => t.id !== payload.trip.id), payload.trip]
    : payload.trips;
  await replaceScoped('trips', tripRows, 'id', scopeIds);
  await replaceScoped('trip_members', payload.members, 'trip_id', scopeIds);
  await replaceScoped('trip_category_budgets', payload.category_budgets, 'trip_id', scopeIds);
  await replaceScoped('trip_transactions', payload.transactions, 'trip_id', scopeIds);
  if (Array.isArray(payload.messages)) await replaceScoped('trip_messages', payload.messages, 'trip_id', scopeIds);
  if (Array.isArray(payload.notifications)) {
    await replaceScoped('trip_notifications', payload.notifications, null, null);
  }
  if (payload.quota) await setMeta('trip_quota_cache', payload.quota);
  if (payload.entitlements) await setMeta('entitlements', payload.entitlements);

  // Deletion tombstones purge any cached trip copy immediately.
  for (const tombstone of payload.deleted_trips || []) {
    if (tombstone?.trip_id) await purgeTripLocal(tombstone.trip_id);
  }
  return 1;
}

async function deleteStaleTripRows(db, keepIds, pendingTxIds, pendingMsgIds) {
  const stores = [
    ['trips', false], ['trip_members', false], ['trip_category_budgets', false],
    ['trip_transactions', true], ['trip_messages', true], ['trip_notifications', false],
  ];
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(stores.map(([name]) => name), 'readwrite');
    for (const [name, protectPending] of stores) {
      const store = transaction.objectStore(name);
      const req = store.getAll();
      req.onsuccess = () => {
        for (const row of req.result || []) {
          if (name === 'trips') {
            if (!keepIds.has(row.id)) {
              const tripId = row.id;
              for (const [otherName] of stores.slice(1)) {
                const other = transaction.objectStore(otherName);
                const otherReq = other.getAll();
                otherReq.onsuccess = () => {
                  for (const child of otherReq.result || []) {
                    if (child.trip_id === tripId) other.delete(child.id);
                  }
                };
              }
              store.delete(row.id);
            }
            continue;
          }
          if (!row.trip_id || keepIds.has(row.trip_id)) continue;
          if (protectPending && name === 'trip_transactions' && pendingTxIds.has(row.id)) continue;
          if (protectPending && name === 'trip_messages' && pendingMsgIds.has(row.id)) continue;
          store.delete(row.id);
        }
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/** Delete every local row and queued item that belongs to one trip. */
export async function purgeTripLocal(tripId) {
  if (!tripId) return;
  const db = await openDb();
  const localKeys = new Set();
  await new Promise((resolve, reject) => {
    const names = ['trips', 'trip_members', 'trip_category_budgets', 'trip_transactions', 'trip_messages', 'trip_notifications', 'trip_tx_queue', 'trip_chat_outbox'];
    const transaction = db.transaction(names, 'readwrite');
    const tripStore = transaction.objectStore('trips');
    tripStore.delete(tripId);
    for (const name of names.slice(1)) {
      const store = transaction.objectStore(name);
      const req = store.getAll();
      req.onsuccess = () => {
        for (const row of req.result || []) {
          const rowTrip = row.trip_id || row.message?.trip_id || row.data?.trip_id || (name === 'trip_notifications' ? row.trip_id : null);
          if (name === 'trips' || rowTrip !== tripId) continue;
          for (const key of [row.receipt_key, row.data?.receipt_key, row.message?.receipt_key, row.local_key]) {
            if (key && String(key).startsWith('loc_')) localKeys.add(key);
          }
          store.delete(row.id ?? row.seq);
        }
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  for (const key of localKeys) {
    try { await deleteLocalFile(key); } catch { /* ignore */ }
  }
}

/** Receipt blobs that still need an R2 upload. */
export async function saveLocalFile(blob) {
  const id = `loc_${crypto.randomUUID()}`;
  await tx('files', 'readwrite', (store) => store.put({ id, blob, type: blob.type, name: blob.name || 'receipt.jpg' }));
  return id;
}

export async function getLocalFile(id) {
  const db = await openDb();
  return req(db.transaction('files', 'readonly').objectStore('files').get(id));
}

export async function deleteLocalFile(id) {
  await tx('files', 'readwrite', (store) => store.delete(id));
}

/** First-run seed so the app is usable before the first sync. */
export async function seedDefaults(userId = activeUserId) {
  if (!userId) return;
  const existing = await getAll('categories');
  if (!existing.length) {
    const now = 0;
    // Default categories keep their global ids: the server shares them too.
    const rows = DEFAULT_CATEGORIES.map(([id, name, type, icon_key, color_hex]) => ({
      id, name, type, icon_key, color_hex, is_default: 1, user_id: null, created_at: now, updated_at: now, deleted_at: null,
    }));
    await tx('categories', 'readwrite', (store) => {
      for (const row of rows) store.put(row);
    });
  } else {
    // A later release added new default categories. Add the missing ones to
    // ledgers that were seeded before, unless the user removed or renamed them.
    const live = existing.filter((row) => !row.deleted_at);
    const missing = DEFAULT_CATEGORIES
      .filter(([id]) => !existing.some((row) => row.id === id))
      .filter(([, name]) => !live.some((row) => row.name === name))
      .map(([id, name, type, icon_key, color_hex]) => ({
        id, name, type, icon_key, color_hex, is_default: 1, user_id: null, created_at: 0, updated_at: 0, deleted_at: null,
      }));
    if (missing.length) {
      await tx('categories', 'readwrite', (store) => {
        for (const row of missing) store.put(row);
      });
    }
  }
  const wallets = await getAll('wallets');
  if (!wallets.length) {
    await tx('wallets', 'readwrite', (store) => store.put({
      ...DEFAULT_WALLET,
      id: defaultWalletId(userId),
      user_id: userId,
    }));
  }
}

/* ---------------- Saved accounts on this device (offline unlock) ---------- */

export function getDeviceAccounts() {
  try {
    const list = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function getActiveAccount() {
  return getDeviceAccounts().find((account) => account.id === activeUserId) || null;
}

/** Add or update one saved account. The newest login moves to the front. */
export function saveDeviceAccount(account) {
  if (!account || !account.id) return getDeviceAccounts();
  const list = getDeviceAccounts().filter((entry) => entry.id !== account.id);
  list.unshift({ ...account, last_active_at: Date.now() });
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
  } catch { /* storage full or blocked */ }
  return list;
}

/** Replace only the token, after the server issues a fresh session. */
export function updateDeviceAccount(userId, patch) {
  const list = getDeviceAccounts().map((entry) => (entry.id === userId ? { ...entry, ...patch } : entry));
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
  } catch { /* storage blocked */ }
  return list;
}

export async function deleteUserDatabase(userId) {
  if (!userId) return;
  if (userId === activeUserId) await closeDb();
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(`${DB_PREFIX}${userId}`);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
  if (userId === activeUserId) activeUserId = null;
}

/** Sign an account out of this device. The token is dropped either way. */
export async function removeDeviceAccount(userId, { wipe = true } = {}) {
  const list = getDeviceAccounts().filter((entry) => entry.id !== userId);
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
  } catch { /* storage blocked */ }
  if (wipe) await deleteUserDatabase(userId);
  if (userId === activeUserId) {
    await clearActiveUser();
    await closeDb();
  }
}

export async function exportAll() {
  const data = {};
  for (const table of TABLES) {
    data[table] = (await getAll(table)).filter((row) => !row.deleted_at);
  }
  data.exported_at = new Date().toISOString();
  data.app = 'WalletPlanner';
  data.version = 1;
  return data;
}

/** A copy of every local row, used to give an account the data it never had. */
export async function allLocalRows() {
  return exportAll();
}

/* ---------------- Preferences (kept in localStorage for sync access) ------- */

export const DEFAULT_SETTINGS = {
  currency: 'BDT',
  locale: 'en-BD',
  theme: 'auto',
  accent: 'teal',
  skin: 'classic',
  lang: 'en',
  monthly_income_minor: 0,
  monthly_savings_target_minor: 0,
  notifications_enabled: 0,
  notification_times: '["08:00","11:00","12:00","16:00","19:00","22:00"]',
  notification_timezone: '',
  api_token: '',
  api_base: '',
};

export function getSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem('wp_settings') || '{}');
    // The browser keeps one copy of this object. Account preferences (income,
    // currency, ...) only apply to the account that saved them. Another account
    // on this browser starts from the defaults until its own row is pulled.
    const ownedBy = raw.owner_id === activeUserId;
    const base = ownedBy
      ? raw
      : Object.fromEntries(Object.entries(raw).filter(([key]) => !SYNCED_SETTING_KEYS.includes(key)));
    return { ...DEFAULT_SETTINGS, ...base };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch, { sync = true } = {}) {
  const next = { ...getSettings(), ...patch, owner_id: activeUserId || null };
  localStorage.setItem('wp_settings', JSON.stringify(next));
  if ('api_token' in patch) localStorage.setItem('wp_api_token', patch.api_token || '');
  if ('api_base' in patch) localStorage.setItem('wp_api_base', patch.api_base || '');
  // Monthly income and the other shared preferences travel with the account,
  // so a phone and a laptop show the same numbers.
  if (sync && SYNCED_SETTING_KEYS.some((key) => key in patch)) {
    queueSettings().catch((error) => console.warn('Settings sync failed:', error.message));
  }
  return next;
}

/** Preferences that follow the account. Theme stays a per-device choice. */
export const SYNCED_SETTING_KEYS = ['currency', 'locale', 'accent', 'skin', 'monthly_income_minor', 'monthly_savings_target_minor', 'notifications_enabled', 'notification_times', 'notification_timezone'];

export function settingsRowId(userId = activeUserId) {
  return userId ? `set_${userId}` : null;
}

/** The local preferences shaped as a synced row. */
export function settingsRowFromLocal(userId = activeUserId) {
  const id = settingsRowId(userId);
  if (!id) return null;
  const settings = getSettings();
  const now = Date.now();
  const row = { id, user_id: userId, created_at: now, updated_at: now, deleted_at: null };
  for (const key of SYNCED_SETTING_KEYS) row[key] = settings[key];
  return row;
}

/** Queue the shared preferences after a change on this device. */
export async function queueSettings() {
  const row = settingsRowFromLocal();
  if (!row) return null;
  const existing = await getRow('settings', row.id);
  if (existing?.created_at) row.created_at = existing.created_at;
  await putRow('settings', row);
  return row;
}

/** Copy a synced row into localStorage. Returns the keys that changed. */
export function adoptSettingsRow(row) {
  if (!row || row.deleted_at) return [];
  const current = getSettings();
  const patch = {};
  for (const key of SYNCED_SETTING_KEYS) {
    if (row[key] === undefined || row[key] === null) continue;
    if (String(current[key]) !== String(row[key])) patch[key] = row[key];
  }
  if (!Object.keys(patch).length) return [];
  saveSettings(patch, { sync: false });
  return Object.keys(patch);
}

export async function importAll(data) {
  for (const table of TABLES) {
    if (!Array.isArray(data[table])) continue;
    for (const row of data[table]) {
      if (!row || !row.id || row.deleted_at) continue;
      // A restored backup is new data for this account: queue it like an edit.
      if (row.user_id && activeUserId && row.user_id !== activeUserId && table !== 'categories') continue;
      await putRow(table, row);
    }
  }
}
