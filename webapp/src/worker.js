/**
 * WalletPlanner API — Cloudflare Worker
 *
 * Public routes:
 *   GET    /api/health
 *   GET    /api/auth/config
 *   POST   /api/auth/google-preview     POST /api/auth/signup
 *   POST   /api/auth/verify-otp         POST /api/auth/resend-otp
 *   POST   /api/auth/login              POST /api/auth/forgot-password
 *   POST   /api/auth/reset-password
 *   POST   /api/auth/logout             GET  /api/auth/me
 *   POST   /api/account/delete-code     POST /api/account/delete
 *
 * User routes (Bearer token required, scoped to the signed-in user):
 *   GET/POST       /api/categories           PUT/DELETE /api/categories/:id
 *   GET/POST       /api/transactions         PUT/DELETE /api/transactions/:id
 *   GET/POST       /api/budgets              PUT/DELETE /api/budgets/:id
 *   GET/POST       /api/budget-details       PUT/DELETE /api/budget-details/:id
 *   GET/POST       /api/goals                PUT/DELETE /api/goals/:id
 *   GET/POST       /api/goal-details         PUT/DELETE /api/goal-details/:id
 *   GET/POST       /api/wallets              PUT/DELETE /api/wallets/:id
 *   GET/POST       /api/recurring            PUT/DELETE /api/recurring/:id
 *   GET            /api/summary?year=&month=
 *   GET            /api/sync?since=          POST /api/sync
 *   POST           /api/files/upload         GET/DELETE /api/files/:key
 *
 * Admin routes (role = 'admin'):
 *   GET    /api/admin/overview
 *   GET    /api/admin/users              PATCH/DELETE /api/admin/users/:id
 *   GET    /api/admin/users/:id/ledger   POST /api/admin/users/:id/delete-code
 *
 * Storage: D1 binding DB, R2 binding BUCKET, optional ASSETS.
 * Deletes are soft (deleted_at) so that offline clients can pull tombstones.
 */

import {
  authenticate,
  requireAdmin,
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  sessionTtlMs,
  publicUser,
  sessionCookie,
} from './auth.js';
import { issueOtp, consumeOtp, verifyGoogleIdToken, supportEmail, sendMail } from './otp.js';
import { hardenResponse } from './security.js';
import { runAutoCleanup, deleteReceiptObject, deleteUserReceipts } from './cleanup.js';
import {
  mailStatus,
  consentUrl,
  exchangeCode,
  probeRefreshToken,
  saveMailCredential,
  redirectUriFor,
  markMailBroken,
} from './mail.js';
import {
  handleNotificationRoutes,
  notificationTimesAreValid,
  normalizeNotificationTimes,
  getGlobalNotificationTimes,
  saveGlobalNotificationTimes,
  sendTestNotifications,
  validTimeZone,
} from './notifications.js';

/** Copy a response and attach the session cookie (clears it when token is ''). */
function withSessionCookie(request, response, token, maxAgeSeconds) {
  const headers = new Headers(response.headers);
  headers.append('Set-Cookie', sessionCookie(token, {
    maxAgeSeconds,
    secure: new URL(request.url).protocol === 'https:',
  }));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const TABLES = {
  categories: {
    columns: ['id', 'user_id', 'name', 'type', 'icon_key', 'color_hex', 'is_default', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'name', 'type'],
  },
  wallets: {
    columns: ['id', 'user_id', 'name', 'type', 'currency', 'opening_balance_minor', 'details', 'card_idm', 'last_nfc_sync_at', 'color_hex', 'is_default', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'name', 'type'],
  },
  transactions: {
    columns: ['id', 'user_id', 'type', 'category_id', 'wallet_id', 'amount_minor', 'note', 'receipt_key', 'recurrence_template_id',
      'recurrence_occurrence_date_millis', 'transaction_at', 'is_pending', 'external_ref', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'type', 'category_id', 'amount_minor', 'transaction_at'],
  },
  transfers: {
    columns: ['id', 'user_id', 'from_wallet_id', 'to_wallet_id', 'amount_minor', 'fee_minor', 'note', 'transfer_at',
      'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'from_wallet_id', 'to_wallet_id', 'amount_minor', 'transfer_at'],
  },
  recurring_transactions: {
    columns: ['id', 'user_id', 'type', 'category_id', 'wallet_id', 'amount_minor', 'note', 'icon_key', 'repeat_type', 'repeat_start_date_millis',
      'repeat_end_type', 'repeat_end_date_millis', 'repeat_interval', 'repeat_week_days', 'repeat_month_days',
      'last_processed_date_millis', 'is_paused', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'type', 'category_id', 'amount_minor', 'repeat_type'],
  },
  budgets: {
    columns: ['id', 'user_id', 'amount_minor', 'month', 'year', 'is_every_month', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'amount_minor', 'month', 'year'],
  },
  budget_details: {
    columns: ['id', 'user_id', 'category_id', 'amount_minor', 'month', 'year', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'category_id', 'amount_minor', 'month', 'year'],
  },
  goals: {
    columns: ['id', 'user_id', 'name', 'target_amount_minor', 'saved_amount_minor', 'start_date_millis', 'target_date_millis',
      'wallet_id', 'icon_key', 'color_key', 'funding_type', 'funding_amount_minor',
      'auto_contribution_last_processed_year_month_key', 'is_force_completed', 'is_completed',
      'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'name', 'target_amount_minor', 'target_date_millis'],
  },
  goal_details: {
    columns: ['id', 'user_id', 'goal_id', 'wallet_id', 'amount_minor', 'type', 'contribution_year_month_key', 'is_pending',
      'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'goal_id', 'amount_minor', 'type'],
  },
  settings: {
    columns: ['id', 'user_id', 'currency', 'locale', 'accent', 'skin', 'monthly_income_minor', 'monthly_savings_target_minor',
      'notifications_enabled', 'notification_times', 'notification_timezone',
      'created_at', 'updated_at', 'deleted_at'],
    required: ['id'],
  },
};

/** Default wallet names when the client leaves the name empty. */
const WALLET_DEFAULT_NAMES = {
  cash: 'Cash', bank: 'Bank', card: 'Card', savings: 'Savings', bkash: 'bKash', nagad: 'Nagad',
};

const MAX_BODY_BYTES = 1_000_000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Only these file types may be stored. The type comes from the bytes, not the client. */
const FILE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']);
const FILE_EXTENSION = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'application/pdf': 'pdf',
};

/** Sign-in guard: 5 failures in 15 minutes lock the address for 15 minutes. */
const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

const fail = (status, message, code = 'bad_request') =>
  json({ error: { code, message } }, status);

/** Put a name in a Content-Disposition header without breaking the header syntax. */
function downloadName(key, fallback = 'receipt') {
  const base = String(key || '').split('/').pop() || fallback;
  const clean = base.replace(/[^\w.\-]/g, '_').slice(0, 80);
  return clean || fallback;
}

const nowMs = () => Date.now();

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

/** Read the first bytes of a file and name its real type. Empty string means no match. */
function sniffFileType(bytes) {
  const head = new Uint8Array(bytes.slice(0, 12));
  const starts = (signature) => signature.every((value, index) => head[index] === value);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x52, 0x49, 0x46, 0x46])
    && String.fromCharCode(head[8], head[9], head[10], head[11]) === 'WEBP') return 'image/webp';
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return '';
}

/** Category rows with no owner are shared defaults. Edits to them are overrides. */
function isGlobalDefaultCategory(table, row) {
  return table === 'categories' && row && row.user_id == null && Number(row.is_default) === 1;
}

/** Save one account's edit to a shared built-in category. */
async function saveCategoryOverride(env, base, input, userId, now) {
  const name = String(input.name ?? base.name ?? '').trim();
  if (!name) {
    throw Object.assign(new Error('Missing required field "name" for categories'), { status: 422 });
  }
  const type = input.type ?? base.type;
  if (!['income', 'expense'].includes(type)) {
    throw Object.assign(new Error('Category type must be income or expense'), { status: 422 });
  }
  const iconKey = input.icon_key || base.icon_key || 'tag';
  const colorHex = input.color_hex || base.color_hex || '#2f9e6e';
  await env.DB.prepare(
    `INSERT INTO category_overrides (user_id, category_id, name, type, icon_key, color_hex, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, category_id) DO UPDATE SET
       name = excluded.name, type = excluded.type, icon_key = excluded.icon_key,
       color_hex = excluded.color_hex, updated_at = excluded.updated_at`
  ).bind(userId, base.id, name, type, iconKey, colorHex, now).run();
  return { ...base, name, type, icon_key: iconKey, color_hex: colorHex, updated_at: now };
}

/** Replace a built-in category row with this account's override, if one exists. */
function applyCategoryOverride(row, override) {
  if (!override) return row;
  return {
    ...row,
    name: override.name,
    type: override.type,
    icon_key: override.icon_key,
    color_hex: override.color_hex,
    updated_at: override.updated_at,
  };
}

/** SQL fragment plus bind list that limits a table to one user's rows. */
function scope(table, userId) {
  if (table === 'categories') {
    return { sql: '(user_id = ? OR (user_id IS NULL AND is_default = 1))', binds: [userId] };
  }
  return { sql: 'user_id = ?', binds: [userId] };
}

function ownsRow(table, row, userId) {
  if (!row) return false;
  if (row.user_id === userId) return true;
  return isGlobalDefaultCategory(table, row);
}

/** Delete a list of child rows and leave a tombstone for each one. */
async function deleteRowsWithTombstones(env, table, rows, userId, now) {
  for (let index = 0; index < rows.length; index += 40) {
    const chunk = rows.slice(index, index + 40);
    const statements = [];
    for (const item of chunk) {
      statements.push(
        env.DB.prepare(`DELETE FROM ${table} WHERE id = ? AND user_id = ?`).bind(item.id, userId),
        env.DB.prepare(
          `INSERT INTO deleted_rows (table_name, row_id, user_id, deleted_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(table_name, row_id) DO UPDATE SET user_id = excluded.user_id, deleted_at = excluded.deleted_at`
        ).bind(table, item.id, userId, now),
      );
    }
    if (statements.length) await env.DB.batch(statements);
  }
}

/**
 * Remove one owned ledger row from D1 and its receipt from R2 at once.
 * Child rows are removed and dangling wallet links are cleared so D1 has no
 * unreachable data. A small tombstone stays for 30 days so other devices drop
 * their copy too.
 */
async function deleteRowPermanently(env, table, row, userId, now) {
  if (table === 'wallets') {
    const { results: transfers = [] } = await env.DB.prepare(
      'SELECT id FROM transfers WHERE user_id = ? AND (from_wallet_id = ? OR to_wallet_id = ?)'
    ).bind(userId, row.id, row.id).all();
    await deleteRowsWithTombstones(env, 'transfers', transfers || [], userId, now);
    // Ledger history stays, but it is no longer tied to the removed wallet.
    await env.DB.batch([
      env.DB.prepare('UPDATE transactions SET wallet_id = NULL, updated_at = ? WHERE user_id = ? AND wallet_id = ?')
        .bind(now, userId, row.id),
      env.DB.prepare('UPDATE recurring_transactions SET wallet_id = NULL, updated_at = ? WHERE user_id = ? AND wallet_id = ?')
        .bind(now, userId, row.id),
      env.DB.prepare('UPDATE goals SET wallet_id = NULL, updated_at = ? WHERE user_id = ? AND wallet_id = ?')
        .bind(now, userId, row.id),
      env.DB.prepare('UPDATE goal_details SET wallet_id = NULL, updated_at = ? WHERE user_id = ? AND wallet_id = ?')
        .bind(now, userId, row.id),
    ]);
  }
  if (table === 'goals') {
    const { results: details = [] } = await env.DB.prepare(
      'SELECT id FROM goal_details WHERE user_id = ? AND goal_id = ?'
    ).bind(userId, row.id).all();
    await deleteRowsWithTombstones(env, 'goal_details', details || [], userId, now);
  }
  if (table === 'categories') {
    const { results: details = [] } = await env.DB.prepare(
      'SELECT id FROM budget_details WHERE user_id = ? AND category_id = ?'
    ).bind(userId, row.id).all();
    await deleteRowsWithTombstones(env, 'budget_details', details || [], userId, now);
    const { results: recurring = [] } = await env.DB.prepare(
      'SELECT id FROM recurring_transactions WHERE user_id = ? AND category_id = ?'
    ).bind(userId, row.id).all();
    await deleteRowsWithTombstones(env, 'recurring_transactions', recurring || [], userId, now);
    await env.DB.prepare('DELETE FROM category_overrides WHERE user_id = ? AND category_id = ?')
      .bind(userId, row.id).run();
  }
  const results = await env.DB.batch([
    env.DB.prepare(`DELETE FROM ${table} WHERE id = ? AND user_id = ?`).bind(row.id, userId),
    env.DB.prepare(
      `INSERT INTO deleted_rows (table_name, row_id, user_id, deleted_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(table_name, row_id) DO UPDATE SET user_id = excluded.user_id, deleted_at = excluded.deleted_at`
    ).bind(table, row.id, userId, now),
  ]);
  if (table === 'transactions' && row.receipt_key) {
    await deleteReceiptObject(env, row.receipt_key);
  }
  return results;
}

/** Coerce an incoming JSON value into the storage shape for a table column. */
function coerce(column, value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return column === 'icon_key' ? String(value) : Number(value);
  switch (column) {
    case 'amount_minor':
    case 'fee_minor':
    case 'transfer_at':
    case 'opening_balance_minor':
    case 'saved_amount_minor':
    case 'monthly_income_minor':
    case 'monthly_savings_target_minor':
    case 'notifications_enabled':
    case 'target_amount_minor':
    case 'funding_amount_minor':
    case 'transaction_at':
    case 'created_at':
    case 'updated_at':
    case 'deleted_at':
    case 'last_nfc_sync_at':
    case 'month':
    case 'year':
    case 'is_default':
    case 'is_pending':
    case 'is_paused':
    case 'is_every_month':
    case 'is_completed':
    case 'is_force_completed':
    case 'repeat_interval':
    case 'last_processed_date_millis':
    case 'repeat_start_date_millis':
    case 'repeat_end_date_millis':
    case 'recurrence_occurrence_date_millis':
    case 'start_date_millis':
    case 'target_date_millis':
    case 'contribution_year_month_key':
    case 'auto_contribution_last_processed_year_month_key':
      return Number(value);
    default:
      return typeof value === 'string' ? value : JSON.stringify(value);
  }
}

/**
 * Build and run an upsert for one validation-approved row, always owned by
 * `userId`. `now` is the server timestamp written to updated_at.
 */
async function upsertRow(env, table, input, now, userId) {
  const spec = TABLES[table];
  if (!spec) throw Object.assign(new Error(`Unknown table "${table}"`), { status: 404 });

  const row = {};
  for (const column of spec.columns) {
    if (column in input) row[column] = coerce(column, input[column]);
  }
  if (row.id === undefined || row.id === null || row.id === '') row.id = newId(table.slice(0, 3));
  if (table === 'wallets' && (row.name == null || row.name === '')) {
    row.name = WALLET_DEFAULT_NAMES[row.type] || 'Cash';
  }
  for (const field of spec.required) {
    if (row[field] === undefined || row[field] === null || row[field] === '') {
      throw Object.assign(new Error(`Missing required field "${field}" for ${table}`), { status: 422 });
    }
  }
  if (table === 'transactions' && !row.transaction_at) row.transaction_at = now;
  if (row.created_at === undefined || row.created_at === null) row.created_at = now;
  row.updated_at = now;
  if (table === 'categories' && (row.icon_key == null || row.icon_key === '')) row.icon_key = 'tag';
  if (table === 'categories' && !row.color_hex) row.color_hex = '#2f9e6e';
  if (table === 'wallets' && !row.color_hex) row.color_hex = '#0f6f5c';
  if (table === 'wallets' && row.opening_balance_minor == null) row.opening_balance_minor = 0;
  if (table === 'wallets') {
    if (row.currency && !/^[A-Z]{3}$/.test(row.currency)) {
      throw Object.assign(new Error('Unknown currency'), { status: 422 });
    }
    if (row.type !== 'bank' && row.type !== 'card') row.currency = null;
  }
  if (table === 'recurring_transactions') {
    if (row.repeat_week_days == null) row.repeat_week_days = '';
    if (row.repeat_month_days == null) row.repeat_month_days = '';
    if (row.icon_key == null || row.icon_key === '') row.icon_key = 'repeat';
    if (row.is_paused == null) row.is_paused = 0;
  }
  if (table === 'transfers' && row.fee_minor == null) row.fee_minor = 0;
  if (table === 'goals' && row.saved_amount_minor == null) row.saved_amount_minor = 0;

  // Ownership is decided here, never by the client payload.
  row.user_id = userId;

  const existing = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(row.id).first();
  if (existing && existing.user_id !== userId) {
    throw Object.assign(new Error('That record belongs to another account'), { status: 409, code: 'forbidden' });
  }
  const tombstone = await env.DB.prepare(
    'SELECT row_id FROM deleted_rows WHERE table_name = ? AND row_id = ?'
  ).bind(table, row.id).first();
  if (tombstone) {
    throw Object.assign(new Error('That record was deleted'), { status: 409, code: 'deleted' });
  }

  const columns = Object.keys(row).filter((c) => spec.columns.includes(c));
  const placeholders = columns.map(() => '?').join(', ');
  const updates = columns.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');
  const sql =
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders}) ` +
    `ON CONFLICT(id) DO UPDATE SET ${updates}`;
  try {
    await env.DB.prepare(sql).bind(...columns.map((c) => row[c])).run();
  } catch (error) {
    // One NFC trip has one external_ref per account. If another device already
    // pushed the same trip under a different row id, report it as applied so
    // the sync queue clears and no duplicate transaction is stored.
    if (table === 'transactions' && row.external_ref && /UNIQUE|constraint/i.test(String(error.message || ''))) {
      const clash = await env.DB.prepare(
        'SELECT id FROM transactions WHERE user_id = ? AND external_ref = ? AND id <> ?'
      ).bind(userId, row.external_ref, row.id).first();
      if (clash) {
        throw Object.assign(new Error('That reference was already synced'), {
          status: 409, code: 'external_ref_taken', existingId: clash.id, incomingId: row.id,
        });
      }
    }
    throw error;
  }

  return env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(row.id).first();
}

/** Effective currency of a wallet row; null means the account base currency. */
function walletRuleCurrency(wallet) {
  const type = String(wallet?.type || '').toLowerCase();
  return (type === 'bank' || type === 'card') && wallet?.currency ? wallet.currency : null;
}

/** Business rules enforced on the server, mirroring the Android app. */
async function checkRules(env, table, row, previous, userId, options = {}) {
  if (table === 'transactions') {
    if (!['income', 'expense'].includes(row.type)) {
      throw Object.assign(new Error('Transaction type must be income or expense'), { status: 422 });
    }
    if (Number(row.amount_minor) <= 0) {
      throw Object.assign(new Error('Amount must be greater than zero.'), { status: 422 });
    }
    const category = await env.DB.prepare(
      'SELECT id FROM categories WHERE id = ? AND deleted_at IS NULL AND (user_id = ? OR (user_id IS NULL AND is_default = 1))'
    ).bind(row.category_id, userId).first();
    if (!category) throw Object.assign(new Error('Unknown category'), { status: 422 });
    if (row.wallet_id) {
      const wallet = await env.DB.prepare('SELECT id FROM wallets WHERE id = ? AND deleted_at IS NULL AND user_id = ?')
        .bind(row.wallet_id, userId).first();
      if (!wallet) throw Object.assign(new Error('Unknown wallet'), { status: 422 });
    }
  }
  if (table === 'transfers') {
    if (!row.from_wallet_id || !row.to_wallet_id) {
      throw Object.assign(new Error('A transfer needs both wallets'), { status: 422 });
    }
    if (row.from_wallet_id === row.to_wallet_id) {
      throw Object.assign(new Error('Pick two different wallets'), { status: 422 });
    }
    if (Number(row.amount_minor) <= 0) {
      throw Object.assign(new Error('Amount must be greater than zero.'), { status: 422 });
    }
    if (Number(row.fee_minor || 0) < 0) {
      throw Object.assign(new Error('Fee cannot be negative'), { status: 422 });
    }
    const from = await env.DB.prepare('SELECT * FROM wallets WHERE id = ? AND deleted_at IS NULL AND user_id = ?')
      .bind(row.from_wallet_id, userId).first();
    const to = await env.DB.prepare('SELECT * FROM wallets WHERE id = ? AND deleted_at IS NULL AND user_id = ?')
      .bind(row.to_wallet_id, userId).first();
    if (!from || !to) throw Object.assign(new Error('Unknown wallet'), { status: 422 });
    if (walletRuleCurrency(from) !== walletRuleCurrency(to)) {
      throw Object.assign(new Error('Use wallets with the same currency'), { status: 422 });
    }
  }
  if (table === 'recurring_transactions') {
    if (!['income', 'expense'].includes(row.type)) {
      throw Object.assign(new Error('Recurring type must be income or expense'), { status: 422 });
    }
    if (Number(row.amount_minor) <= 0) {
      throw Object.assign(new Error('Amount must be greater than zero.'), { status: 422 });
    }
    if (row.wallet_id) {
      const wallet = await env.DB.prepare('SELECT id FROM wallets WHERE id = ? AND deleted_at IS NULL AND user_id = ?')
        .bind(row.wallet_id, userId).first();
      if (!wallet) throw Object.assign(new Error('Unknown wallet'), { status: 422 });
    }
  }
  if (table === 'goal_details' && row.wallet_id) {
    const wallet = await env.DB.prepare('SELECT id FROM wallets WHERE id = ? AND deleted_at IS NULL AND user_id = ?')
      .bind(row.wallet_id, userId).first();
    if (!wallet) throw Object.assign(new Error('Unknown wallet'), { status: 422 });
  }
  if (table === 'wallets' && !row.name) {
    throw Object.assign(new Error('A wallet needs a name'), { status: 422 });
  }
  if (table === 'wallets') {
    if (row.currency && !/^[A-Z]{3}$/.test(row.currency)) {
      throw Object.assign(new Error('Unknown currency'), { status: 422 });
    }
    if (row.type !== 'bank' && row.type !== 'card') row.currency = null;
  }
  if (table === 'goals') {
    if (Number(row.target_amount_minor) <= 0) {
      throw Object.assign(new Error('Target amount must be greater than zero.'), { status: 422 });
    }
    if (Number(row.saved_amount_minor) > Number(row.target_amount_minor)) {
      throw Object.assign(new Error('Saved amount cannot exceed target amount.'), { status: 422 });
    }
    if (row.wallet_id) {
      const wallet = await env.DB.prepare('SELECT id FROM wallets WHERE id = ? AND deleted_at IS NULL AND user_id = ?')
        .bind(row.wallet_id, userId).first();
      if (!wallet) throw Object.assign(new Error('Unknown wallet'), { status: 422 });
    }
    if (previous && Number(previous.saved_amount_minor) !== Number(row.saved_amount_minor)
      && !options.explicitGoalLedger) {
      // Keep the ledger in step with the goal balance.
      const delta = Number(row.saved_amount_minor) - Number(previous.saved_amount_minor);
      const now = nowMs();
      await env.DB.prepare(
        'INSERT INTO goal_details (id, user_id, goal_id, amount_minor, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).bind(newId('gdt'), userId, row.id, Math.abs(delta), delta >= 0 ? 'contribution' : 'withdrawal', now, now).run();
    }
  }
  if (table === 'categories') {
    if (!['income', 'expense'].includes(row.type)) {
      throw Object.assign(new Error('Category type must be income or expense'), { status: 422 });
    }
  }
  if (table === 'settings' && Number(row.monthly_income_minor || 0) < 0) {
    throw Object.assign(new Error('Monthly income cannot be negative'), { status: 422 });
  }
  if (table === 'settings' && Number(row.monthly_savings_target_minor || 0) < 0) {
    throw Object.assign(new Error('Monthly savings target cannot be negative'), { status: 422 });
  }
  if (table === 'settings') {
    const enabled = Number(row.notifications_enabled || 0);
    if (enabled !== 0 && enabled !== 1) {
      throw Object.assign(new Error('notifications_enabled must be 0 or 1'), { status: 422 });
    }
    if (row.notification_times !== undefined && !notificationTimesAreValid(row.notification_times)) {
      throw Object.assign(new Error('Notification times must be a list of HH:MM values'), { status: 422 });
    }
    const times = normalizeNotificationTimes(row.notification_times, []);
    if (enabled === 1 && !times.length) {
      throw Object.assign(new Error('Add at least one notification time'), { status: 422 });
    }
    const timeZone = String(row.notification_timezone || '').trim();
    if (timeZone && !validTimeZone(timeZone)) {
      throw Object.assign(new Error('Unknown notification timezone'), { status: 422 });
    }
    if (enabled === 1 && !validTimeZone(timeZone)) {
      throw Object.assign(new Error('Notification timezone is required'), { status: 422 });
    }
  }
}

async function listRows(request, env, table, userId) {
  const url = new URL(request.url);
  const where = [];
  const binds = [];

  const filters = {
    transactions: ['type', 'category_id', 'wallet_id'],
    categories: ['type'],
    wallets: ['type', 'is_default'],
    goals: ['is_completed'],
    goal_details: ['goal_id'],
  }[table] || [];
  for (const key of filters) {
    const value = url.searchParams.get(key);
    if (value !== null && value !== '') {
      where.push(`${key} = ?`);
      binds.push(value);
    }
  }
  if (['budgets', 'budget_details'].includes(table)) {
    const year = url.searchParams.get('year');
    const month = url.searchParams.get('month');
    if (year) { where.push('year = ?'); binds.push(Number(year)); }
    if (month) { where.push('month = ?'); binds.push(Number(month)); }
  }
  if (table === 'transactions') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if (from) { where.push('transaction_at >= ?'); binds.push(Number(from)); }
    if (to) { where.push('transaction_at <= ?'); binds.push(Number(to)); }
  }
  if (url.searchParams.get('include_deleted') !== '1') where.push('deleted_at IS NULL');

  const owned = scope(table, userId);
  where.push(owned.sql);
  binds.push(...owned.binds);

  const order = table === 'transactions' ? 'transaction_at DESC' : 'updated_at DESC';
  const limit = Math.min(Number(url.searchParams.get('limit')) || 500, 1000);
  const sql =
    `SELECT * FROM ${table} WHERE ${where.join(' AND ')} ` +
    `ORDER BY ${order} LIMIT ${limit}`;
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  let rows = results || [];
  if (table === 'categories' && rows.length) {
    const { results: overrides } = await env.DB.prepare(
      'SELECT * FROM category_overrides WHERE user_id = ?'
    ).bind(userId).all();
    if (overrides && overrides.length) {
      const byId = new Map(overrides.map((row) => [row.category_id, row]));
      rows = rows.map((row) => applyCategoryOverride(row, byId.get(row.id)));
    }
  }
  return json({ data: rows });
}

/**
 * Budget rows carry live figures so a client can render progress without a
 * second query: spent, remaining and percentage used for the row's month.
 */
async function budgetList(request, env, table, userId) {
  const url = new URL(request.url);
  const now = new Date();
  const year = Number(url.searchParams.get('year')) || now.getUTCFullYear();
  const month = Number(url.searchParams.get('month')) || now.getUTCMonth() + 1;
  const start = Date.UTC(year, month - 1, 1);
  const end = month === 12 ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);
  const isDetails = table === 'budget_details';
  const sql = isDetails
    ? `SELECT * FROM budget_details WHERE user_id = ? AND deleted_at IS NULL AND year = ? AND month = ? ORDER BY updated_at DESC`
    : `SELECT * FROM budgets WHERE user_id = ? AND deleted_at IS NULL AND (is_every_month = 1 OR (year = ? AND month = ?)) ORDER BY updated_at DESC`;
  const { results } = await env.DB.prepare(sql).bind(userId, year, month).all();

  const rows = [];
  for (const row of results || []) {
    const query = isDetails
      ? `SELECT COALESCE(SUM(amount_minor), 0) AS total FROM transactions
          WHERE user_id = ? AND deleted_at IS NULL AND type = 'expense' AND category_id = ?
            AND transaction_at >= ? AND transaction_at < ?`
      : `SELECT COALESCE(SUM(amount_minor), 0) AS total FROM transactions
          WHERE user_id = ? AND deleted_at IS NULL AND type = 'expense'
            AND transaction_at >= ? AND transaction_at < ?`;
    const binds = isDetails ? [userId, row.category_id, start, end] : [userId, start, end];
    const spent = Number((await env.DB.prepare(query).bind(...binds).first())?.total || 0);
    const amount = Number(row.amount_minor || 0);
    rows.push({
      ...row,
      spent_minor: spent,
      remaining_minor: amount - spent,
      percentage_used: amount ? Math.round((spent / amount) * 100) : 0,
      over_budget: spent > amount,
    });
  }
  return json({ data: rows });
}

async function monthlySummary(env, year, month, incomeParam, userId) {
  const start = Date.UTC(year, month - 1, 1);
  const end = month === 12 ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);

  const totals = await env.DB.prepare(
    `SELECT type, SUM(amount_minor) AS total, COUNT(*) AS count
       FROM transactions
      WHERE user_id = ? AND deleted_at IS NULL AND transaction_at >= ? AND transaction_at < ?
      GROUP BY type`
  ).bind(userId, start, end).all();

  const byCategory = await env.DB.prepare(
    `SELECT t.category_id, c.name, c.color_hex, c.icon_key, SUM(t.amount_minor) AS total
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.transaction_at >= ? AND t.transaction_at < ?
      GROUP BY t.category_id`
  ).bind(userId, start, end).all();

  const budget = await env.DB.prepare(
    `SELECT SUM(amount_minor) AS total FROM budget_details
      WHERE user_id = ? AND deleted_at IS NULL AND year = ? AND month = ?`
  ).bind(userId, year, month).first();
  const overall = await env.DB.prepare(
    `SELECT SUM(amount_minor) AS total FROM budgets
      WHERE user_id = ? AND deleted_at IS NULL AND (is_every_month = 1 OR (year = ? AND month = ?))`
  ).bind(userId, year, month).first();

  const income = Number(totals.results?.find((r) => r.type === 'income')?.total || 0);
  const expense = Number(totals.results?.find((r) => r.type === 'expense')?.total || 0);
  const opening = await env.DB.prepare(
    `SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount_minor ELSE -amount_minor END), 0) AS total
       FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND transaction_at < ?`
  ).bind(userId, start).first();

  const walletOpening = await env.DB.prepare(
    'SELECT COALESCE(SUM(opening_balance_minor), 0) AS total FROM wallets WHERE user_id = ? AND deleted_at IS NULL'
  ).bind(userId).first();

  const walletRows = await env.DB.prepare(
    `SELECT w.id, w.name, w.type, w.color_hex, w.opening_balance_minor,
            COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount_minor ELSE -t.amount_minor END), 0) AS movement
       FROM wallets w
       LEFT JOIN transactions t ON t.wallet_id = w.id AND t.user_id = w.user_id AND t.deleted_at IS NULL
      WHERE w.user_id = ? AND w.deleted_at IS NULL
      GROUP BY w.id
      ORDER BY w.is_default DESC, w.created_at ASC`
  ).bind(userId).all();

  const budgetTotal = Number(budget?.total || overall?.total || 0);
  const incomeTarget = Number(incomeParam) > 0 ? Number(incomeParam) : 0;
  const spendTarget = budgetTotal || incomeTarget;
  const remaining = spendTarget ? spendTarget - expense : 0;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const today = new Date();
  const isCurrentMonth = today.getUTCFullYear() === year && today.getUTCMonth() + 1 === month;
  const daysLeft = isCurrentMonth
    ? Math.max(daysInMonth - today.getUTCDate() + 1, 1)
    : start > today.getTime() ? daysInMonth : 0;
  const daily = spendTarget && daysLeft > 0 ? Math.floor(Math.max(remaining, 0) / daysLeft) : 0;

  return {
    year,
    month,
    currency: null,
    income_minor: income,
    expense_minor: expense,
    net_minor: income - expense,
    balance_minor: Number(opening?.total || 0) + income - expense + Number(walletOpening?.total || 0),
    opening_balance_minor: Number(opening?.total || 0) + Number(walletOpening?.total || 0),
    budget_minor: budgetTotal,
    category_budget_minor: Number(budget?.total || 0),
    budget_spent_minor: budgetTotal ? expense : 0,
    budget_remaining_minor: budgetTotal ? spendTarget - expense : 0,
    budget_percent_used: budgetTotal ? Math.round((expense / budgetTotal) * 100) : 0,
    safe_to_spend_source: budgetTotal ? 'budget' : incomeTarget ? 'income' : 'none',
    safe_to_spend_minor: spendTarget ? remaining : 0,
    safe_to_spend_daily_minor: daily,
    days_left: daysLeft,
    spent_by_category: byCategory.results || [],
    wallets: (walletRows.results || []).map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      color_hex: row.color_hex,
      balance_minor: Number(row.opening_balance_minor || 0) + Number(row.movement || 0),
    })),
  };
}

/* --------------------------------- auth ---------------------------------- */

async function createSession(env, userId) {
  const id = newId('ses');
  const createdAt = nowMs();
  const expiresAt = createdAt + sessionTtlMs();
  await env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, userId, expiresAt, createdAt).run();
  return { id, expiresAt };
}

async function issueToken(env, user) {
  const session = await createSession(env, user.id);
  const token = await signJwt(env, {
    sub: user.id,
    sid: session.id,
    email: user.email,
    name: user.name,
    role: user.role,
    avatar_url: user.avatar_url || '',
    exp: Math.floor(session.expiresAt / 1000),
  });
  return { token, session_id: session.id, expires_at: session.expiresAt };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD = 8;
const DEFAULT_CURRENCY = 'BDT';
const DEFAULT_LOCALE = 'en-BD';

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function userByEmail(env, email) {
  return env.DB.prepare('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL').bind(email).first();
}

/** Mark a user verified and hand them a signed session. */
async function grantSession(request, env, user, status = 200) {
  const session = await issueToken(env, user);
  return withSessionCookie(
    request,
    json({ data: { user: publicUser(user), ...session } }, status),
    session.token,
    Math.floor((session.expires_at - Date.now()) / 1000),
  );
}

async function ensureDefaultWallet(env, userId, now) {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO wallets (id, user_id, name, type, opening_balance_minor, color_hex, is_default, created_at, updated_at)
     VALUES (?, ?, 'Cash', 'cash', 0, '#0f6f5c', 1, ?, ?)`
  ).bind(`wal_${userId}_cash`, userId, now, now).run();
}

/**
 * Should this address get the admin role?
 * Yes for the support address, or while no verified admin exists yet.
 */
async function deservesAdmin(env, email) {
  if (email === supportEmail(env)) return true;
  if (env.ADMIN_EMAIL && String(env.ADMIN_EMAIL).trim().toLowerCase() === email) return true;
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND email_verified = 1 AND deleted_at IS NULL AND is_active = 1"
  ).first();
  return Number(row?.total || 0) === 0;
}

/** Send a code and shape the challenge response the client expects. */
async function otpChallenge(env, user, purpose, { force = false, status = 200 } = {}) {
  let issued;
  try {
    issued = await issueOtp(env, { user, purpose, force });
  } catch (error) {
    console.error('OTP delivery failed', error?.message);
    return fail(502, 'We could not send the code. Try again in a moment.', 'mail_failed');
  }
  return json({
    data: {
      requires_otp: true,
      email: user.email,
      name: user.name,
      purpose,
      retry_after: issued.retryAfter || 60,
      dev_fallback: Boolean(issued.devFallback || (!env.GMAIL_REFRESH_TOKEN && !(env.RESEND_API_KEY && env.MAIL_FROM))),
    },
  }, status);
}

async function handleAuthConfig(env) {
  // A token an admin connected in the console counts too, not only the secret.
  let hasToken = Boolean(env.GMAIL_REFRESH_TOKEN);
  if (!hasToken) {
    try {
      hasToken = (await mailStatus(env)).has_token;
    } catch { /* keep the secret answer */ }
  }
  return json({
    data: {
      google_client_id: String(env.GOOGLE_CLIENT_ID || ''),
      support_email: supportEmail(env),
      gmail_enabled: Boolean(hasToken && env.GMAIL_CLIENT_ID),
      currency: DEFAULT_CURRENCY,
      locale: DEFAULT_LOCALE,
    },
  });
}

/**
 * Step 1 after a Google button press: tell the client what happens next.
 * The ID token is verified here, so the profile can be trusted for prefill.
 */
async function handleGooglePreview(request, env) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');

  let profile;
  try {
    profile = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
  } catch (error) {
    return fail(401, error.message || 'Google sign-in failed', 'google_invalid');
  }
  if (!profile.email) return fail(422, 'Google did not return an email address', 'google_no_email');

  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL').bind(profile.email).first();
  if (!user) {
    return json({
      data: {
        action: 'prefill_signup',
        email: profile.email,
        name: profile.name,
        avatar_url: /^https:\/\//.test(profile.picture) ? profile.picture : '',
      },
    });
  }
  if (!Number(user.is_active)) {
    return fail(403, 'This account is suspended. Contact an administrator.', 'account_suspended');
  }

  const patch = {};
  if (!user.google_sub && profile.sub) patch.google_sub = profile.sub;
  if (!user.avatar_url && /^https:\/\//.test(profile.picture)) patch.avatar_url = profile.picture;
  if (profile.email_verified && !Number(user.email_verified)) patch.email_verified = 1;
  if (Object.keys(patch).length) {
    const columns = Object.keys(patch);
    await env.DB.prepare(`UPDATE users SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .bind(...columns.map((c) => patch[c]), nowMs(), user.id).run();
  }
  const fresh = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();

  if (!Number(fresh.email_verified)) return otpChallenge(env, fresh, 'signup_verify');

  if (fresh.role !== 'admin' && await deservesAdmin(env, fresh.email)) {
    await env.DB.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?").bind(nowMs(), fresh.id).run();
    fresh.role = 'admin';
  }
  await ensureDefaultWallet(env, fresh.id, nowMs());
  return grantSession(request, env, fresh);
}

/**
 * Signed-in user links a Google account to take its profile photo.
 * The Google email must match the account email, so no other photo is copied.
 */
async function handleGooglePhoto(request, env, auth) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');

  let profile;
  try {
    profile = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
  } catch (error) {
    return fail(401, error.message || 'Google sign-in failed', 'google_invalid');
  }
  if (profile.email !== String(auth.user.email || '').toLowerCase()) {
    return fail(403, 'Use the Google account that has this email', 'email_mismatch');
  }
  if (!/^https:\/\//.test(profile.picture)) return fail(422, 'Google did not return a photo', 'no_photo');

  await env.DB.prepare('UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?')
    .bind(profile.picture.slice(0, 500), nowMs(), auth.user.id).run();
  const fresh = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(auth.user.id).first();
  return json({ data: { user: publicUser(fresh) } });
}

/**
 * Create the account, then hold it unverified until the mailed code comes back.
 * Re-submitting for a pending account refreshes its details and the code.
 */
async function handleSignup(request, env) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');

  const name = String(body?.name || '').trim();
  const email = String(body?.email || '').trim().toLowerCase();
  const password = String(body?.password || '');
  if (name.length < 2) return fail(422, 'Enter your name', 'invalid_name');
  if (!EMAIL_RE.test(email)) return fail(422, 'Enter a valid email address', 'invalid_email');
  if (password.length < MIN_PASSWORD) return fail(422, `Use at least ${MIN_PASSWORD} characters for the password`, 'weak_password');

  const existing = await userByEmail(env, email);
  if (existing) {
    if (!Number(existing.is_active)) {
      return fail(403, 'This account is suspended. Contact an administrator.', 'account_suspended');
    }
    if (Number(existing.email_verified)) {
      return fail(409, 'That email already has an account. Sign in instead.', 'email_taken');
    }
    await env.DB.prepare('UPDATE users SET name = ?, password_hash = ?, updated_at = ? WHERE id = ?')
      .bind(name, await hashPassword(password), nowMs(), existing.id).run();
    const fresh = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(existing.id).first();
    return otpChallenge(env, fresh, 'signup_verify');
  }

  const role = await deservesAdmin(env, email) ? 'admin' : 'user';
  const id = newId('usr');
  const now = nowMs();
  const avatar = /^https:\/\//.test(String(body?.avatar_url || '')) ? String(body.avatar_url).slice(0, 500) : null;

  await env.DB.prepare(
    `INSERT INTO users (id, name, email, password_hash, role, is_active, email_verified, avatar_url, currency, locale, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?)`
  ).bind(id, name, email, await hashPassword(password), role, avatar, DEFAULT_CURRENCY, DEFAULT_LOCALE, now, now).run();

  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  return otpChallenge(env, user, 'signup_verify', { status: 201 });
}

/** Step 2 of signup: the mailed code turns the pending account on. */
async function handleVerifyOtp(request, env) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');

  const email = String(body?.email || '').trim().toLowerCase();
  const code = String(body?.code || '').replace(/\D/g, '');
  const purpose = String(body?.purpose || 'signup_verify');
  if (!EMAIL_RE.test(email)) return fail(422, 'Enter a valid email address', 'invalid_email');
  if (code.length !== 6) return fail(422, 'Enter the 6-digit code', 'invalid_code');
  if (!['signup_verify', 'password_reset'].includes(purpose)) return fail(422, 'Unknown code purpose', 'invalid_purpose');

  const user = await userByEmail(env, email);
  if (!user) return fail(404, 'No account uses this email', 'not_found');

  const checked = await consumeOtp(env, { email, purpose, code });
  if (!checked.ok) {
    const status = checked.reason === 'locked' || checked.reason === 'expired' ? 410 : 401;
    return json({ error: { message: checked.message, code: checked.reason } }, status);
  }

  if (purpose === 'signup_verify') {
    const role = user.role !== 'admin' && await deservesAdmin(env, email) ? 'admin' : user.role;
    await env.DB.prepare('UPDATE users SET email_verified = 1, role = ?, updated_at = ? WHERE id = ?')
      .bind(role, nowMs(), user.id).run();
    await ensureDefaultWallet(env, user.id, nowMs());
  }

  const fresh = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return grantSession(request, env, fresh);
}

async function handleResendOtp(request, env) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');
  const email = String(body?.email || '').trim().toLowerCase();
  const purpose = String(body?.purpose || 'signup_verify');
  if (!['signup_verify', 'password_reset'].includes(purpose)) return fail(422, 'Unknown code purpose', 'invalid_purpose');

  const user = await userByEmail(env, email);
  if (!user) return fail(404, 'No account uses this email', 'not_found');
  if (!Number(user.is_active)) return fail(403, 'This account is suspended. Contact an administrator.', 'account_suspended');
  return otpChallenge(env, user, purpose);
}

/** Sign-in failure counter, per address. A missing table must never block sign-in. */
async function loginGuard(env, email) {
  try {
    const row = await env.DB.prepare(
      'SELECT failures, window_start, locked_until FROM login_attempts WHERE email = ?'
    ).bind(email).first();
    if (!row) return { locked: false, retry_after: 0, failures: 0, window_start: 0 };
    const now = nowMs();
    const lockedUntil = Number(row.locked_until || 0);
    if (lockedUntil > now) return { locked: true, retry_after: Math.ceil((lockedUntil - now) / 1000) };
    const windowStart = Number(row.window_start || 0);
    const withinWindow = now - windowStart <= LOGIN_WINDOW_MS;
    return { locked: false, retry_after: 0, failures: withinWindow ? Number(row.failures || 0) : 0, window_start: withinWindow ? windowStart : 0 };
  } catch (error) {
    console.warn('Login guard read failed:', error?.message);
    return { locked: false, retry_after: 0, failures: 0, window_start: 0 };
  }
}

/** Add one failure. Return the lock time in seconds when the address is now locked. */
async function noteLoginFailure(env, email, current) {
  const now = nowMs();
  const expired = !current.failures || !current.window_start || now - current.window_start > LOGIN_WINDOW_MS;
  const failures = (expired ? 0 : current.failures) + 1;
  const windowStart = expired ? now : current.window_start;
  const lockedUntil = failures >= LOGIN_MAX_FAILURES ? now + LOGIN_LOCK_MS : null;
  try {
    await env.DB.prepare(
      `INSERT INTO login_attempts (email, failures, window_start, locked_until, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET failures = excluded.failures, window_start = excluded.window_start,
         locked_until = excluded.locked_until, updated_at = excluded.updated_at`
    ).bind(email, failures, windowStart, lockedUntil, now).run();
  } catch (error) {
    console.warn('Login guard write failed:', error?.message);
    return 0;
  }
  return lockedUntil ? Math.ceil(LOGIN_LOCK_MS / 1000) : 0;
}

async function clearLoginFailures(env, email) {
  try {
    await env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(email).run();
  } catch (error) {
    console.warn('Login guard clear failed:', error?.message);
  }
}

const loginLocked = (retryAfter) => json({
  error: {
    code: 'too_many_attempts',
    message: `Too many sign-in attempts. Try again in ${Math.max(1, Math.ceil(retryAfter / 60))} minutes.`,
    retry_after: retryAfter,
  },
}, 429, { 'retry-after': String(retryAfter) });

async function handleLogin(request, env) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');
  const email = String(body?.email || '').trim().toLowerCase();
  const password = String(body?.password || '');
  if (!email || !password) return fail(422, 'Enter your email and password', 'missing_credentials');

  const guard = await loginGuard(env, email);
  if (guard.locked) return loginLocked(guard.retry_after);

  const user = await userByEmail(env, email);
  const ok = user ? await verifyPassword(password, user.password_hash) : false;
  if (!ok) {
    const retryAfter = await noteLoginFailure(env, email, guard);
    if (retryAfter) return loginLocked(retryAfter);
    return fail(401, 'Email or password is not correct', 'invalid_credentials');
  }
  await clearLoginFailures(env, email);
  if (!Number(user.is_active)) {
    return fail(403, 'This account is suspended. Contact an administrator.', 'account_suspended');
  }
  // Signed up but never typed the mailed code: send a fresh one.
  if (!Number(user.email_verified)) return otpChallenge(env, user, 'signup_verify');

  if (user.role !== 'admin' && await deservesAdmin(env, user.email)) {
    await env.DB.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?").bind(nowMs(), user.id).run();
    user.role = 'admin';
  }
  return grantSession(request, env, user);
}

/** Forgot password, step A. The reply never reveals whether the email exists. */
async function handleForgotPassword(request, env) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');
  const email = String(body?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return fail(422, 'Enter a valid email address', 'invalid_email');

  const user = await userByEmail(env, email);
  if (user && Number(user.is_active)) {
    try {
      await issueOtp(env, { user, purpose: 'password_reset' });
    } catch (error) {
      console.error('Reset mail failed', error?.message);
    }
  }
  return json({ data: { sent: true, email, purpose: 'password_reset', retry_after: 60 } });
}

/** Forgot password, step B: code plus a new password. */
async function handleResetPassword(request, env) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');
  const email = String(body?.email || '').trim().toLowerCase();
  const code = String(body?.code || '').replace(/\D/g, '');
  const password = String(body?.password || '');
  if (!EMAIL_RE.test(email)) return fail(422, 'Enter a valid email address', 'invalid_email');
  if (code.length !== 6) return fail(422, 'Enter the 6-digit code', 'invalid_code');
  if (password.length < MIN_PASSWORD) return fail(422, `Use at least ${MIN_PASSWORD} characters`, 'weak_password');

  const user = await userByEmail(env, email);
  const checked = await consumeOtp(env, { email, purpose: 'password_reset', code });
  if (!user || !checked.ok) {
    const status = user && (checked.reason === 'locked' || checked.reason === 'expired') ? 410 : 401;
    return json({ error: { message: checked.message || 'That code is not correct.', code: checked.reason || 'invalid_code' } }, status);
  }
  if (!Number(user.is_active)) {
    return fail(403, 'This account is suspended. Contact an administrator.', 'account_suspended');
  }

  await env.DB.prepare('UPDATE users SET password_hash = ?, email_verified = 1, updated_at = ? WHERE id = ?')
    .bind(await hashPassword(password), nowMs(), user.id).run();
  // A reset signs every other device out.
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id).run();
  await ensureDefaultWallet(env, user.id, nowMs());

  const fresh = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return grantSession(request, env, fresh);
}

async function handleLogout(request, env, auth) {
  if (auth?.sessionId) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(auth.sessionId).run();
  }
  return withSessionCookie(request, json({ data: { ok: true } }), '', 0);
}

/* --------------------------------- sync ---------------------------------- */

/** Rows per page when a device pulls its changes. */
const SYNC_PAGE = 500;

/** Delta sync: everything the user changed since a server timestamp. */
async function handleSyncGet(env, url, userId) {
  const since = Number(url.searchParams.get('since')) || 0;
  // Read the clock before the rows so a write made during the pull is not skipped.
  const serverTime = nowMs();
  const payload = {};
  for (const table of Object.keys(TABLES)) {
    const owned = scope(table, userId);
    // Page by (updated_at, id) so a table with many rows still syncs in full.
    const rows = [];
    let cursorTime = since;
    let cursorId = '';
    for (;;) {
      const { results } = await env.DB.prepare(
        `SELECT * FROM ${table} WHERE ${owned.sql} AND (updated_at > ? OR (updated_at = ? AND id > ?))
         ORDER BY updated_at ASC, id ASC LIMIT ${SYNC_PAGE}`
      ).bind(...owned.binds, cursorTime, cursorTime, cursorId).all();
      const batch = results || [];
      rows.push(...batch);
      if (batch.length < SYNC_PAGE) break;
      const last = batch[batch.length - 1];
      cursorTime = last.updated_at;
      cursorId = last.id;
    }
    if (table === 'categories') {
      const { results: overrides } = await env.DB.prepare(
        'SELECT * FROM category_overrides WHERE user_id = ? AND updated_at >= ? ORDER BY updated_at ASC, category_id ASC'
      ).bind(userId, since).all();
      if (overrides && overrides.length) {
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const override of overrides) {
          let base = byId.get(override.category_id);
          if (!base) {
            base = await env.DB.prepare(
              'SELECT * FROM categories WHERE id = ? AND user_id IS NULL AND is_default = 1'
            ).bind(override.category_id).first();
          }
          if (!base) continue;
          byId.set(override.category_id, applyCategoryOverride(base, override));
        }
        rows.length = 0;
        rows.push(...byId.values());
      }
    }
    payload[table] = rows;
  }

  // Hard deletes from the tables above travel as tombstones for a short time.
  payload.deleted = [];
  let deletedTime = since;
  let deletedTable = '';
  let deletedId = '';
  for (;;) {
    const { results } = await env.DB.prepare(
      `SELECT table_name, row_id, deleted_at FROM deleted_rows
        WHERE user_id = ? AND (deleted_at > ? OR (deleted_at = ? AND (table_name > ? OR (table_name = ? AND row_id > ?))))
        ORDER BY deleted_at ASC, table_name ASC, row_id ASC LIMIT ${SYNC_PAGE}`
    ).bind(userId, deletedTime, deletedTime, deletedTable, deletedTable, deletedId).all();
    const batch = results || [];
    for (const row of batch) {
      payload.deleted.push({ table: row.table_name, id: row.row_id, deleted_at: Number(row.deleted_at) });
    }
    if (batch.length < SYNC_PAGE) break;
    const last = batch[batch.length - 1];
    deletedTime = last.deleted_at;
    deletedTable = last.table_name;
    deletedId = last.row_id;
  }
  payload.server_time = serverTime;
  return json({ data: payload });
}

/** Batch push of queued offline mutations: { changes: [{ table, op, data }] }. */
async function handleSyncPost(request, env, userId) {
  let body;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'Invalid JSON body', 'invalid_json');
  }
  const changes = Array.isArray(body?.changes) ? body.changes : [];
  if (changes.length > 500) return fail(413, 'Too many changes in one batch', 'too_large');

  // When a client sends its own goal ledger rows in this batch, do not let
  // the goals rule add a second copy of the same movement.
  const explicitGoalLedger = new Set(
    changes
      .filter((change) => String(change?.table || '').replace(/-/g, '_') === 'goal_details' && change?.op !== 'delete')
      .map((change) => change?.data?.goal_id)
      .filter(Boolean)
  );

  const applied = [];
  const rejected = [];
  for (const change of changes) {
    try {
      const table = String(change.table || '').replace(/-/g, '_');
      if (!TABLES[table]) throw Object.assign(new Error(`Unknown table "${table}"`), { status: 404 });
      const data = { ...(change.data || {}) };
      // The owner is never taken from the request body.
      data.user_id = userId;
      const now = nowMs();
      if (change.op === 'delete') {
        const id = data.id || change.id;
        if (!id) throw Object.assign(new Error('Missing id for delete'), { status: 422 });
        const existing = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
        if (existing && existing.user_id !== userId) {
          throw Object.assign(new Error('That record belongs to another account'), { status: 409 });
        }
        if (!existing) throw Object.assign(new Error('Record not found'), { status: 404 });
        await deleteRowPermanently(env, table, existing, userId, now);
        applied.push({ table, op: 'delete', id });
      } else {
        const previous = data.id
          ? await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(data.id).first()
          : null;
        if (previous && isGlobalDefaultCategory(table, previous)) {
          // A built-in category stays the same for every account; keep this
          // account's edit in its override row so it syncs to all devices.
          const saved = await saveCategoryOverride(env, previous, data, userId, now);
          applied.push({ table, op: 'upsert', id: saved.id });
        } else if (previous && previous.user_id !== userId) {
          throw Object.assign(new Error('That record belongs to another account'), { status: 409 });
        } else {
          try {
            const saved = await upsertRow(env, table, data, now, userId);
            await checkRules(env, table, saved, previous, userId, {
              explicitGoalLedger: explicitGoalLedger.has(saved.id),
            });
            applied.push({ table, op: 'upsert', id: saved.id });
          } catch (error) {
            if (error.code === 'external_ref_taken') {
              // Report the incoming id as applied: the client clears its outbox by
              // the id it sent, so returning the stored id would loop forever.
              applied.push({ table, op: 'upsert', id: error.incomingId, duplicate: true });
              continue;
            }
            throw error;
          }
        }
      }
    } catch (error) {
      rejected.push({ table: change?.table, op: change?.op, id: change?.data?.id || change?.id, error: error.message });
    }
  }
  return json({ data: { applied, rejected, server_time: nowMs() } },
    rejected.length ? 207 : 200);
}

function handleSync(request, env, url, auth) {
  if (request.method === 'GET') return handleSyncGet(env, url, auth.user.id);
  if (request.method === 'POST') return handleSyncPost(request, env, auth.user.id);
  return fail(405, 'Method not allowed', 'method_not_allowed');
}

/* --------------------------------- files --------------------------------- */

async function handleFiles(request, env, path, auth) {
  const bucket = env.BUCKET || env.FILES;
  if (!bucket) return fail(503, 'R2 bucket is not configured. Bind it as BUCKET.', 'no_storage');
  const userId = auth.user.id;
  const isAdmin = auth.user.role === 'admin';

  if (path === '/api/files/upload' && request.method === 'POST') {
    const contentType = request.headers.get('content-type') || '';
    let bytes;
    let name = 'attachment';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!file || typeof file === 'string') return fail(422, 'Missing "file" field', 'invalid_upload');
      if (file.size > MAX_FILE_BYTES) return fail(413, 'File is larger than 10 MB', 'too_large');
      bytes = await file.arrayBuffer();
      name = file.name || name;
    } else {
      bytes = await request.arrayBuffer();
      if (bytes.byteLength > MAX_FILE_BYTES) return fail(413, 'File is larger than 10 MB', 'too_large');
      name = new URL(request.url).searchParams.get('name') || name;
    }
    if (!bytes.byteLength) return fail(422, 'Empty upload', 'invalid_upload');

    // The type must be one we accept, and the bytes must agree with it.
    const declared = contentType.includes('multipart')
      ? ''
      : String(contentType).split(';')[0].trim().toLowerCase();
    const sniffed = sniffFileType(bytes);
    if (!sniffed) {
      return fail(415, 'Upload a PNG, JPEG, WebP image or a PDF file', 'unsupported_type');
    }
    if (declared && declared !== sniffed) {
      return fail(415, 'The file content does not match its type', 'type_mismatch');
    }
    if (!FILE_TYPES.has(sniffed)) return fail(415, 'Unsupported file type', 'unsupported_type');

    const safeName = name.replace(/[^\w.\-]/g, '_').replace(/\.[^.]*$/, '').slice(0, 60) || 'attachment';
    const storedName = `${safeName}.${FILE_EXTENSION[sniffed]}`;
    const key = `receipts/${userId}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${storedName}`;
    await bucket.put(key, bytes, {
      httpMetadata: { contentType: sniffed },
    });
    return json({ data: { key, name: storedName, size: bytes.byteLength, url: `/api/files/${key}` } }, 201);
  }

  if (path.startsWith('/api/files/') && request.method === 'GET') {
    const key = decodeURIComponent(path.slice('/api/files/'.length));
    if (!key) return fail(400, 'Missing file key', 'bad_request');
    if (!key.startsWith(`receipts/${userId}/`) && !isAdmin) {
      return fail(403, 'You cannot open this file', 'forbidden');
    }
    if (!key.startsWith('receipts/')) return fail(403, 'Only receipt files can be read', 'forbidden');
    const object = await bucket.get(key);
    if (!object) return fail(404, 'File not found', 'not_found');

    // A stored file is always a download. Old objects can hold any type, so read it here.
    let storedType = '';
    try {
      storedType = (await object.httpMetadata)?.contentType || '';
    } catch {
      storedType = '';
    }
    const type = FILE_TYPES.has(storedType) ? storedType : 'application/octet-stream';
    const headers = new Headers();
    headers.set('content-type', type);
    headers.set('content-disposition', `attachment; filename="${downloadName(key)}"`);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('content-security-policy', "default-src 'none'; sandbox");
    headers.set('cache-control', 'private, max-age=86400');
    headers.set('etag', object.httpEtag);
    return new Response(object.body, { headers });
  }

  if (path.startsWith('/api/files/') && request.method === 'DELETE') {
    const key = decodeURIComponent(path.slice('/api/files/'.length));
    if (!key) return fail(400, 'Missing file key', 'bad_request');
    if (!key.startsWith('receipts/')) {
      return fail(403, 'Only receipt files can be deleted', 'forbidden');
    }
    if (!key.startsWith(`receipts/${userId}/`) && !isAdmin) {
      return fail(403, 'You cannot delete this file', 'forbidden');
    }
    await bucket.delete(key);
    return json({ data: { key, deleted: true } });
  }
  return fail(405, 'Method not allowed', 'method_not_allowed');
}

/* --------------------------------- admin --------------------------------- */

async function adminOverview(env) {
  const [users, active, verified, tx, volume, recent] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS total FROM users WHERE deleted_at IS NULL').first(),
    env.DB.prepare('SELECT COUNT(*) AS total FROM users WHERE deleted_at IS NULL AND is_active = 1').first(),
    env.DB.prepare('SELECT COUNT(*) AS total FROM users WHERE deleted_at IS NULL AND email_verified = 1').first(),
    env.DB.prepare('SELECT COUNT(*) AS total FROM transactions WHERE deleted_at IS NULL').first(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount_minor ELSE 0 END), 0) AS income,
              COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_minor ELSE 0 END), 0) AS expense
         FROM transactions WHERE deleted_at IS NULL`
    ).first(),
    env.DB.prepare(
      `SELECT id, name, email, role, is_active, email_verified, avatar_url, google_sub, created_at, last_seen_at FROM users
        WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 5`
    ).all(),
  ]);
  return json({
    data: {
      total_users: Number(users?.total || 0),
      active_users: Number(active?.total || 0),
      verified_users: Number(verified?.total || 0),
      total_transactions: Number(tx?.total || 0),
      income_minor: Number(volume?.income || 0),
      expense_minor: Number(volume?.expense || 0),
      volume_minor: Number(volume?.income || 0) + Number(volume?.expense || 0),
      recent_signups: (recent?.results || []).map((row) => ({
        ...row,
        is_active: Number(row.is_active),
        email_verified: Number(row.email_verified || 0),
        created_at: Number(row.created_at),
      })),
    },
  });
}

async function adminUsers(env) {
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.role, u.is_active, u.email_verified, u.avatar_url, u.google_sub,
            u.currency, u.created_at, u.updated_at, u.last_seen_at,
            (SELECT COUNT(*) FROM wallets w WHERE w.user_id = u.id AND w.deleted_at IS NULL) AS wallet_count,
            (SELECT COUNT(*) FROM transactions t WHERE t.user_id = u.id AND t.deleted_at IS NULL) AS transaction_count,
            (SELECT COALESCE(SUM(amount_minor), 0) FROM transactions t
               WHERE t.user_id = u.id AND t.deleted_at IS NULL AND t.type = 'income') AS income_minor,
            (SELECT COALESCE(SUM(amount_minor), 0) FROM transactions t
               WHERE t.user_id = u.id AND t.deleted_at IS NULL AND t.type = 'expense') AS expense_minor,
            (SELECT COALESCE(SUM(w.opening_balance_minor), 0) FROM wallets w
               WHERE w.user_id = u.id AND w.deleted_at IS NULL) AS opening_minor,
            (SELECT MAX(updated_at) FROM transactions t
               WHERE t.user_id = u.id) AS last_activity_at
       FROM users u
      WHERE u.deleted_at IS NULL
      ORDER BY u.role = 'admin' DESC, u.created_at ASC`
  ).all();

  const rows = (results || []).map((row) => {
    const income = Number(row.income_minor || 0);
    const expense = Number(row.expense_minor || 0);
    const opening = Number(row.opening_minor || 0);
    return {
      ...row,
      is_active: Number(row.is_active),
      email_verified: Number(row.email_verified || 0),
      has_google: Boolean(row.google_sub),
      created_at: Number(row.created_at),
      wallet_count: Number(row.wallet_count || 0),
      transaction_count: Number(row.transaction_count || 0),
      income_minor: income,
      expense_minor: expense,
      opening_minor: opening,
      // Same rule as the app: every wallet opening balance, plus income, minus spending.
      balance_minor: opening + income - expense,
      last_activity_at: row.last_activity_at ? Number(row.last_activity_at) : null,
    };
  });
  return json({ data: rows });
}

async function adminLedger(env, userId) {
  const user = await env.DB.prepare(
    'SELECT id, name, email, role, is_active, email_verified, avatar_url, google_sub, currency, locale, created_at, updated_at, last_seen_at FROM users WHERE id = ? AND deleted_at IS NULL'
  ).bind(userId).first();
  if (!user) return fail(404, 'User not found', 'not_found');

  const read = async (table, extra = '') => {
    const sql = table === 'categories'
      ? `SELECT * FROM categories WHERE (user_id = ? OR (user_id IS NULL AND is_default = 1)) AND deleted_at IS NULL ORDER BY name ASC LIMIT 500`
      : `SELECT * FROM ${table} WHERE user_id = ? AND deleted_at IS NULL ${extra} LIMIT 1000`;
    const { results } = await env.DB.prepare(sql).bind(userId).all();
    return results || [];
  };

  const [wallets, categories, budgets, budgetDetails, goals, goalDetails, transactions] = await Promise.all([
    read('wallets', 'ORDER BY is_default DESC, name ASC'),
    read('categories'),
    read('budgets', 'ORDER BY year DESC, month DESC'),
    read('budget_details', 'ORDER BY year DESC, month DESC'),
    read('goals', 'ORDER BY name ASC'),
    read('goal_details', 'ORDER BY created_at DESC'),
    read('transactions', 'ORDER BY transaction_at DESC'),
  ]);

  // Totals come from SQL, not from the capped list above, so a busy account
  // still shows the real figures.
  const totals = await env.DB.prepare(
    `SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount_minor ELSE 0 END), 0) AS income,
            COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_minor ELSE 0 END), 0) AS expense,
            COUNT(*) AS entries
       FROM transactions WHERE user_id = ? AND deleted_at IS NULL`
  ).bind(userId).first();
  const movements = await env.DB.prepare(
    `SELECT wallet_id,
            COALESCE(SUM(CASE WHEN type = 'income' THEN amount_minor ELSE -amount_minor END), 0) AS movement
       FROM transactions WHERE user_id = ? AND deleted_at IS NULL GROUP BY wallet_id`
  ).bind(userId).all();
  const movementByWallet = new Map((movements.results || []).map((row) => [row.wallet_id, Number(row.movement || 0)]));

  const income = Number(totals?.income || 0);
  const expense = Number(totals?.expense || 0);
  const opening = wallets.reduce((sum, w) => sum + Number(w.opening_balance_minor || 0), 0);
  // The app shows opening + movement for each wallet; mirror that here.
  const walletRows = wallets.map((wallet) => ({
    ...wallet,
    movement_minor: movementByWallet.get(wallet.id) || 0,
    balance_minor: Number(wallet.opening_balance_minor || 0) + (movementByWallet.get(wallet.id) || 0),
  }));

  return json({
    data: {
      user: { ...user, is_active: Number(user.is_active) },
      summary: {
        income_minor: income,
        expense_minor: expense,
        net_minor: income - expense,
        balance_minor: opening + income - expense,
        opening_balance_minor: opening,
        transaction_count: Number(totals?.entries || 0),
      },
      wallets: walletRows,
      categories,
      budgets,
      budget_details: budgetDetails,
      goals,
      goal_details: goalDetails,
      transactions: transactions.map((row) => ({
        ...row,
        receipt_url: row.receipt_key ? `/api/files/${row.receipt_key}` : null,
      })),
    },
  });
}

/** Mail a fresh verification code to an unverified user. */
async function adminSendVerifyMail(env, targetId) {
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').bind(targetId).first();
  if (!target) return fail(404, 'User not found', 'not_found');
  if (Number(target.email_verified || 0)) return fail(409, 'This account is already verified', 'already_verified');

  let issued;
  try {
    issued = await issueOtp(env, { user: target, purpose: 'activate', force: true });
  } catch (error) {
    console.error('Admin verify mail failed', error?.message);
    return fail(502, 'The mail did not send. Check the mail setup.', 'mail_failed');
  }
  return json({ data: { sent: true, to: target.email, dev_fallback: Boolean(issued?.devFallback) } });
}

async function adminPatchUser(request, env, targetId, actingUser) {
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').bind(targetId).first();
  if (!target) return fail(404, 'User not found', 'not_found');

  let body;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'Invalid JSON body', 'invalid_json');
  }

  const nextRole = body?.role === undefined ? target.role : String(body.role);
  const nextActive = body?.is_active === undefined ? Number(target.is_active) : Number(body.is_active) ? 1 : 0;
  if (!['admin', 'user'].includes(nextRole)) return fail(422, 'Role must be admin or user', 'invalid_role');

  const losesAdmin = target.role === 'admin' && (nextRole !== 'admin' || nextActive === 0);
  if (losesAdmin) {
    const others = await env.DB.prepare(
      `SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND is_active = 1 AND deleted_at IS NULL AND id != ?`
    ).bind(targetId).first();
    if (Number(others?.total || 0) === 0) {
      return fail(409, 'You cannot remove the last active administrator', 'last_admin');
    }
  }

  const now = nowMs();
  let passwordHash = null;
  let sessionsCleared = false;
  if (body?.password !== undefined) {
    const password = String(body.password || '');
    if (password.length < 6) return fail(422, 'Use at least 6 characters for the password', 'weak_password');
    passwordHash = await hashPassword(password);
  }

  const nextVerified = body?.email_verified === undefined ? Number(target.email_verified || 0) : (Number(body.email_verified) ? 1 : 0);

  await env.DB.prepare('UPDATE users SET role = ?, is_active = ?, email_verified = ?, updated_at = ? WHERE id = ?')
    .bind(nextRole, nextActive, nextVerified, now, targetId).run();
  if (passwordHash) {
    await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(passwordHash, targetId).run();
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
    sessionsCleared = true;
  }
  if (nextActive === 0) {
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId).run();
  }

  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
  return json({ data: { user: publicUser(user), sessions_cleared: sessionsCleared, acted_by: actingUser.id } });
}

/* --------------------------- delete a whole user -------------------------- */

/** Every table that holds rows for one account, child rows first. */
const USER_ROW_TABLES = [
  'goal_details', 'goals',
  'budget_details', 'budgets',
  'transfers', 'transactions', 'recurring_transactions',
  'wallets', 'categories', 'settings', 'push_subscriptions', 'push_devices', 'notification_log',
];

async function activeAdminCount(env, exceptId) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND is_active = 1 AND deleted_at IS NULL AND id != ?"
  ).bind(exceptId).first();
  return Number(row?.total || 0);
}

/** Shared guard: an admin may not delete themselves or the last active admin. */
async function deletionBlocker(env, target, actingUser) {
  if (target.id === actingUser.id) {
    return fail(409, 'You cannot delete your own account', 'self_delete');
  }
  if (target.role === 'admin' && (await activeAdminCount(env, target.id)) === 0) {
    return fail(409, 'You cannot delete the last active administrator', 'last_admin');
  }
  return null;
}

/**
 * POST /api/admin/users/:id/delete-code
 * Step one of the two-step delete: mail a code to the admin's own address.
 * Nothing is removed in this step.
 */
async function adminDeleteCode(env, targetId, actingUser) {
  const target = await env.DB.prepare('SELECT id, name, email, role FROM users WHERE id = ? AND deleted_at IS NULL')
    .bind(targetId).first();
  if (!target) return fail(404, 'User not found', 'not_found');
  const blocked = await deletionBlocker(env, target, actingUser);
  if (blocked) return blocked;

  let issued;
  try {
    issued = await issueOtp(env, { user: actingUser, purpose: 'admin_delete_user' });
  } catch (error) {
    return fail(502, error.message || 'The code did not send', 'mail_failed');
  }
  if (!issued.ok) {
    return fail(429, `Wait ${issued.retryAfter} seconds before you ask for another code`, 'rate_limited');
  }
  return json({
    data: {
      sent: true,
      to: actingUser.email,
      target: { id: target.id, email: target.email, name: target.name },
      dev_fallback: Boolean(issued.devFallback),
      expires_in: 600,
      retry_after: issued.retryAfter,
    },
  });
}

/**
 * DELETE /api/admin/users/:id  body { code }
 * Step two: check the code, then remove the account with all of its rows,
 * sessions, codes and receipt files. The row is gone, not soft deleted.
 */
async function adminDeleteUser(request, env, targetId, actingUser) {
  const body = await readJson(request);
  const code = String(body?.code || '').trim();
  if (!/^\d{6}$/.test(code)) return fail(422, 'Enter the six-digit code from the mail', 'bad_code');

  const target = await env.DB.prepare('SELECT id, name, email, role FROM users WHERE id = ? AND deleted_at IS NULL')
    .bind(targetId).first();
  if (!target) return fail(404, 'User not found', 'not_found');
  const blocked = await deletionBlocker(env, target, actingUser);
  if (blocked) return blocked;

  const checked = await consumeOtp(env, { email: actingUser.email, purpose: 'admin_delete_user', code });
  if (!checked.ok) return fail(422, checked.message || 'That code is not correct', checked.reason || 'bad_code');

  const removed = await purgeUser(env, target);
  return json({
    data: {
      deleted: true,
      user: { id: target.id, email: target.email, name: target.name },
      removed,
      acted_by: actingUser.id,
    },
  });
}

/* ----------------------------- own account ------------------------------- */

/**
 * Remove one account and every row it owns. Used by the admin console and by
 * the owner through /api/account/delete. The rows are gone, not soft deleted.
 * Returns a count per table so the caller can say what left.
 */
async function purgeUser(env, target) {
  const email = String(target.email || '').toLowerCase();
  // Receipt files live in R2, outside the database, so collect the keys first.
  let receiptKeys = [];
  try {
    const { results } = await env.DB.prepare(
      'SELECT receipt_key FROM transactions WHERE user_id = ? AND receipt_key IS NOT NULL AND receipt_key != \'\''
    ).bind(target.id).all();
    receiptKeys = (results || []).map((row) => row.receipt_key).filter(Boolean);
  } catch { /* no receipts is fine */ }

  const statements = USER_ROW_TABLES.map((table) =>
    env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(target.id));
  statements.push(env.DB.prepare('DELETE FROM deleted_rows WHERE user_id = ?').bind(target.id));
  statements.push(env.DB.prepare('DELETE FROM otp_codes WHERE email = ? OR user_id = ?').bind(email, target.id));
  statements.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id));
  statements.push(env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(email));
  statements.push(env.DB.prepare('DELETE FROM users WHERE id = ?').bind(target.id));

  const results = await env.DB.batch(statements);
  const removed = {};
  USER_ROW_TABLES.forEach((table, index) => {
    removed[table] = Number(results?.[index]?.meta?.changes || 0);
  });
  removed.deleted_rows = Number(results?.[USER_ROW_TABLES.length]?.meta?.changes || 0);

  // Delete the whole R2 folder for this account, not only keys still in D1.
  let receiptsRemoved = 0;
  try {
    receiptsRemoved = await deleteUserReceipts(env, target.id, receiptKeys);
  } catch (error) {
    console.error('Account receipt cleanup failed:', error?.message || error);
  }
  return { ...removed, receipts: receiptsRemoved };
}

/**
 * POST /api/account/delete-code
 * Step one of "delete my account": mail a code to the signed-in address.
 * Nothing is removed in this step.
 */
async function accountDeleteCode(env, auth) {
  if (auth.user.role === 'admin' && (await activeAdminCount(env, auth.user.id)) === 0) {
    return fail(409, 'You are the last active administrator. Hand the role to another account first.', 'last_admin');
  }
  let issued;
  try {
    issued = await issueOtp(env, { user: auth.user, purpose: 'account_delete' });
  } catch (error) {
    return fail(502, error.message || 'The code did not send', 'mail_failed');
  }
  if (!issued.ok) {
    return fail(429, `Wait ${issued.retryAfter} seconds before you ask for another code`, 'rate_limited');
  }
  return json({
    data: {
      sent: true,
      to: auth.user.email,
      dev_fallback: Boolean(issued.devFallback),
      expires_in: 600,
      retry_after: issued.retryAfter,
    },
  });
}

/**
 * POST /api/account/delete  body { code }
 * Step two: check the mailed code, remove the account and its data, and clear
 * the session cookie so the browser lands on the sign-in screen.
 */
async function accountDelete(request, env, auth) {
  const body = await readJson(request);
  const code = String(body?.code || '').trim();
  if (!/^\d{6}$/.test(code)) return fail(422, 'Enter the six-digit code from the mail', 'bad_code');

  const target = auth.user;
  if (target.role === 'admin' && (await activeAdminCount(env, target.id)) === 0) {
    return fail(409, 'You are the last active administrator. Hand the role to another account first.', 'last_admin');
  }

  const checked = await consumeOtp(env, { email: target.email, purpose: 'account_delete', code });
  if (!checked.ok) return fail(422, checked.message || 'That code is not correct', checked.reason || 'bad_code');

  const removed = await purgeUser(env, target);
  const response = json({ data: { deleted: true, removed } });
  return withSessionCookie(request, response, '', 0);
}

/* ------------------------------ mail sending ------------------------------ */

/** GET /api/admin/mail — what the console shows on the mail panel. */
async function adminChangePassword(request, env, auth) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');
  const current = String(body?.current_password || '');
  const next = String(body?.new_password || '');
  if (next.length < MIN_PASSWORD) {
    return fail(422, `Use at least ${MIN_PASSWORD} characters for the new password`, 'weak_password');
  }
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL')
    .bind(auth.user.id).first();
  if (!user) return fail(404, 'User not found', 'not_found');
  if (!(await verifyPassword(current, user.password_hash))) {
    return fail(422, 'The current password is not correct', 'bad_password');
  }
  if (await verifyPassword(next, user.password_hash)) {
    return fail(422, 'The new password is the same as the old one', 'same_password');
  }
  await env.DB.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .bind(await hashPassword(next), nowMs(), user.id).run();
  return json({ data: { updated: true } });
}

async function adminMailStatus(request, env) {
  return json({ data: await mailStatus(env, redirectUriFor(request)) });
}

/**
 * POST /api/admin/mail/connect — start Google's consent flow.
 * The signed state tells the callback which admin asked, and expires in 15 min.
 */
async function adminMailConnect(request, env, auth) {
  if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) {
    return fail(409, 'GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be set on the project first', 'mail_not_configured');
  }
  const redirectUri = redirectUriFor(request);
  const state = await signJwt(env, {
    sub: auth.user.id,
    sid: auth.sessionId,
    kind: 'mail_connect',
    exp: Math.floor(Date.now() / 1000) + 900,
  });
  return json({ data: { url: consentUrl({ clientId: env.GMAIL_CLIENT_ID, redirectUri, state }), redirect_uri: redirectUri } });
}

/**
 * GET /api/admin/mail/callback — Google sends the browser back here.
 * Public on purpose: it answers with a redirect to /admin, not JSON, and the
 * signed state plus a fresh admin role check guard it.
 */
async function adminMailCallback(request, env) {
  const url = new URL(request.url);
  const back = (params) => Response.redirect(new URL(`/admin?${params}`, url.origin).toString(), 302);
  const denied = url.searchParams.get('error');
  if (denied) return back(`mail=cancelled&reason=${encodeURIComponent(denied)}`);

  const code = url.searchParams.get('code') || '';
  if (!code) return back('mail=error&reason=no_code');

  let state = null;
  try {
    state = await verifyJwt(env, url.searchParams.get('state') || '');
  } catch { /* invalid */ }
  if (!state || state.kind !== 'mail_connect' || !state.sub) return back('mail=error&reason=bad_state');

  const admin = await env.DB.prepare(
    "SELECT id, role, is_active FROM users WHERE id = ? AND deleted_at IS NULL"
  ).bind(state.sub).first();
  if (!admin || admin.role !== 'admin' || !Number(admin.is_active)) return back('mail=error&reason=not_admin');

  const session = await env.DB.prepare('SELECT id, user_id, expires_at FROM sessions WHERE id = ?')
    .bind(state.sid || '').first();
  if (!session || session.user_id !== state.sub || Number(session.expires_at) <= Date.now()) {
    return back('mail=error&reason=session_ended');
  }

  try {
    const granted = await exchangeCode(env, { code, redirectUri: redirectUriFor(request) });
    if (!granted.refreshToken) {
      throw new Error('Google returned no refresh token. Remove WalletPlanner from the Google account page, then connect again.');
    }
    await probeRefreshToken(env, granted.refreshToken);
    await saveMailCredential(env, {
      token: granted.refreshToken,
      accountEmail: granted.accountEmail,
      scopes: granted.scopes,
      by: admin.id,
    });
    return back('mail=connected');
  } catch (error) {
    await markMailBroken(env, error.message);
    return back(`mail=error&reason=${encodeURIComponent(error.message.slice(0, 160))}`);
  }
}

/** POST /api/admin/mail/test — send one mail to prove the token still works. */
async function adminMailTest(request, env, auth) {
  let body;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const to = String(body?.to || auth.user.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return fail(422, 'Enter a valid email address', 'invalid_email');

  const support = supportEmail(env);
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:520px">
    <h2 style="color:#078A6E;margin:0 0 8px">Mail sending works</h2>
    <p style="font-size:14px;line-height:1.6;color:#4B5651;margin:0 0 12px">
      This test came from the WalletPlanner admin console. Account activation and password reset codes travel the same path.
    </p>
    <p style="font-size:12px;color:#6C7873;margin:0">Sent as ${support} · ${new Date().toISOString()}</p>
  </div>`;

  try {
    const result = await sendMail(env, { to, subject: 'WalletPlanner mail test', html });
    return json({ data: { sent: true, to, message_id: result.id, from: result.from } });
  } catch (error) {
    return fail(502, error.message || 'Mail did not send', 'mail_failed');
  }
}

async function adminNotificationTimesSave(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (!body || !notificationTimesAreValid(body.times)) {
    return fail(422, 'Notification times must be a list of HH:MM values', 'invalid_notification_times');
  }
  const times = normalizeNotificationTimes(body.times, []);
  if (!times.length) return fail(422, 'Add at least one notification time', 'invalid_notification_times');
  const saved = await saveGlobalNotificationTimes(env, times, nowMs());
  return json({ data: saved });
}

/** POST /api/admin/notifications/test — one push to every registered channel. */
async function adminNotificationTest(env) {
  const result = await sendTestNotifications(env, nowMs());
  if (result.skipped) return fail(503, 'Push notifications are not configured', 'not_configured');
  return json({
    data: { sent: result.sent, web: result.web, android: result.android, failed: result.failed },
  });
}

async function handleAdmin(request, env, path, auth) {
  const method = request.method;
  if (path === '/api/admin/overview' && method === 'GET') return adminOverview(env);
  if (path === '/api/admin/notifications' && method === 'GET') {
    return json({ data: { times: await getGlobalNotificationTimes(env) } });
  }
  if (path === '/api/admin/notifications' && method === 'POST') return adminNotificationTimesSave(request, env);
  if (path === '/api/admin/notifications/test' && method === 'POST') return adminNotificationTest(env);
  if (path === '/api/admin/users' && method === 'GET') return adminUsers(env);
  if (path === '/api/admin/mail' && method === 'GET') return adminMailStatus(request, env);
  if (path === '/api/admin/mail/connect' && method === 'POST') return adminMailConnect(request, env, auth);
  if (path === '/api/admin/mail/test' && method === 'POST') return adminMailTest(request, env, auth);
  if (path === '/api/admin/password' && method === 'POST') return adminChangePassword(request, env, auth);
  if (path === '/api/admin/cleanup' && method === 'POST') return json({ data: await runAutoCleanup(env, { force: true }) });

  const ledgerMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/ledger$/);
  if (ledgerMatch && method === 'GET') return adminLedger(env, decodeURIComponent(ledgerMatch[1]));

  const deleteCodeMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/delete-code$/);
  if (deleteCodeMatch && method === 'POST') {
    return adminDeleteCode(env, decodeURIComponent(deleteCodeMatch[1]), auth.user);
  }

  const verifyMailMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/verify-mail$/);
  if (verifyMailMatch && method === 'POST') {
    return adminSendVerifyMail(env, decodeURIComponent(verifyMailMatch[1]));
  }

  const userMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (userMatch && method === 'PATCH') return adminPatchUser(request, env, decodeURIComponent(userMatch[1]), auth.user);
  if (userMatch && method === 'DELETE') return adminDeleteUser(request, env, decodeURIComponent(userMatch[1]), auth.user);

  return fail(404, 'Not found', 'not_found');
}

/* -------------------------------- routing -------------------------------- */

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;

  if (path === '/api/health') {
    return json({ status: 'ok', service: 'wallet-planner', time: nowMs() });
  }

  if (path === '/api/auth/config' && method === 'GET') return handleAuthConfig(env);
  if (path === '/api/auth/google-preview' && method === 'POST') return handleGooglePreview(request, env);
  if (path === '/api/auth/signup' && method === 'POST') return handleSignup(request, env);
  if (path === '/api/auth/verify-otp' && method === 'POST') return handleVerifyOtp(request, env);
  if (path === '/api/auth/resend-otp' && method === 'POST') return handleResendOtp(request, env);
  if (path === '/api/auth/login' && method === 'POST') return handleLogin(request, env);
  if (path === '/api/auth/forgot-password' && method === 'POST') return handleForgotPassword(request, env);
  if (path === '/api/auth/reset-password' && method === 'POST') return handleResetPassword(request, env);

  // Google redirects the browser here, so this runs before the JSON auth gate
  // and answers with a redirect. The signed state and an admin check guard it.
  if (path === '/api/admin/mail/callback' && method === 'GET') return adminMailCallback(request, env);

  const auth = await authenticate(request, env);

  if (path === '/api/auth/me' && method === 'GET') {
    return json({ data: { user: publicUser(auth.user), session_id: auth.sessionId } });
  }
  if (path === '/api/auth/google-photo' && method === 'POST') return handleGooglePhoto(request, env, auth);
  if (path === '/api/auth/heartbeat' && method === 'POST') {
    // Marks the signed-in user as active. The app calls this about once a minute.
    await env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(Date.now(), auth.user.id).run();
    return json({ data: { ok: true } });
  }
  if (path === '/api/auth/logout' && method === 'POST') return handleLogout(request, env, auth);
  if (path === '/api/account/delete-code' && method === 'POST') return accountDeleteCode(env, auth);
  if (path === '/api/account/delete' && method === 'POST') return accountDelete(request, env, auth);

  if (path.startsWith('/api/admin')) {
    if (auth.user.role !== 'admin') return fail(403, 'Administrators only', 'forbidden');
    return handleAdmin(request, env, path, auth);
  }

  if (path.startsWith('/api/files')) {
    return handleFiles(request, env, path, auth);
  }

  const userId = auth.user.id;

  if (path === '/api/summary' && method === 'GET') {
    const year = Number(url.searchParams.get('year')) || new Date().getUTCFullYear();
    const month = Number(url.searchParams.get('month')) || new Date().getUTCMonth() + 1;
    const income = Number(url.searchParams.get('income')) || 0;
    return json({ data: await monthlySummary(env, year, month, income, userId) });
  }

  if (path.startsWith('/api/notifications')) {
    const handled = await handleNotificationRoutes(request, env, path, auth);
    if (handled) return handled;
    return fail(404, 'Not found', 'not_found');
  }

  if (path === '/api/sync') return handleSync(request, env, url, auth);

  // ---- Generic CRUD for the eight ledger tables ----------------------------
  const match = path.match(/^\/api\/([a-z-]+)(?:\/([^/]+))?$/);
  if (!match) return fail(404, 'Not found', 'not_found');
  const table = match[1].replace(/-/g, '_') === 'recurring'
    ? 'recurring_transactions'
    : match[1].replace(/-/g, '_');
  const id = match[2] ? decodeURIComponent(match[2]) : null;
  const spec = TABLES[table];
  if (!spec) return fail(404, `Unknown resource "${match[1]}"`, 'not_found');

  if (method === 'GET' && !id) {
    if (['budgets', 'budget_details'].includes(table)) return budgetList(request, env, table, userId);
    return listRows(request, env, table, userId);
  }

  let body = null;
  if (method === 'POST' || method === 'PUT') {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return fail(413, 'Body too large', 'too_large');
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      return fail(400, 'Invalid JSON body', 'invalid_json');
    }
    if (id) body.id = id;
  }

  if (method === 'POST') {
    if (table !== 'wallets') body.is_default = 0;
    if (table === 'wallets' && Number(body.is_default) === 1) {
      await env.DB.prepare('UPDATE wallets SET is_default = 0, updated_at = ? WHERE is_default = 1 AND user_id = ?')
        .bind(nowMs(), userId).run();
    }
    body.created_at = nowMs();
    const saved = await upsertRow(env, table, body, nowMs(), userId);
    await checkRules(env, table, saved, null, userId);
    return json({ data: saved }, 201);
  }

  if (method === 'PUT' && id) {
    const previous = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
    if (!previous || !ownsRow(table, previous, userId)) return fail(404, 'Record not found', 'not_found');
    if (isGlobalDefaultCategory(table, previous)) {
      const saved = await saveCategoryOverride(env, previous, body || {}, userId, nowMs());
      return json({ data: saved });
    }
    const saved = await upsertRow(env, table, { ...previous, id, ...body }, nowMs(), userId);
    await checkRules(env, table, saved, previous, userId);
    return json({ data: saved });
  }

  if (method === 'DELETE' && id) {
    const previous = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
    if (!previous || !ownsRow(table, previous, userId)) return fail(404, 'Record not found', 'not_found');
    if (isGlobalDefaultCategory(table, previous)) {
      return fail(403, 'Built-in categories cannot be deleted', 'forbidden');
    }
    const now = nowMs();
    await deleteRowPermanently(env, table, previous, userId, now);
    return json({ data: { id, deleted_at: now } });
  }

  return fail(405, 'Method not allowed', 'method_not_allowed');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS) return hardenResponse(await env.ASSETS.fetch(request), url);
      return hardenResponse(new Response('Not found', { status: 404 }), url);
    }
    try {
      try {
        await runAutoCleanup(env);
      } catch (error) {
        console.error('Auto cleanup failed:', error?.message || error);
      }
      return hardenResponse(await handle(request, env, ctx), url);
    } catch (error) {
      const status = error && error.status ? error.status : 500;
      if (status === 500) console.error('WalletPlanner API error:', error && error.stack ? error.stack : error);
      const code = (error && error.code) || (status === 500 ? 'server_error' : 'bad_request');
      return hardenResponse(fail(status, status === 500 ? 'Something went wrong' : error.message, code), url);
    }
  },
};
