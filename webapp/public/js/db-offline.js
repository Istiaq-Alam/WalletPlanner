/**
 * IndexedDB layer for WalletPlanner.
 *
 * The UI always reads from this local mirror, so the app works with no network.
 * Writes update the mirror and append to the `outbox`; api.js flushes the
 * outbox to the Worker and pulls changed rows back down.
 */

export const TABLES = [
  'categories',
  'wallets',
  'transactions',
  'budgets',
  'budget_details',
  'goals',
  'goal_details',
  'recurring_transactions',
];

const DB_NAME = 'wallet-planner';
const DB_VERSION = 2;
const STORES = [...TABLES, 'outbox', 'meta', 'files'];

/** Default categories, identical to the seed rows in migrations/0001_init.sql. */
export const DEFAULT_CATEGORIES = [
  ['cat_salary', 'Salary', 'income', 'briefcase', '#1f7a5a'],
  ['cat_pocket', 'Pocket Money', 'income', 'coin', '#2f9e6e'],
  ['cat_allowance', 'Allowance', 'income', 'gift', '#1c6fa8'],
  ['cat_gift_in', 'Gifts In', 'income', 'gift', '#9a6a12'],
  ['cat_food', 'Food & Drink', 'expense', 'cutlery', '#c2410c'],
  ['cat_groceries', 'Groceries', 'expense', 'basket', '#a16207'],
  ['cat_transport', 'Transport', 'expense', 'bus', '#1d6fb8'],
  ['cat_school', 'School', 'expense', 'book', '#7c5c2e'],
  ['cat_fun', 'Fun & Games', 'expense', 'gamepad', '#b45309'],
  ['cat_health', 'Health', 'expense', 'heart', '#b23a48'],
  ['cat_shopping', 'Shopping', 'expense', 'bag', '#b35c44'],
  ['cat_savings', 'Savings', 'expense', 'piggy', '#0f6f5c'],
];

export const DEFAULT_WALLET = {
  id: 'wal_cash',
  name: 'Cash',
  type: 'cash',
  opening_balance_minor: 0,
  color_hex: '#0f6f5c',
  is_default: 1,
  created_at: 0,
  updated_at: 0,
  deleted_at: null,
};

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store)) {
          const keyPath = store === 'outbox' ? 'seq' : store === 'meta' ? 'key' : 'id';
          db.createObjectStore(store, { keyPath, autoIncrement: store === 'outbox' });
        }
      }
      const transaction = request.transaction;
      const txStore = transaction.objectStore('transactions');
      if (!txStore.indexNames.contains('by_time')) txStore.createIndex('by_time', 'transaction_at');
      if (!txStore.indexNames.contains('by_category')) txStore.createIndex('by_category', 'category_id');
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
  record.updated_at = now;
  await tx(table, 'readwrite', (store) => store.put(record));
  if (queue) await enqueue({ table, op, data: record });
  return record;
}

export async function softDeleteRow(table, id, { queue = true } = {}) {
  const existing = await getRow(table, id);
  if (!existing) return null;
  const record = { ...existing, deleted_at: Date.now(), updated_at: Date.now() };
  await tx(table, 'readwrite', (store) => store.put(record));
  if (queue) await enqueue({ table, op: 'delete', data: { id } });
  return record;
}

/** Rows written by a sync pull must not be queued again. */
export async function mergeServerRow(table, row) {
  const pending = await pendingIds(table);
  if (pending.has(row.id)) return;
  await tx(table, 'readwrite', (store) => store.put(row));
}

async function pendingIds(table) {
  const items = await getAll('outbox');
  const ids = new Set();
  for (const item of items) {
    if (item.table === table && item.data && item.data.id) ids.add(item.data.id);
  }
  return ids;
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
  return req(db.transaction('outbox', 'readonly').objectStore('outbox').count());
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
export async function seedDefaults() {
  const existing = await getAll('categories');
  if (!existing.length) {
    const now = 0;
    const rows = DEFAULT_CATEGORIES.map(([id, name, type, icon_key, color_hex]) => ({
      id, name, type, icon_key, color_hex, is_default: 1, created_at: now, updated_at: now, deleted_at: null,
    }));
    await tx('categories', 'readwrite', (store) => {
      for (const row of rows) store.put(row);
    });
  }
  const wallets = await getAll('wallets');
  if (!wallets.length) {
    await tx('wallets', 'readwrite', (store) => store.put({ ...DEFAULT_WALLET }));
  }
}

export async function exportAll() {
  const data = {};
  for (const table of TABLES) data[table] = await getAll(table);
  data.exported_at = new Date().toISOString();
  data.app = 'WalletPlanner';
  data.version = 1;
  return data;
}

/* ---------------- Preferences (kept in localStorage for sync access) ------- */

export const DEFAULT_SETTINGS = {
  currency: 'USD',
  locale: 'en-US',
  theme: 'auto',
  accent: 'teal',
  skin: 'classic',
  monthly_income_minor: 0,
  api_token: '',
  api_base: '',
};

export function getSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem('pl_settings') || '{}');
    return { ...DEFAULT_SETTINGS, ...raw };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  localStorage.setItem('pl_settings', JSON.stringify(next));
  if ('api_token' in patch) localStorage.setItem('pl_api_token', patch.api_token || '');
  if ('api_base' in patch) localStorage.setItem('pl_api_base', patch.api_base || '');
  return next;
}

export async function importAll(data) {
  for (const table of TABLES) {
    if (!Array.isArray(data[table])) continue;
    for (const row of data[table]) {
      if (row && row.id) await tx(table, 'readwrite', (store) => store.put(row));
    }
  }
}
