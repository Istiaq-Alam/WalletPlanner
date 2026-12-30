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
import {
  issueOtp, consumeOtp, verifyGoogleIdToken, supportEmail, sendMail,
  sendMailReconnectNotice, checkMailHealth,
} from './otp.js';
import { hardenResponse } from './security.js';
import { runAutoCleanup, deleteReceiptObject, deleteUserReceipts, deleteFamilyReceipts } from './cleanup.js';
import { handleTripsRequest, handleTripWsConnection, runTripCron, canAccessTripReceipt, tripEntitlements } from './trips.js';
export { TripRoomDO } from './trip-room-do.js';
import {
  mailStatus,
  consentUrl,
  exchangeCode,
  probeRefreshToken,
  saveMailCredential,
  redirectUriFor,
  markMailBroken,
} from './mail.js';
import { handleWalletnerRequest } from './walletner.js';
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
      'recurrence_occurrence_date_millis', 'transaction_at', 'is_pending', 'external_ref', 'family_id', 'family_tx_id', 'family_kind',
      'created_at', 'updated_at', 'deleted_at'],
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
/** Temporary generated export files that the app downloads on Android/iOS. */
const EXPORT_TYPES = {
  'application/pdf': 'pdf',
  'text/csv': 'csv',
  'application/vnd.ms-excel': 'xls',
  'application/json': 'json',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'text/plain': 'txt',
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
      env.DB.prepare('UPDATE family_members SET default_wallet_id = NULL, updated_at = ? WHERE user_id = ? AND default_wallet_id = ?')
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
    case 'monthly_budget_minor':
    case 'allow_delegate_entry':
    case 'price_minor':
    case 'billing_days':
    case 'max_family_members':
    case 'is_active':
    case 'expires_at':
    case 'grace_until':
    case 'started_at':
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

  if (table === 'transactions' && row.external_ref) {
    const ref = String(row.external_ref);
    const clash = await env.DB.prepare(
      'SELECT id FROM transactions WHERE user_id = ? AND external_ref = ? AND id <> ?'
    ).bind(userId, ref, row.id).first();
    if (clash) {
      throw Object.assign(new Error('That reference was already synced'), {
        status: 409, code: 'external_ref_taken', existingId: clash.id, incomingId: row.id,
      });
    }
    // An SMS payment and a Metro top-up can arrive from a second device with a
    // different row id. Match them by direction, amount and timestamp.
    const isSms = ref.startsWith('sms:') && !ref.endsWith(':fee');
    const isMrtTopUp = ref.startsWith('mrt:topup-') && !ref.endsWith(':fee');
    if (!existing && (isSms || isMrtTopUp)) {
      const at = Number(row.transaction_at) || 0;
      const windowMs = isMrtTopUp ? 90 * 1000 : 5 * 60 * 1000;
      const { results: near = [] } = await env.DB.prepare(
        `SELECT * FROM transactions
          WHERE user_id = ? AND deleted_at IS NULL AND id <> ?
            AND type = ? AND amount_minor = ?
            AND transaction_at BETWEEN ? AND ?`
      ).bind(userId, row.id, row.type, row.amount_minor, at - windowMs, at + windowMs).all();
      const match = (near || []).find((item) => {
        if (row.wallet_id && item.wallet_id && row.wallet_id !== item.wallet_id) return false;
        const itemRef = String(item.external_ref || '');
        if (itemRef.startsWith('sms:') && itemRef !== ref) return false;
        if (!itemRef || itemRef.startsWith('mrt:topup-')) return true;
        return !itemRef.startsWith('sms:');
      });
      if (match) {
        if (!match.external_ref && isSms) {
          await env.DB.prepare(
            'UPDATE transactions SET external_ref = ?, updated_at = ? WHERE id = ? AND user_id = ?'
          ).bind(ref, now, match.id, userId).run();
        }
        throw Object.assign(new Error('That transaction was already synced'), {
          status: 409, code: 'external_ref_taken', existingId: match.id, incomingId: row.id,
        });
      }
    }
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

/* ------------------------------ WalletFamily ------------------------------ */

const FAMILY_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const FAMILY_INVITE_TTL_MS = 48 * 60 * 60 * 1000;
const FAMILY_WALLET_ONLY = new Set(['MRT']);
const FAMILY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function parseFamilyFeatures(value) {
  if (value && typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function familyEntitlementsFromRow(row, status, now) {
  const features = status === 'active' || status === 'grace' ? parseFamilyFeatures(row.features_json) : {};
  const active = status === 'active' || status === 'grace';
  const expires = row.expires_at === undefined || row.expires_at === null ? null : Number(row.expires_at);
  const graceUntil = row.grace_until !== undefined && row.grace_until !== null
    ? Number(row.grace_until)
    : (expires ? expires + FAMILY_GRACE_MS : null);
  return {
    user_id: row.user_id,
    plan_code: row.plan_code,
    plan_name_en: row.name_en || row.plan_code,
    plan_name_bn: row.name_bn || row.name_en || row.plan_code,
    status,
    effective_plan: active ? row.plan_code : 'free',
    features,
    max_family_members: active ? Number(row.max_family_members || 0) : 0,
    expires_at: expires,
    grace_until: graceUntil,
    billing_days: Number(row.billing_days || 30),
    writable: active && Boolean(features.wallet_family),
    plan_active: Number(row.plan_active ?? 1),
  };
}

/** Global admin switch: make every WalletPremium feature free for all users. */
async function freePremiumEnabled(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_meta WHERE key = 'free_premium_enabled'").first();
    return String(row?.value || '') === '1';
  } catch { return false; }
}

async function freePremiumEntitlements(env, userId) {
  let bundle = null;
  try {
    bundle = await env.DB.prepare("SELECT * FROM subscription_plans WHERE code = 'bundle'").first();
  } catch { /* fall back to defaults */ }
  const raw = parseFamilyFeatures(bundle?.features_json);
  const features = {
    wallet_family: true,
    wallet_trip: true,
    max_trips_per_month: Number(raw.max_trips_per_month || 2),
    family_members: Number(raw.family_members || 6),
    shared_transfers: true,
    family_insights: true,
    receipts: true,
    ...raw,
    wallet_family: true,
    wallet_trip: true,
    walletner_ai: true,
  };
  return {
    user_id: userId,
    plan_code: 'bundle',
    plan_name_en: bundle?.name_en || 'WalletPremium Bundle',
    plan_name_bn: bundle?.name_bn || 'WalletPremium Bundle',
    status: 'active',
    effective_plan: 'bundle',
    features,
    max_family_members: Math.max(6, Number(bundle?.max_family_members || 6)),
    expires_at: null,
    grace_until: null,
    billing_days: Number(bundle?.billing_days || 30),
    writable: true,
    plan_active: 1,
    free_premium: true,
  };
}

/** Effective plan for one account, including the 7-day grace window. */
async function getUserEntitlements(env, userId, now = nowMs()) {
  if (await freePremiumEnabled(env)) return freePremiumEntitlements(env, userId);
  const { results = [] } = await env.DB.prepare(
    `SELECT s.*, p.name_en, p.name_bn, p.billing_days, p.max_family_members, p.features_json,
            p.currency AS plan_currency, p.price_minor, p.is_active AS plan_active
       FROM user_subscriptions s
       JOIN subscription_plans p ON p.code = s.plan_code
      WHERE s.user_id = ?
      ORDER BY s.updated_at DESC, s.created_at DESC, s.id DESC
      LIMIT 20`
  ).bind(userId).all();

  let expiredRow = null;
  for (const row of results) {
    if (row.status === 'cancelled') continue;
    const expires = row.expires_at === undefined || row.expires_at === null ? null : Number(row.expires_at);
    const graceUntil = row.grace_until !== undefined && row.grace_until !== null
      ? Number(row.grace_until)
      : (expires ? expires + FAMILY_GRACE_MS : null);
    if (expires === null || now <= expires) {
      return familyEntitlementsFromRow(row, 'active', now);
    }
    if (graceUntil && now <= graceUntil) {
      return familyEntitlementsFromRow(row, 'grace', now);
    }
    if (!expiredRow) expiredRow = row;
  }
  if (expiredRow) {
    return {
      ...familyEntitlementsFromRow(expiredRow, 'expired', now),
      plan_code: expiredRow.plan_code,
      features: {},
      max_family_members: 0,
      writable: false,
    };
  }
  return {
    user_id: userId,
    plan_code: 'free',
    plan_name_en: 'Free',
    plan_name_bn: 'ফ্রি',
    status: 'active',
    effective_plan: 'free',
    features: {},
    max_family_members: 0,
    expires_at: null,
    grace_until: null,
    billing_days: 30,
    writable: false,
    plan_active: 1,
  };
}

async function userEntitlementsWithTrips(env, userId, now = nowMs()) {
  return tripEntitlements({ getEntitlements: getUserEntitlements, env, userId, now });
}

async function familyWriteState(env, family) {
  if (!family || family.deleted_at) return { writable: false, entitlements: null };
  const entitlements = await getUserEntitlements(env, family.owner_user_id);
  const writable = family.status === 'active' && Boolean(entitlements.writable);
  return { writable, entitlements };
}

function familyReadonlyError() {
  return Object.assign(new Error('This family is read-only. Renew WalletFamily to add new entries.'), {
    status: 403, code: 'family_readonly',
  });
}

async function getFamilyById(env, familyId) {
  if (!familyId) return null;
  return env.DB.prepare('SELECT * FROM families WHERE id = ? AND deleted_at IS NULL').bind(familyId).first();
}

async function getFamilyMember(env, familyId, userId) {
  if (!familyId || !userId) return null;
  const row = await env.DB.prepare(
    `SELECT fm.*, u.name AS user_name, u.avatar_url AS user_avatar_url, u.email AS user_email
       FROM family_members fm
       JOIN users u ON u.id = fm.user_id
      WHERE fm.family_id = ? AND fm.user_id = ? AND fm.deleted_at IS NULL`
  ).bind(familyId, userId).first();
  return row || null;
}

async function requireActiveFamilyMember(env, familyId, userId) {
  const member = await getFamilyMember(env, familyId, userId);
  if (!member || member.status !== 'active') {
    throw Object.assign(new Error('You are not an active member of this family'), { status: 403, code: 'not_family_member' });
  }
  return member;
}

function shapeFamilyMember(row, viewerId) {
  if (!row) return null;
  const { user_name: userName, user_avatar_url: avatarUrl, user_email: userEmail, ...rest } = row;
  return {
    ...rest,
    name: userName || '',
    avatar_url: avatarUrl || '',
    email: viewerId && row.user_id === viewerId ? (userEmail || '') : undefined,
    default_wallet_id: row.user_id === viewerId ? row.default_wallet_id : null,
    allow_delegate_entry: Number(row.allow_delegate_entry || 0) ? 1 : 0,
  };
}

/** Hide wallet IDs that belong to another member before a response leaves the Worker. */
function sanitizeFamilyTx(row, viewerId) {
  if (!row) return null;
  return {
    ...row,
    actor_wallet_id: row.actor_user_id === viewerId ? row.actor_wallet_id : null,
    counterparty_wallet_id: row.counterparty_user_id === viewerId ? row.counterparty_wallet_id : null,
  };
}

async function userBaseCurrency(env, userId) {
  try {
    const row = await env.DB.prepare(
      "SELECT currency FROM settings WHERE id = ? AND deleted_at IS NULL"
    ).bind(`set_${userId}`).first();
    if (row?.currency) return String(row.currency).toUpperCase();
  } catch { /* settings table is optional on older schemas */ }
  const user = await env.DB.prepare('SELECT currency FROM users WHERE id = ?').bind(userId).first();
  return String(user?.currency || 'BDT').toUpperCase();
}

function serverWalletCurrency(wallet, baseCurrency) {
  const type = String(wallet?.type || '').toLowerCase();
  const raw = String(wallet?.currency || '').trim().toUpperCase();
  if (raw === 'MRT') return raw;
  if ((type === 'bank' || type === 'card') && raw) return raw;
  return String(baseCurrency || 'BDT').toUpperCase();
}

async function validateFamilyWallet(env, family, userId, walletId) {
  if (!walletId) {
    throw Object.assign(new Error('Pick a default receiving wallet'), { status: 422, code: 'family_wallet_required' });
  }
  const wallet = await env.DB.prepare(
    'SELECT * FROM wallets WHERE id = ? AND user_id = ? AND deleted_at IS NULL'
  ).bind(walletId, userId).first();
  if (!wallet) {
    throw Object.assign(new Error('Pick one of your own wallets'), { status: 422, code: 'family_wallet_invalid' });
  }
  const base = await userBaseCurrency(env, userId);
  const currency = serverWalletCurrency(wallet, base);
  if (FAMILY_WALLET_ONLY.has(currency)) {
    throw Object.assign(new Error('Wallet-only currencies cannot be used for a family wallet'), {
      status: 422, code: 'family_wallet_only_currency',
    });
  }
  if (currency !== family.currency) {
    throw Object.assign(new Error(`Use a wallet in ${family.currency}`), {
      status: 422, code: 'family_currency_mismatch',
    });
  }
  return wallet;
}

async function pickFamilyWallet(env, family, userId) {
  const { results = [] } = await env.DB.prepare(
    'SELECT * FROM wallets WHERE user_id = ? AND deleted_at IS NULL ORDER BY is_default DESC, created_at ASC'
  ).bind(userId).all();
  if (!results.length) return null;
  const base = await userBaseCurrency(env, userId);
  for (const wallet of results) {
    const currency = serverWalletCurrency(wallet, base);
    if (FAMILY_WALLET_ONLY.has(currency)) continue;
    if (currency === family.currency) return wallet;
  }
  return null;
}

async function familyMemberDisplayName(env, familyId, userId) {
  const row = await env.DB.prepare(
    `SELECT fm.nickname, u.name, u.email
       FROM family_members fm
       JOIN users u ON u.id = fm.user_id
      WHERE fm.family_id = ? AND fm.user_id = ?`
  ).bind(familyId, userId).first();
  if (!row) return 'Member';
  return String(row.nickname || '').trim() || String(row.name || '').trim() || String(row.email || '').trim() || 'Member';
}

async function fetchFamilyMemberShape(env, familyId, userId, viewerId) {
  const row = await getFamilyMember(env, familyId, userId);
  return row ? shapeFamilyMember(row, viewerId) : null;
}

function newFamilyInviteCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let out = '';
  for (const byte of bytes) out += FAMILY_CODE_ALPHABET[byte % FAMILY_CODE_ALPHABET.length];
  return out;
}

function familyInviteHtml({ familyName, code, inviterName, expiresAt }) {
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
  const when = new Date(Number(expiresAt) || Date.now()).toUTCString();
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;background:#F6F8F7;padding:24px">
    <div style="background:#FFFFFF;border:1px solid #E8ECEA;border-radius:20px;padding:24px">
      <h1 style="color:#078A6E;font-size:22px;margin:0 0 8px">Join ${esc(familyName)} on WalletPlanner</h1>
      <p style="color:#64706B;font-size:14px;line-height:1.6;margin:0 0 16px">
        ${esc(inviterName)} invited you to a WalletFamily group. Open WalletPlanner, go to Family, and enter this join code:
      </p>
      <div style="background:#E7F6F2;color:#056B55;border-radius:14px;padding:16px;text-align:center;font-size:28px;font-weight:800;letter-spacing:8px;font-family:ui-monospace,Menlo,monospace">${esc(code)}</div>
      <p style="color:#64706B;font-size:13px;line-height:1.6;margin:16px 0 0">
        The code expires on ${esc(when)}. After you join, pick a personal wallet in the family currency to receive family transfers.
      </p>
    </div>
    <p style="color:#949E9A;font-size:12px;text-align:center;margin:16px 0 0">WalletFamily · WalletPlanner</p>
  </div>`;
}

/** Delta rows for a family member, paginated by transaction (updated_at, id). */
async function familySyncDelta(env, userId, familySince, familyIdCursor) {
  const serverTime = nowMs();
  const since = Number(familySince) || 0;
  const afterId = String(familyIdCursor || '');
  const { results: memberships = [] } = await env.DB.prepare(
    "SELECT family_id FROM family_members WHERE user_id = ? AND status = 'active' AND deleted_at IS NULL"
  ).bind(userId).all();
  const familyIds = memberships.map((row) => row.family_id).filter(Boolean);
  if (!familyIds.length) {
    return {
      family_ids: [], families: [], family_members: [], family_transactions: [],
      has_more: false, next_family_since: serverTime, next_family_id: '', server_family_time: serverTime,
    };
  }
  const placeholders = familyIds.map(() => '?').join(', ');

  const { results: families = [] } = await env.DB.prepare(
    `SELECT * FROM families WHERE id IN (${placeholders}) AND deleted_at IS NULL AND updated_at >= ?
     ORDER BY updated_at ASC, id ASC`
  ).bind(...familyIds, since).all();

  const { results: memberRows = [] } = await env.DB.prepare(
    `SELECT fm.*, u.name AS user_name, u.avatar_url AS user_avatar_url, u.email AS user_email
       FROM family_members fm
       JOIN users u ON u.id = fm.user_id
      WHERE fm.family_id IN (${placeholders}) AND fm.deleted_at IS NULL AND fm.updated_at >= ?
      ORDER BY fm.updated_at ASC, fm.id ASC`
  ).bind(...familyIds, since).all();
  const familyMembers = memberRows.map((row) => shapeFamilyMember(row, userId));
  const viewerRoles = new Map();
  for (const row of memberRows) {
    if (row.user_id === userId && row.status === 'active') viewerRoles.set(row.family_id, row.role);
  }
  const enrichedFamilies = [];
  for (const family of families) {
    const ownerEnt = await getUserEntitlements(env, family.owner_user_id);
    enrichedFamilies.push({
      ...family,
      role: viewerRoles.get(family.id) || 'member',
      can_write: family.status === 'active' && ownerEnt.writable ? 1 : 0,
      owner_entitlement_status: ownerEnt.status,
      owner_plan_code: ownerEnt.plan_code,
      owner_entitlement_expires_at: ownerEnt.expires_at ?? null,
      owner_entitlement_grace_until: ownerEnt.grace_until ?? null,
    });
  }

  const { results: txRows = [] } = await env.DB.prepare(
    `SELECT * FROM family_transactions
      WHERE family_id IN (${placeholders})
        AND (updated_at > ? OR (updated_at = ? AND id > ?))
      ORDER BY updated_at ASC, id ASC
      LIMIT 200`
  ).bind(...familyIds, since, since, afterId).all();
  const familyTransactions = txRows.map((row) => sanitizeFamilyTx(row, userId));
  const hasMore = txRows.length === 200;
  const last = txRows[txRows.length - 1] || null;
  return {
    family_ids: familyIds,
    families: enrichedFamilies,
    family_members: familyMembers,
    family_transactions: familyTransactions,
    has_more: hasMore,
    next_family_since: hasMore && last ? Number(last.updated_at) : serverTime,
    next_family_id: hasMore && last ? String(last.id) : '',
    server_family_time: serverTime,
  };
}

async function familyListPayload(env, userId) {
  const now = nowMs();
  await env.DB.prepare(
    "UPDATE family_invites SET status = 'expired', updated_at = ? WHERE status = 'pending' AND expires_at <= ?"
  ).bind(now, now).run();

  const { results: memberships = [] } = await env.DB.prepare(
    `SELECT fm.* FROM family_members fm
       JOIN families f ON f.id = fm.family_id
      WHERE fm.user_id = ? AND fm.status = 'active' AND fm.deleted_at IS NULL AND f.deleted_at IS NULL
      ORDER BY fm.joined_at ASC`
  ).bind(userId).all();

  const families = [];
  for (const membership of memberships) {
    const family = await getFamilyById(env, membership.family_id);
    if (!family) continue;
    const { results: memberRows = [] } = await env.DB.prepare(
      `SELECT fm.*, u.name AS user_name, u.avatar_url AS user_avatar_url, u.email AS user_email
         FROM family_members fm
         JOIN users u ON u.id = fm.user_id
        WHERE fm.family_id = ? AND fm.deleted_at IS NULL
        ORDER BY CASE fm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, fm.joined_at ASC`
    ).bind(family.id).all();
    const members = memberRows.map((row) => shapeFamilyMember(row, userId));
    let invites = [];
    if (membership.role === 'owner' || membership.role === 'admin') {
      const { results = [] } = await env.DB.prepare(
        `SELECT * FROM family_invites
          WHERE family_id = ? AND status = 'pending' AND expires_at > ?
          ORDER BY created_at DESC LIMIT 50`
      ).bind(family.id, now).all();
      invites = results;
    }
    const write = await familyWriteState(env, family);
    families.push({
      ...family,
      role: membership.role,
      can_write: write.writable ? 1 : 0,
      owner_entitlement_status: write.entitlements?.status || 'free',
      owner_plan_code: write.entitlements?.plan_code || 'free',
      owner_entitlement_expires_at: write.entitlements?.expires_at ?? null,
      owner_entitlement_grace_until: write.entitlements?.grace_until ?? null,
      members,
      invites,
    });
  }
  return { families, entitlements: await getUserEntitlements(env, userId, now) };
}

async function handleFamilyCreate(request, env, auth) {
  const ent = await getUserEntitlements(env, auth.user.id);
  if (!ent.writable) return fail(403, 'WalletFamily needs an active family plan.', 'plan_required');
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');

  const name = String(body.name || '').trim();
  if (name.length < 1 || name.length > 80) return fail(422, 'Enter a family name', 'invalid_family_name');
  const currency = String(body.currency || 'BDT').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || FAMILY_WALLET_ONLY.has(currency)) {
    return fail(422, 'Pick a valid family currency', 'invalid_family_currency');
  }
  const budget = body.monthly_budget_minor === undefined || body.monthly_budget_minor === null
    ? 0 : Number(body.monthly_budget_minor);
  if (!Number.isSafeInteger(budget) || budget < 0) {
    return fail(422, 'Family budget cannot be negative', 'invalid_family_budget');
  }

  const draftFamily = { id: '', currency };
  let wallet;
  if (body.default_wallet_id) {
    wallet = await validateFamilyWallet(env, draftFamily, auth.user.id, String(body.default_wallet_id));
  } else {
    wallet = await pickFamilyWallet(env, draftFamily, auth.user.id);
  }
  if (!wallet) {
    return fail(422, `Add a wallet in ${currency} before you create the family.`, 'family_wallet_required');
  }

  const now = nowMs();
  const familyId = newId('fam');
  const memberId = `fm_${familyId}_${auth.user.id}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO families (id, name, owner_user_id, currency, monthly_budget_minor, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
    ).bind(familyId, name, auth.user.id, currency, budget, now, now),
    env.DB.prepare(
      `INSERT INTO family_members (id, family_id, user_id, role, nickname, default_wallet_id, allow_delegate_entry,
                                   status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'owner', NULL, ?, 0, 'active', ?, ?, ?)`
    ).bind(memberId, familyId, auth.user.id, wallet.id, now, now, now),
  ]);
  const family = await getFamilyById(env, familyId);
  const member = await fetchFamilyMemberShape(env, familyId, auth.user.id, auth.user.id);
  return json({
    data: {
      family: {
        ...family,
        role: 'owner',
        can_write: 1,
        owner_entitlement_status: ent.status,
        owner_plan_code: ent.plan_code,
        members: [member],
        invites: [],
      },
      member,
    },
  }, 201);
}

async function handleFamilyDelete(env, auth, familyId) {
  const family = await getFamilyById(env, familyId);
  if (!family) return fail(404, 'Family not found', 'not_found');
  const caller = await getFamilyMember(env, familyId, auth.user.id);
  if (!caller || caller.status !== 'active' || caller.role !== 'owner') {
    return fail(403, 'Only the family owner can delete the family', 'forbidden');
  }
  const now = nowMs();
  // Hard delete the mirrored personal transactions too, with tombstones so
  // other devices drop their copies. Family delete must not leave rows in D1.
  const { results: mirrored = [] } = await env.DB.prepare(
    'SELECT * FROM transactions WHERE family_id = ?'
  ).bind(familyId).all();
  for (const row of mirrored || []) {
    if (!row?.id) continue;
    if (row.user_id) await deleteRowPermanently(env, 'transactions', row, row.user_id, now);
    else await env.DB.prepare('DELETE FROM transactions WHERE id = ?').bind(row.id).run();
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM family_transactions WHERE family_id = ?').bind(familyId),
    env.DB.prepare('DELETE FROM family_invites WHERE family_id = ?').bind(familyId),
    env.DB.prepare('DELETE FROM family_members WHERE family_id = ?').bind(familyId),
    env.DB.prepare('DELETE FROM families WHERE id = ?').bind(familyId),
  ]);
  try {
    await deleteFamilyReceipts(env, familyId);
  } catch (error) {
    console.error('Family receipt cleanup failed:', error?.message || error);
  }
  return json({ data: { deleted: true, id: familyId } });
}

async function handleFamilyInviteCreate(request, env, auth, familyId) {
  const family = await getFamilyById(env, familyId);
  if (!family) return fail(404, 'Family not found', 'not_found');
  const caller = await requireActiveFamilyMember(env, familyId, auth.user.id);
  if (caller.role !== 'owner' && caller.role !== 'admin') {
    return fail(403, 'Only the owner or an admin can invite members', 'forbidden');
  }
  const write = await familyWriteState(env, family);
  if (!write.writable) return familyReadonlyError();

  const body = (await readJson(request)) || {};
  const targetEmail = body.target_email ? String(body.target_email).trim().toLowerCase() : null;
  if (targetEmail && !EMAIL_RE.test(targetEmail)) {
    return fail(422, 'Enter a valid email address', 'invalid_email');
  }
  const maxMembers = Number(write.entitlements?.max_family_members || 0);
  const { results: activeMembers = [] } = await env.DB.prepare(
    "SELECT user_id FROM family_members WHERE family_id = ? AND status = 'active' AND deleted_at IS NULL"
  ).bind(familyId).all();
  const { results: pendingInvites = [] } = await env.DB.prepare(
    "SELECT id FROM family_invites WHERE family_id = ? AND status = 'pending' AND expires_at > ?"
  ).bind(familyId, nowMs()).all();
  if (maxMembers > 0 && activeMembers.length + pendingInvites.length >= maxMembers) {
    return fail(409, `This family has reached its ${maxMembers}-member limit.`, 'family_full');
  }
  if (targetEmail) {
    const existingUser = await userByEmail(env, targetEmail);
    if (existingUser && activeMembers.some((row) => row.user_id === existingUser.id)) {
      return fail(409, 'That person is already in this family.', 'already_member');
    }
  }

  let code = '';
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = newFamilyInviteCode();
    const clash = await env.DB.prepare('SELECT id FROM family_invites WHERE invite_code = ?').bind(candidate).first();
    if (!clash) { code = candidate; break; }
  }
  if (!code) return fail(503, 'Could not create a join code. Try again.', 'code_failed');

  const now = nowMs();
  const expiresAt = now + FAMILY_INVITE_TTL_MS;
  const inviteId = newId('finv');
  await env.DB.prepare(
    `INSERT INTO family_invites (id, family_id, invited_by_user_id, target_email, invite_code, status, expires_at,
                                 accepted_by_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?)`
  ).bind(inviteId, familyId, auth.user.id, targetEmail, code, expiresAt, now, now).run();

  let mailSent = false;
  let mailMessage = '';
  if (targetEmail) {
    const inviterName = await familyMemberDisplayName(env, familyId, auth.user.id);
    try {
      const when = new Date(expiresAt).toUTCString();
      const text = [
        `Hello,`,
        '',
        `${inviterName} invited you to join the WalletFamily group "${family.name}" on WalletPlanner.`,
        '',
        `Join code: ${code}`,
        `Code expires: ${when}`,
        '',
        'Open WalletPlanner, go to Family, tap Join, and enter this code.',
        'After you join, choose a personal wallet in the family currency to receive family transfers.',
        '',
        'If you were not expecting this invite, you can ignore this email.',
        '',
        'WalletFamily - WalletPlanner',
      ].join('\r\n');
      await sendMail(env, {
        to: targetEmail,
        subject: `Join ${family.name} on WalletPlanner`,
        html: familyInviteHtml({ familyName: family.name, code, inviterName, expiresAt }),
        text,
      });
      mailSent = true;
    } catch (error) {
      mailMessage = 'Invite saved, but the email did not send. Share the code instead.';
      console.warn('Family invite mail failed:', error?.message || error);
    }
  }
  const invite = await env.DB.prepare('SELECT * FROM family_invites WHERE id = ?').bind(inviteId).first();
  return json({ data: { invite, mail_sent: mailSent, mail_message: mailMessage } }, 201);
}

async function handleFamilyInviteRevoke(request, env, auth, familyId, inviteId) {
  const family = await getFamilyById(env, familyId);
  if (!family) return fail(404, 'Family not found', 'not_found');
  const caller = await requireActiveFamilyMember(env, familyId, auth.user.id);
  if (caller.role !== 'owner' && caller.role !== 'admin') {
    return fail(403, 'Only the owner or an admin can revoke invites', 'forbidden');
  }
  const invite = await env.DB.prepare(
    'SELECT * FROM family_invites WHERE id = ? AND family_id = ?'
  ).bind(inviteId, familyId).first();
  if (!invite) return fail(404, 'Invite not found', 'not_found');
  if (invite.status !== 'pending') return fail(409, 'This invite is no longer pending', 'invite_not_pending');
  const now = nowMs();
  await env.DB.prepare(
    "UPDATE family_invites SET status = 'revoked', updated_at = ? WHERE id = ? AND family_id = ?"
  ).bind(now, inviteId, familyId).run();
  return json({ data: { id: inviteId, status: 'revoked', updated_at: now } });
}

async function handleFamilyInviteAccept(request, env, auth) {
  const body = await readJson(request);
  if (!body) return fail(400, 'Invalid JSON body', 'invalid_json');
  const code = String(body.invite_code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) return fail(422, 'Enter the 6-character join code', 'invalid_invite_code');
  const invite = await env.DB.prepare('SELECT * FROM family_invites WHERE invite_code = ?').bind(code).first();
  if (!invite) return fail(404, 'That join code is not valid', 'invite_not_found');
  const now = nowMs();
  if (invite.status !== 'pending') return fail(409, 'That join code is no longer active', 'invite_not_pending');
  if (Number(invite.expires_at) <= now) {
    await env.DB.prepare("UPDATE family_invites SET status = 'expired', updated_at = ? WHERE id = ?")
      .bind(now, invite.id).run();
    return fail(410, 'That join code has expired', 'invite_expired');
  }
  if (invite.target_email && String(invite.target_email).toLowerCase() !== String(auth.user.email || '').toLowerCase()) {
    return fail(403, 'This invite is for another email address', 'invite_email_mismatch');
  }
  const family = await getFamilyById(env, invite.family_id);
  if (!family) return fail(404, 'Family not found', 'not_found');
  const write = await familyWriteState(env, family);
  if (!write.writable) return familyReadonlyError();

  const existing = await getFamilyMember(env, family.id, auth.user.id);
  if (existing && existing.status === 'active') {
    return fail(409, 'You are already a member of this family', 'already_member');
  }
  const maxMembers = Number(write.entitlements?.max_family_members || 0);
  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM family_members WHERE family_id = ? AND status = 'active' AND deleted_at IS NULL"
  ).bind(family.id).first();
  if (maxMembers > 0 && Number(countRow?.total || 0) >= maxMembers) {
    return fail(409, `This family has reached its ${maxMembers}-member limit.`, 'family_full');
  }

  const wallet = await validateFamilyWallet(env, family, auth.user.id, String(body.default_wallet_id || ''));
  const nickname = body.nickname ? String(body.nickname).trim().slice(0, 40) || null : null;
  const memberId = `fm_${family.id}_${auth.user.id}`;
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE family_invites SET status = 'accepted', accepted_by_user_id = ?, updated_at = ? WHERE id = ?"
    ).bind(auth.user.id, now, invite.id),
    env.DB.prepare(
      `INSERT INTO family_members (id, family_id, user_id, role, nickname, default_wallet_id, allow_delegate_entry,
                                   status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'member', ?, ?, 0, 'active', ?, ?, ?)
       ON CONFLICT(family_id, user_id) DO UPDATE SET
         role = 'member', nickname = excluded.nickname, default_wallet_id = excluded.default_wallet_id,
         status = 'active', joined_at = excluded.joined_at, updated_at = excluded.updated_at, deleted_at = NULL`
    ).bind(memberId, family.id, auth.user.id, nickname, wallet.id, now, now, now),
  ]);
  const member = await fetchFamilyMemberShape(env, family.id, auth.user.id, auth.user.id);
  return json({ data: { family: { ...family, role: 'member' }, member } });
}

async function handleFamilyMemberPatch(request, env, auth, familyId, memberUserId) {
  const family = await getFamilyById(env, familyId);
  if (!family) return fail(404, 'Family not found', 'not_found');
  const caller = await requireActiveFamilyMember(env, familyId, auth.user.id);
  const target = await getFamilyMember(env, familyId, memberUserId);
  if (!target || target.status !== 'active') return fail(404, 'Member not found', 'not_found');
  const body = (await readJson(request)) || {};
  const now = nowMs();
  const isSelf = memberUserId === auth.user.id;

  if (isSelf) {
    if (body.leave === true || body.status === 'left') {
      if (caller.role === 'owner') {
        return fail(409, 'The owner cannot leave the family while they own it.', 'owner_cannot_leave');
      }
      await env.DB.prepare(
        "UPDATE family_members SET status = 'left', updated_at = ? WHERE id = ?"
      ).bind(now, caller.id).run();
      return json({ data: { left: true, member: await fetchFamilyMemberShape(env, familyId, memberUserId, auth.user.id) } });
    }
    if (body.role !== undefined && body.role !== caller.role) {
      return fail(403, 'Only the owner can change roles', 'forbidden');
    }
    if (body.status !== undefined && body.status !== 'active') {
      return fail(403, 'Only the owner or an admin can remove a member', 'forbidden');
    }
    const updates = [];
    const binds = [];
    if (body.default_wallet_id !== undefined) {
      await validateFamilyWallet(env, family, auth.user.id, String(body.default_wallet_id || ''));
      updates.push('default_wallet_id = ?');
      binds.push(String(body.default_wallet_id));
    }
    if (body.nickname !== undefined) {
      const nickname = String(body.nickname || '').trim().slice(0, 40) || null;
      updates.push('nickname = ?');
      binds.push(nickname);
    }
    if (body.allow_delegate_entry !== undefined) {
      updates.push('allow_delegate_entry = ?');
      binds.push(Number(body.allow_delegate_entry) ? 1 : 0);
    }
    if (updates.length) {
      updates.push('updated_at = ?');
      binds.push(now, caller.id);
      await env.DB.prepare(`UPDATE family_members SET ${updates.join(', ')} WHERE id = ?`).bind(...binds).run();
    }
    return json({ data: { member: await fetchFamilyMemberShape(env, familyId, memberUserId, auth.user.id) } });
  }

  if (caller.role !== 'owner' && caller.role !== 'admin') {
    return fail(403, 'Only the owner or an admin can change another member', 'forbidden');
  }
  if (target.role === 'owner') {
    return fail(403, 'The family owner cannot be changed here', 'forbidden');
  }
  if (caller.role === 'admin' && target.role === 'admin' && body.status === 'removed') {
    return fail(403, 'Only the owner can remove another admin', 'forbidden');
  }
  if (body.default_wallet_id !== undefined || body.allow_delegate_entry !== undefined) {
    return fail(403, 'Members change their own wallet and delegate setting', 'forbidden');
  }
  const updates = [];
  const binds = [];
  if (body.role !== undefined) {
    if (caller.role !== 'owner') return fail(403, 'Only the owner can change roles', 'forbidden');
    if (!['admin', 'member'].includes(body.role)) return fail(422, 'Role must be admin or member', 'invalid_role');
    updates.push('role = ?');
    binds.push(body.role);
  }
  if (body.nickname !== undefined) {
    updates.push('nickname = ?');
    binds.push(String(body.nickname || '').trim().slice(0, 40) || null);
  }
  if (body.status !== undefined) {
    if (!['active', 'removed'].includes(body.status)) return fail(422, 'Unknown member status', 'invalid_status');
    if (body.status === 'removed') {
      updates.push("status = 'removed'");
    } else {
      updates.push('status = ?');
      binds.push('active');
    }
  }
  if (updates.length) {
    updates.push('updated_at = ?');
    binds.push(now, target.id);
    await env.DB.prepare(`UPDATE family_members SET ${updates.join(', ')} WHERE id = ?`).bind(...binds).run();
  }
  return json({ data: { member: await fetchFamilyMemberShape(env, familyId, memberUserId, auth.user.id) } });
}

async function validateFamilyCategory(env, userId, categoryId) {
  if (!categoryId) {
    throw Object.assign(new Error('Pick a category'), { status: 422, code: 'category_required' });
  }
  const category = await env.DB.prepare(
    `SELECT * FROM categories
      WHERE id = ? AND deleted_at IS NULL AND (user_id = ? OR (user_id IS NULL AND is_default = 1))`
  ).bind(categoryId, userId).first();
  if (!category) throw Object.assign(new Error('Unknown category'), { status: 422, code: 'category_invalid' });
  return category;
}

function validateFamilyReceiptKey(key, familyId, actorUserId) {
  if (key === undefined || key === null || key === '') return null;
  const value = String(key);
  if (value.startsWith(`receipts/family/${familyId}/`) || value.startsWith(`receipts/${actorUserId}/`)) return value;
  throw Object.assign(new Error('Invalid receipt for this family entry'), { status: 422, code: 'family_receipt_invalid' });
}

async function handleFamilyTransactionCreate(request, env, auth, familyId) {
  const family = await getFamilyById(env, familyId);
  if (!family) return fail(404, 'Family not found', 'not_found');
  const member = await requireActiveFamilyMember(env, familyId, auth.user.id);
  const write = await familyWriteState(env, family);
  if (!write.writable) return familyReadonlyError();
  let body;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'Invalid JSON body', 'invalid_json');
  }
  if (!body || typeof body !== 'object') return fail(400, 'Invalid JSON body', 'invalid_json');

  const clientRef = String(body.client_ref || '').trim().slice(0, 80) || crypto.randomUUID();
  const duplicate = await env.DB.prepare(
    'SELECT * FROM family_transactions WHERE family_id = ? AND client_ref = ?'
  ).bind(familyId, clientRef).first();
  if (duplicate) {
    return json({ data: { transaction: sanitizeFamilyTx(duplicate, auth.user.id), duplicate: true } });
  }

  const kind = String(body.kind || '').trim();
  if (!['income', 'expense', 'transfer'].includes(kind)) {
    return fail(422, 'Family entry kind must be income, expense or transfer', 'invalid_kind');
  }
  const amount = Number(body.amount_minor);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return fail(422, 'Amount must be greater than zero.', 'invalid_amount');
  }
  if (body.currency && String(body.currency).toUpperCase() !== family.currency) {
    return fail(422, `Family entries must use ${family.currency}`, 'family_currency_mismatch');
  }
  const transactionAt = Number(body.transaction_at) || nowMs();
  if (!Number.isFinite(transactionAt) || transactionAt <= 0) {
    return fail(422, 'Enter a valid date', 'invalid_date');
  }
  const note = body.note ? String(body.note).trim().slice(0, 500) || null : null;

  const txId = body.id ? String(body.id) : newId('ftx');
  if (!/^ftx_[A-Za-z0-9_]{6,50}$/.test(txId)) return fail(422, 'Invalid family entry id', 'invalid_id');
  const idExists = await env.DB.prepare('SELECT id, family_id FROM family_transactions WHERE id = ?').bind(txId).first();
  if (idExists) return fail(409, 'That family entry id already exists', 'id_taken');

  const actorUserId = body.actor_user_id ? String(body.actor_user_id) : auth.user.id;
  const delegated = actorUserId !== auth.user.id;
  let actorMember = member;
  if (delegated) {
    if (kind === 'transfer') return fail(422, 'Transfers are always made from your own wallet', 'delegate_transfer_invalid');
    if (member.role !== 'owner' && member.role !== 'admin') {
      return fail(403, 'Only the owner or an admin can log for another member', 'forbidden');
    }
    actorMember = await getFamilyMember(env, familyId, actorUserId);
    if (!actorMember || actorMember.status !== 'active') return fail(422, 'Unknown family member', 'actor_invalid');
    if (!Number(actorMember.allow_delegate_entry || 0)) {
      return fail(403, 'That member has not allowed delegate entries', 'delegate_not_allowed');
    }
  }

  let actorWallet;
  if (delegated) {
    if (!actorMember.default_wallet_id) {
      return fail(422, 'That member needs a default receiving wallet first', 'family_wallet_required');
    }
    actorWallet = await validateFamilyWallet(env, family, actorUserId, actorMember.default_wallet_id);
  } else {
    const walletId = body.actor_wallet_id || actorMember.default_wallet_id;
    if (!walletId) return fail(422, 'Pick a wallet in the family currency', 'family_wallet_required');
    actorWallet = await validateFamilyWallet(env, family, actorUserId, String(walletId));
  }

  let counterpartyMember = null;
  let counterpartyWallet = null;
  if (kind === 'transfer') {
    const counterpartyId = String(body.counterparty_user_id || '');
    if (!counterpartyId) return fail(422, 'Pick a family member to send to', 'counterparty_required');
    if (counterpartyId === actorUserId) return fail(422, 'Pick another family member', 'counterparty_self');
    counterpartyMember = await getFamilyMember(env, familyId, counterpartyId);
    if (!counterpartyMember || counterpartyMember.status !== 'active') {
      return fail(422, 'Unknown family member', 'counterparty_invalid');
    }
    if (!counterpartyMember.default_wallet_id) {
      return fail(422, 'That member needs a default receiving wallet first', 'family_wallet_required');
    }
    counterpartyWallet = await validateFamilyWallet(env, family, counterpartyId, counterpartyMember.default_wallet_id);
  }

  let category = null;
  if (kind !== 'transfer') {
    try {
      category = await validateFamilyCategory(env, actorUserId, body.category_id);
    } catch (error) {
      if (!delegated) throw error;
      category = await validateFamilyCategory(env, auth.user.id, body.category_id);
    }
  }
  const receiptKey = validateFamilyReceiptKey(body.receipt_key, familyId, actorUserId);

  const actorName = await familyMemberDisplayName(env, familyId, actorUserId);
  const counterpartyName = counterpartyMember
    ? await familyMemberDisplayName(env, familyId, counterpartyMember.user_id)
    : null;
  const now = nowMs();

  const statements = [
    env.DB.prepare(
      `INSERT INTO family_transactions
        (id, family_id, kind, amount_minor, currency, category_id, category_name_snapshot, note, receipt_key,
         transaction_at, created_by_user_id, actor_user_id, counterparty_user_id, actor_wallet_id, counterparty_wallet_id,
         actor_name_snapshot, counterparty_name_snapshot, status, client_ref, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, NULL)`
    ).bind(
      txId, familyId, kind, amount, family.currency,
      category ? category.id : null, category ? category.name : null,
      note, receiptKey, transactionAt, auth.user.id, actorUserId,
      counterpartyMember ? counterpartyMember.user_id : null,
      actorWallet.id, counterpartyWallet ? counterpartyWallet.id : null,
      actorName, counterpartyName, clientRef, now, now,
    ),
  ];
  const mirrorSql = `INSERT OR IGNORE INTO transactions
    (id, user_id, type, category_id, wallet_id, amount_minor, note, receipt_key, transaction_at, is_pending,
     external_ref, family_id, family_tx_id, family_kind, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, NULL)`;

  if (kind === 'transfer') {
    statements.push(
      env.DB.prepare(mirrorSql).bind(
        `mir_${txId}_a`, actorUserId, 'expense', 'cat_family_transfer_out', actorWallet.id, amount,
        note, receiptKey, transactionAt, `fam_out:${txId}`, familyId, txId, 'transfer_out', now, now,
      ),
      env.DB.prepare(mirrorSql).bind(
        `mir_${txId}_b`, counterpartyMember.user_id, 'income', 'cat_family_transfer_in', counterpartyWallet.id, amount,
        note, null, transactionAt, `fam_in:${txId}`, familyId, txId, 'transfer_in', now, now,
      ),
    );
  } else {
    statements.push(
      env.DB.prepare(mirrorSql).bind(
        `mir_${txId}_a`, actorUserId, kind, category.id, actorWallet.id, amount,
        note, receiptKey, transactionAt, `fam_tx:${txId}`, familyId, txId, kind, now, now,
      ),
    );
  }

  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (/UNIQUE|constraint/i.test(String(error?.message || ''))) {
      const raced = await env.DB.prepare(
        'SELECT * FROM family_transactions WHERE family_id = ? AND client_ref = ?'
      ).bind(familyId, clientRef).first();
      if (raced) return json({ data: { transaction: sanitizeFamilyTx(raced, auth.user.id), duplicate: true } });
      return fail(409, 'That family entry could not be saved because of a duplicate id', 'id_taken');
    }
    throw error;
  }
  const saved = await env.DB.prepare('SELECT * FROM family_transactions WHERE id = ?').bind(txId).first();
  return json({ data: { transaction: sanitizeFamilyTx(saved, auth.user.id), duplicate: false } }, 201);
}

async function handleFamilyTransactionPatch(request, env, auth, familyId, txId) {
  const family = await getFamilyById(env, familyId);
  if (!family) return fail(404, 'Family not found', 'not_found');
  const member = await requireActiveFamilyMember(env, familyId, auth.user.id);
  const tx = await env.DB.prepare(
    'SELECT * FROM family_transactions WHERE id = ? AND family_id = ? AND deleted_at IS NULL'
  ).bind(txId, familyId).first();
  if (!tx) return fail(404, 'Family entry not found', 'not_found');
  if (member.role !== 'owner' && member.role !== 'admin' && tx.created_by_user_id !== auth.user.id) {
    return fail(403, 'Only the creator, owner or admin can edit this entry', 'forbidden');
  }
  const write = await familyWriteState(env, family);
  if (!write.writable) return familyReadonlyError();

  let body;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'Invalid JSON body', 'invalid_json');
  }
  if (!body || typeof body !== 'object') return fail(400, 'Invalid JSON body', 'invalid_json');
  if (body.kind && body.kind !== tx.kind) {
    return fail(422, 'Delete this entry and add a new one to change its type', 'kind_immutable');
  }
  if (body.counterparty_user_id && body.counterparty_user_id !== tx.counterparty_user_id) {
    return fail(422, 'Delete and add a new transfer to change the recipient', 'counterparty_immutable');
  }

  const amount = body.amount_minor === undefined ? Number(tx.amount_minor) : Number(body.amount_minor);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return fail(422, 'Amount must be greater than zero.', 'invalid_amount');
  }
  const transactionAt = body.transaction_at === undefined ? Number(tx.transaction_at) : Number(body.transaction_at);
  if (!Number.isFinite(transactionAt) || transactionAt <= 0) {
    return fail(422, 'Enter a valid date', 'invalid_date');
  }
  const note = body.note === undefined ? tx.note : (String(body.note || '').trim().slice(0, 500) || null);
  const receiptKey = body.receipt_key === undefined
    ? tx.receipt_key
    : validateFamilyReceiptKey(body.receipt_key, familyId, tx.actor_user_id);

  let categoryId = tx.category_id;
  let categoryName = tx.category_name_snapshot;
  if (tx.kind !== 'transfer' && body.category_id !== undefined && body.category_id !== tx.category_id) {
    const category = await validateFamilyCategory(env, auth.user.id, body.category_id);
    categoryId = category.id;
    categoryName = category.name;
  }
  let actorWalletId = tx.actor_wallet_id;
  if (body.actor_wallet_id !== undefined && body.actor_wallet_id !== tx.actor_wallet_id) {
    const wallet = await validateFamilyWallet(env, family, tx.actor_user_id, String(body.actor_wallet_id || ''));
    actorWalletId = wallet.id;
  }
  const now = nowMs();

  const statements = [
    env.DB.prepare(
      `UPDATE family_transactions
          SET amount_minor = ?, category_id = ?, category_name_snapshot = ?, note = ?, receipt_key = ?,
              transaction_at = ?, actor_wallet_id = ?, updated_at = ?
        WHERE id = ? AND family_id = ? AND deleted_at IS NULL`
    ).bind(amount, categoryId, categoryName, note, receiptKey, transactionAt, actorWalletId, now, txId, familyId),
  ];
  if (tx.kind === 'transfer') {
    statements.push(
      env.DB.prepare(
        `UPDATE transactions
            SET amount_minor = ?, wallet_id = ?, note = ?, receipt_key = ?, transaction_at = ?, updated_at = ?
          WHERE family_tx_id = ? AND family_id = ? AND family_kind = 'transfer_out' AND deleted_at IS NULL`
      ).bind(amount, actorWalletId, note, receiptKey, transactionAt, now, txId, familyId),
      env.DB.prepare(
        `UPDATE transactions
            SET amount_minor = ?, note = ?, transaction_at = ?, updated_at = ?
          WHERE family_tx_id = ? AND family_id = ? AND family_kind = 'transfer_in' AND deleted_at IS NULL`
      ).bind(amount, note, transactionAt, now, txId, familyId),
    );
  } else {
    statements.push(
      env.DB.prepare(
        `UPDATE transactions
            SET amount_minor = ?, category_id = ?, wallet_id = ?, note = ?, receipt_key = ?, transaction_at = ?, updated_at = ?
          WHERE family_tx_id = ? AND family_id = ? AND family_kind IN ('income', 'expense') AND deleted_at IS NULL`
      ).bind(amount, categoryId, actorWalletId, note, receiptKey, transactionAt, now, txId, familyId),
    );
  }
  await env.DB.batch(statements);
  if (tx.receipt_key && tx.receipt_key !== receiptKey) {
    await deleteReceiptObject(env, tx.receipt_key);
  }
  const saved = await env.DB.prepare('SELECT * FROM family_transactions WHERE id = ?').bind(txId).first();
  return json({ data: { transaction: sanitizeFamilyTx(saved, auth.user.id) } });
}

async function handleFamilyTransactionDelete(request, env, auth, familyId, txId) {
  const family = await getFamilyById(env, familyId);
  if (!family) return fail(404, 'Family not found', 'not_found');
  const member = await requireActiveFamilyMember(env, familyId, auth.user.id);
  const tx = await env.DB.prepare(
    'SELECT * FROM family_transactions WHERE id = ? AND family_id = ? AND deleted_at IS NULL'
  ).bind(txId, familyId).first();
  if (!tx) return fail(404, 'Family entry not found', 'not_found');
  if (member.role !== 'owner' && member.role !== 'admin' && tx.created_by_user_id !== auth.user.id) {
    return fail(403, 'Only the creator, owner or admin can delete this entry', 'forbidden');
  }
  const write = await familyWriteState(env, family);
  if (!write.writable) return familyReadonlyError();

  let warning = null;
  if (tx.kind === 'transfer' && tx.counterparty_user_id && tx.counterparty_wallet_id) {
    const balance = await env.DB.prepare(
      `SELECT w.opening_balance_minor + COALESCE((
          SELECT SUM(CASE WHEN t.type = 'income' THEN t.amount_minor ELSE -t.amount_minor END)
            FROM transactions t
           WHERE t.wallet_id = w.id AND t.user_id = w.user_id AND t.deleted_at IS NULL
             AND NOT (t.family_tx_id = ? AND t.family_kind = 'transfer_in')
        ), 0) AS balance
         FROM wallets w
        WHERE w.id = ? AND w.user_id = ? AND w.deleted_at IS NULL`
    ).bind(tx.id, tx.counterparty_wallet_id, tx.counterparty_user_id).first();
    if (balance && Number(balance.balance) < 0) {
      warning = 'The receiver may have already spent this transfer. Their wallet balance is now below zero.';
    }
  }
  const now = nowMs();
  const { results: mirrored = [] } = await env.DB.prepare(
    'SELECT * FROM transactions WHERE family_tx_id = ? AND family_id = ?'
  ).bind(txId, familyId).all();
  await env.DB.prepare('DELETE FROM family_transactions WHERE id = ? AND family_id = ?').bind(txId, familyId).run();
  for (const row of mirrored || []) {
    if (row?.user_id) await deleteRowPermanently(env, 'transactions', row, row.user_id, now);
  }
  if (tx.receipt_key) await deleteReceiptObject(env, tx.receipt_key);
  return json({ data: { id: txId, deleted_at: now, deleted: true, warning } });
}

async function handleFamilyReassignWallet(request, env, auth, familyId, txId) {
  const family = await getFamilyById(env, familyId);
  if (!family) return fail(404, 'Family not found', 'not_found');
  await requireActiveFamilyMember(env, familyId, auth.user.id);
  const tx = await env.DB.prepare(
    'SELECT * FROM family_transactions WHERE id = ? AND family_id = ? AND deleted_at IS NULL'
  ).bind(txId, familyId).first();
  if (!tx) return fail(404, 'Family entry not found', 'not_found');
  if (tx.kind !== 'transfer' || tx.counterparty_user_id !== auth.user.id) {
    return fail(403, 'Only the receiving member can change this wallet', 'forbidden');
  }
  const body = (await readJson(request)) || {};
  const wallet = await validateFamilyWallet(env, family, auth.user.id, String(body.wallet_id || body.new_wallet_id || ''));
  const now = nowMs();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE transactions SET wallet_id = ?, updated_at = ?
        WHERE family_tx_id = ? AND family_id = ? AND user_id = ? AND family_kind = 'transfer_in' AND deleted_at IS NULL`
    ).bind(wallet.id, now, txId, familyId, auth.user.id),
    env.DB.prepare(
      'UPDATE family_transactions SET counterparty_wallet_id = ?, updated_at = ? WHERE id = ? AND family_id = ?'
    ).bind(wallet.id, now, txId, familyId),
  ]);
  const saved = await env.DB.prepare('SELECT * FROM family_transactions WHERE id = ?').bind(txId).first();
  return json({ data: { transaction: sanitizeFamilyTx(saved, auth.user.id), wallet_id: wallet.id } });
}

/* -------------------------- premium plans & orders ------------------------ */

function premiumPaymentConfig(env) {
  const bkash = String(env.PREMIUM_BKASH_NUMBER || '01765365101').trim();
  const nagad = String(env.PREMIUM_NAGAD_NUMBER || '').trim();
  const supportEmail = String(env.SUPPORT_EMAIL || '').trim();
  return {
    bkash_number: bkash,
    nagad_number: nagad,
    support_email: supportEmail,
    configured: Boolean(bkash || nagad),
  };
}

async function publicPlans(env) {
  const { results = [] } = await env.DB.prepare(
    'SELECT * FROM subscription_plans WHERE is_active = 1 ORDER BY price_minor ASC, code ASC'
  ).all();
  return results.map((row) => ({
    code: row.code,
    name_en: row.name_en,
    name_bn: row.name_bn,
    price_minor: Number(row.price_minor || 0),
    currency: row.currency || 'BDT',
    billing_days: Number(row.billing_days || 30),
    max_family_members: Number(row.max_family_members || 0),
    features_json: parseFamilyFeatures(row.features_json),
  }));
}

async function handlePlans(env, auth) {
  return json({
    data: {
      plans: await publicPlans(env),
      payment: premiumPaymentConfig(env),
      entitlements: await userEntitlementsWithTrips(env, auth.user.id),
    },
  });
}

async function handleSubscriptionOrders(request, env, auth) {
  const method = request.method;
  const userId = auth.user.id;
  if (method === 'GET') {
    const { results = [] } = await env.DB.prepare(
      `SELECT o.*, p.name_en, p.name_bn
         FROM subscription_orders o
         JOIN subscription_plans p ON p.code = o.plan_code
        WHERE o.user_id = ?
        ORDER BY o.created_at DESC LIMIT 25`
    ).bind(userId).all();
    return json({ data: { orders: results, payment: premiumPaymentConfig(env) } });
  }
  if (method !== 'POST') return fail(405, 'Method not allowed', 'method_not_allowed');
  const body = (await readJson(request)) || {};
  const planCode = String(body.plan_code || 'family').trim();
  const plan = await env.DB.prepare('SELECT * FROM subscription_plans WHERE code = ? AND is_active = 1')
    .bind(planCode).first();
  if (!plan || planCode === 'free') return fail(422, 'This plan cannot be purchased', 'invalid_plan');
  const priceMinor = Number(plan.price_minor || 0);
  if (!Number.isFinite(priceMinor) || priceMinor <= 0) {
    return fail(422, 'This plan has no price set', 'plan_not_purchasable');
  }
  const billingDays = Math.max(1, Number(plan.billing_days || 30));
  const requestedDays = body.duration_days === undefined ? billingDays : Number(body.duration_days);
  const months = Math.round(requestedDays / billingDays);
  if (!Number.isFinite(requestedDays) || months < 1 || months > 12) {
    return fail(422, 'Pick 1, 3 or 12 months', 'invalid_duration');
  }
  const durationDays = months * billingDays;
  const methodName = String(body.payment_method || '').trim().toLowerCase();
  if (!['bkash', 'nagad', 'bank'].includes(methodName)) {
    return fail(422, 'Pick a payment method', 'invalid_payment_method');
  }
  const senderNumber = String(body.sender_number || '').trim().slice(0, 80);
  const transactionId = String(body.transaction_id || '').trim().slice(0, 120);
  if (!senderNumber) return fail(422, 'Enter the sender number or account', 'sender_required');
  if (!transactionId) return fail(422, 'Enter the transaction ID', 'transaction_required');
  const amountMinor = priceMinor * months;
  const currency = plan.currency || 'BDT';
  const orderId = newId('ord');
  const now = nowMs();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE subscription_orders SET status = 'cancelled', updated_at = ?
        WHERE user_id = ? AND plan_code = ? AND status = 'pending'`
    ).bind(now, userId, planCode),
    env.DB.prepare(
      `INSERT INTO subscription_orders
        (id, user_id, plan_code, duration_days, amount_minor, currency, payment_method,
         sender_number, transaction_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).bind(
      orderId, userId, planCode, durationDays, amountMinor, currency, methodName,
      senderNumber, transactionId, now, now,
    ),
  ]);
  const order = await env.DB.prepare('SELECT * FROM subscription_orders WHERE id = ?').bind(orderId).first();
  return json({ data: { order, payment: premiumPaymentConfig(env) } }, 201);
}

async function handleFamilyRequest(request, env, path, auth) {
  const method = request.method;
  const userId = auth.user.id;

  if (path === '/api/entitlements' && method === 'GET') {
    return json({ data: await userEntitlementsWithTrips(env, userId) });
  }
  if (path === '/api/plans' && method === 'GET') return handlePlans(env, auth);
  if (path === '/api/subscription/orders') return handleSubscriptionOrders(request, env, auth);

  if (path === '/api/family' && method === 'GET') {
    return json({ data: await familyListPayload(env, userId) });
  }
  if (path === '/api/family' && method === 'POST') {
    return handleFamilyCreate(request, env, auth);
  }
  if (path === '/api/family/invites/accept' && method === 'POST') {
    return handleFamilyInviteAccept(request, env, auth);
  }

  let match = path.match(/^\/api\/family\/([^/]+)\/invites$/);
  if (match && method === 'POST') return handleFamilyInviteCreate(request, env, auth, decodeURIComponent(match[1]));
  match = path.match(/^\/api\/family\/([^/]+)\/invites\/([^/]+)$/);
  if (match && method === 'DELETE') {
    return handleFamilyInviteRevoke(request, env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }
  match = path.match(/^\/api\/family\/([^/]+)\/members\/([^/]+)$/);
  if (match && method === 'PATCH') {
    return handleFamilyMemberPatch(request, env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }
  match = path.match(/^\/api\/family\/([^/]+)\/transactions$/);
  if (match && method === 'POST') {
    return handleFamilyTransactionCreate(request, env, auth, decodeURIComponent(match[1]));
  }
  match = path.match(/^\/api\/family\/([^/]+)\/transactions\/([^/]+)\/reassign-wallet$/);
  if (match && method === 'POST') {
    return handleFamilyReassignWallet(request, env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }
  match = path.match(/^\/api\/family\/([^/]+)\/transactions\/([^/]+)$/);
  if (match && method === 'PATCH') {
    return handleFamilyTransactionPatch(request, env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }
  if (match && method === 'DELETE') {
    return handleFamilyTransactionDelete(request, env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }
  match = path.match(/^\/api\/family\/([^/]+)$/);
  if (match && method === 'DELETE') {
    return handleFamilyDelete(env, auth, decodeURIComponent(match[1]));
  }
  if (match && method === 'PATCH') {
    const familyId = decodeURIComponent(match[1]);
    const family = await getFamilyById(env, familyId);
    if (!family) return fail(404, 'Family not found', 'not_found');
    const member = await requireActiveFamilyMember(env, familyId, userId);
    if (member.role !== 'owner' && member.role !== 'admin') {
      return fail(403, 'Only the owner or an admin can edit the family', 'forbidden');
    }
    const write = await familyWriteState(env, family);
    if (!write.writable) return familyReadonlyError();
    const body = (await readJson(request)) || {};
    const name = body.name === undefined ? family.name : String(body.name || '').trim();
    if (!name || name.length > 80) return fail(422, 'Enter a family name', 'invalid_family_name');
    const budget = body.monthly_budget_minor === undefined
      ? Number(family.monthly_budget_minor || 0) : Number(body.monthly_budget_minor);
    if (!Number.isSafeInteger(budget) || budget < 0) {
      return fail(422, 'Family budget cannot be negative', 'invalid_family_budget');
    }
    const now = nowMs();
    await env.DB.prepare(
      'UPDATE families SET name = ?, monthly_budget_minor = ?, updated_at = ? WHERE id = ?'
    ).bind(name, budget, now, familyId).run();
    const saved = await getFamilyById(env, familyId);
    return json({ data: { family: saved } });
  }
  return fail(404, 'Not found', 'not_found');
}

/* --------------------------- admin subscriptions -------------------------- */

async function adminSubscriptionsList(env, queryUserId = null) {
  const plansQuery = env.DB.prepare('SELECT * FROM subscription_plans ORDER BY is_active DESC, code ASC');
  const subsSql = `SELECT s.*, u.name AS user_name, u.email AS user_email, p.name_en, p.name_bn,
                          p.max_family_members, p.features_json
                     FROM user_subscriptions s
                     JOIN users u ON u.id = s.user_id
                     JOIN subscription_plans p ON p.code = s.plan_code
                    ${queryUserId ? 'WHERE s.user_id = ?' : ''}
                    ORDER BY s.updated_at DESC LIMIT 500`;
  const ordersSql = `SELECT o.*, u.name AS user_name, u.email AS user_email, p.name_en, p.name_bn
                       FROM subscription_orders o
                       JOIN users u ON u.id = o.user_id
                       JOIN subscription_plans p ON p.code = o.plan_code
                      ${queryUserId ? 'WHERE o.user_id = ?' : ''}
                      ORDER BY o.created_at DESC LIMIT 300`;
  const [plansRes, subsRes, ordersRes] = await Promise.all([
    plansQuery.all(),
    queryUserId ? env.DB.prepare(subsSql).bind(queryUserId).all() : env.DB.prepare(subsSql).all(),
    queryUserId ? env.DB.prepare(ordersSql).bind(queryUserId).all() : env.DB.prepare(ordersSql).all(),
  ]);
  const plans = (plansRes.results || []).map((row) => ({
    ...row,
    features_json: parseFamilyFeatures(row.features_json),
    is_active: Number(row.is_active || 0),
  }));
  const now = nowMs();
  const subscriptions = (subsRes.results || []).map((row) => {
    let effective = 'expired';
    const expires = row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at);
    const grace = row.grace_until === null || row.grace_until === undefined
      ? (expires ? expires + FAMILY_GRACE_MS : null) : Number(row.grace_until);
    if (row.status !== 'cancelled') {
      if (expires === null || now <= expires) effective = 'active';
      else if (grace && now <= grace) effective = 'grace';
    }
    return { ...row, features_json: parseFamilyFeatures(row.features_json), effective_status: effective };
  });
  return { plans, subscriptions, orders: ordersRes.results || [] };
}

async function applySubscriptionGrant(env, { userId, planCode, durationDays, paymentRef = null, adminId = null }) {
  const now = nowMs();
  const existing = await env.DB.prepare(
    `SELECT * FROM user_subscriptions
      WHERE user_id = ? AND plan_code = ? AND status IN ('active', 'grace')
      ORDER BY updated_at DESC LIMIT 1`
  ).bind(userId, planCode).first();
  let subscriptionId;
  if (existing) {
    subscriptionId = existing.id;
    let expiresAt = null;
    if (existing.expires_at !== null && existing.expires_at !== undefined && durationDays > 0) {
      const base = Math.max(Number(existing.expires_at), now);
      expiresAt = base + Math.round(durationDays * 86400000);
    }
    const graceUntil = expiresAt ? expiresAt + FAMILY_GRACE_MS : null;
    await env.DB.prepare(
      `UPDATE user_subscriptions
          SET status = 'active', expires_at = ?, grace_until = ?, payment_ref = COALESCE(?, payment_ref), updated_at = ?
        WHERE id = ?`
    ).bind(expiresAt, graceUntil, paymentRef, now, existing.id).run();
  } else {
    subscriptionId = newId('sub');
    let expiresAt = null;
    if (durationDays > 0) expiresAt = now + Math.round(durationDays * 86400000);
    const graceUntil = expiresAt ? expiresAt + FAMILY_GRACE_MS : null;
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE user_subscriptions SET status = 'cancelled', updated_at = ?
          WHERE user_id = ? AND status IN ('active', 'grace')`
      ).bind(now, userId),
      env.DB.prepare(
        `INSERT INTO user_subscriptions
          (id, user_id, plan_code, status, started_at, expires_at, grace_until, payment_ref, granted_by_admin_id, created_at, updated_at)
         VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        subscriptionId, userId, planCode, now, expiresAt, graceUntil,
        paymentRef, adminId, now, now,
      ),
    ]);
  }
  const entitlements = await getUserEntitlements(env, userId, now);
  const subscription = await env.DB.prepare('SELECT * FROM user_subscriptions WHERE id = ?').bind(subscriptionId).first();
  return { subscription, entitlements };
}

async function adminSubscriptionOrderReview(request, env, auth, orderId) {
  const body = (await readJson(request)) || {};
  const action = String(body.action || '').trim().toLowerCase();
  if (!['approve', 'reject'].includes(action)) return fail(422, 'Pick approve or reject', 'invalid_action');
  const order = await env.DB.prepare('SELECT * FROM subscription_orders WHERE id = ?').bind(orderId).first();
  if (!order) return fail(404, 'Order not found', 'not_found');
  if (order.status !== 'pending') return fail(409, 'Order was already reviewed', 'order_reviewed');
  const now = nowMs();
  const note = body.admin_note ? String(body.admin_note).trim().slice(0, 300) : null;
  let entitlements = null;
  if (action === 'approve') {
    const plan = await env.DB.prepare('SELECT * FROM subscription_plans WHERE code = ?').bind(order.plan_code).first();
    if (!plan) return fail(422, 'Unknown subscription plan', 'invalid_plan');
    const granted = await applySubscriptionGrant(env, {
      userId: order.user_id, planCode: order.plan_code, durationDays: Number(order.duration_days || 0),
      paymentRef: order.transaction_id ? `order:${order.id}:${order.transaction_id}`.slice(0, 120) : order.id,
      adminId: auth.user.id,
    });
    entitlements = granted.entitlements;
  }
  await env.DB.prepare(
    `UPDATE subscription_orders
        SET status = ?, admin_note = ?, reviewed_by_admin_id = ?, reviewed_at = ?, updated_at = ?
      WHERE id = ?`
  ).bind(action === 'approve' ? 'approved' : 'rejected', note, auth.user.id, now, now, orderId).run();
  const saved = await env.DB.prepare('SELECT * FROM subscription_orders WHERE id = ?').bind(orderId).first();
  return json({ data: { order: saved, entitlements } });
}

async function adminDeleteSubscriptionOrder(env, orderId) {
  const order = await env.DB.prepare('SELECT * FROM subscription_orders WHERE id = ?').bind(orderId).first();
  if (!order) return fail(404, 'Order not found', 'not_found');
  await env.DB.prepare('DELETE FROM subscription_orders WHERE id = ?').bind(orderId).run();
  return json({ data: { deleted: true, id: orderId, user_id: order.user_id } });
}

async function adminGrantSubscription(request, env, auth) {
  let body;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'Invalid JSON body', 'invalid_json');
  }
  const userId = String(body?.user_id || '');
  const planCode = String(body?.plan_code || '').trim();
  if (!userId) return fail(422, 'Pick a user', 'user_required');
  if (!planCode) return fail(422, 'Pick a plan', 'plan_required');
  const target = await env.DB.prepare('SELECT id, name, email FROM users WHERE id = ? AND deleted_at IS NULL')
    .bind(userId).first();
  if (!target) return fail(404, 'User not found', 'not_found');
  const plan = await env.DB.prepare('SELECT * FROM subscription_plans WHERE code = ?').bind(planCode).first();
  if (!plan) return fail(422, 'Unknown subscription plan', 'invalid_plan');
  const now = nowMs();

  if (planCode === 'free' || body?.revoke === true) {
    await env.DB.prepare(
      `UPDATE user_subscriptions SET status = 'cancelled', updated_at = ?
        WHERE user_id = ? AND status IN ('active', 'grace')`
    ).bind(now, userId).run();
    return json({ data: { revoked: true, user_id: userId, entitlements: await getUserEntitlements(env, userId, now) } });
  }

  const durationDays = body?.duration_days === undefined ? 30 : Number(body.duration_days);
  if (!Number.isFinite(durationDays) || durationDays < 0) {
    return fail(422, 'Duration must be zero or more days', 'invalid_duration');
  }
  const paymentRef = body?.payment_ref ? String(body.payment_ref).slice(0, 120) : null;
  const { subscription, entitlements } = await applySubscriptionGrant(env, {
    userId, planCode, durationDays, paymentRef, adminId: auth.user.id,
  });
  return json({ data: { subscription, entitlements, user_id: userId } });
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
  const familySince = Number(url.searchParams.get('family_since')) || 0;
  const familyIdCursor = url.searchParams.get('family_id') || '';
  const family = await familySyncDelta(env, userId, familySince, familyIdCursor);
  payload.family_ids = family.family_ids || [];
  payload.families = family.families;
  payload.family_members = family.family_members;
  payload.family_transactions = family.family_transactions;
  payload.family_has_more = family.has_more;
  payload.next_family_since = family.next_family_since;
  payload.next_family_id = family.next_family_id;
  payload.server_family_time = family.server_family_time;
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
  // A row the server already has under another id must not come back through a
  // later update in the same batch under that duplicate id.
  const duplicateIds = new Set();
  for (const change of changes) {
    try {
      const table = String(change.table || '').replace(/-/g, '_');
      if (!TABLES[table]) throw Object.assign(new Error(`Unknown table "${table}"`), { status: 404 });
      const incomingId = String(change?.data?.id || change?.id || '');
      if (change.op !== 'delete' && duplicateIds.has(`${table}:${incomingId}`)) {
        applied.push({ table, op: 'upsert', id: incomingId, duplicate: true });
        continue;
      }
      const data = { ...(change.data || {}) };
      // Family entries are created and changed only through the family ledger.
      if (table === 'transactions'
        && (data.family_id || data.family_tx_id || data.family_kind || String(data.external_ref || '').startsWith('fam_'))) {
        throw Object.assign(new Error('Family entries change through the family ledger'), { status: 403, code: 'family_managed' });
      }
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
        if (table === 'transactions' && existing?.family_tx_id) {
          throw Object.assign(new Error('Family entries change through the family ledger'), { status: 403, code: 'family_managed' });
        }
        if (!existing) throw Object.assign(new Error('Record not found'), { status: 404 });
        await deleteRowPermanently(env, table, existing, userId, now);
        applied.push({ table, op: 'delete', id });
      } else {
        const previous = data.id
          ? await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(data.id).first()
          : null;
        if (table === 'transactions' && previous?.family_tx_id) {
          throw Object.assign(new Error('Family entries change through the family ledger'), { status: 403, code: 'family_managed' });
        }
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
            if (table === 'transactions' && previous?.receipt_key && saved?.receipt_key !== previous.receipt_key) {
              await deleteReceiptObject(env, previous.receipt_key);
            }
            applied.push({ table, op: 'upsert', id: saved.id });
          } catch (error) {
            if (error.code === 'external_ref_taken') {
              // Report the incoming id as applied: the client clears its outbox by
              // the id it sent, so returning the stored id would loop forever.
              if (error.incomingId) duplicateIds.add(`${table}:${error.incomingId}`);
              applied.push({
                table, op: 'upsert', id: error.incomingId,
                duplicate: true, existingId: error.existingId || null,
              });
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

async function canAccessFamilyReceipt(env, familyId, userId) {
  if (!familyId) return false;
  const row = await env.DB.prepare(
    `SELECT fm.id FROM family_members fm
       JOIN families f ON f.id = fm.family_id
      WHERE fm.family_id = ? AND fm.user_id = ? AND fm.status = 'active'
        AND fm.deleted_at IS NULL AND f.deleted_at IS NULL`
  ).bind(familyId, userId).first();
  return Boolean(row);
}

async function handleFiles(request, env, path, auth) {
  const bucket = env.BUCKET || env.FILES;
  if (!bucket) return fail(503, 'R2 bucket is not configured. Bind it as BUCKET.', 'no_storage');
  const userId = auth.user.id;
  const isAdmin = auth.user.role === 'admin';

  if (path === '/api/files/export' && request.method === 'POST') {
    const type = String(request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const ext = EXPORT_TYPES[type];
    if (!ext) return fail(415, 'Unsupported export file type', 'unsupported_type');
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength) return fail(422, 'Empty export', 'invalid_export');
    if (bytes.byteLength > MAX_FILE_BYTES) return fail(413, 'Export is larger than 10 MB', 'too_large');
    const rawName = String(new URL(request.url).searchParams.get('name') || `walletplanner-export.${ext}`);
    const safeName = rawName.replace(/[^\w.\-]/g, '_').replace(/^\.+/, '').slice(0, 80) || `walletplanner-export.${ext}`;
    const storedName = /\.[A-Za-z0-9]{2,5}$/.test(safeName) ? safeName : `${safeName}.${ext}`;
    const key = `exports/${userId}/${crypto.randomUUID()}-${storedName}`;
    await bucket.put(key, bytes, { httpMetadata: { contentType: type } });
    return json({ data: { key, name: storedName, size: bytes.byteLength, url: `/api/files-download?key=${encodeURIComponent(key)}` } }, 201);
  }

  if (path === '/api/files-download' && request.method === 'GET') {
    const key = new URL(request.url).searchParams.get('key') || '';
    if (!key) return fail(400, 'Missing file key', 'bad_request');
    if (!key.startsWith('receipts/') && !key.startsWith('trips/') && !key.startsWith('exports/')) {
      return fail(403, 'Only receipt files can be read', 'forbidden');
    }
    let allowed = key.startsWith(`receipts/${userId}/`) || key.startsWith(`exports/${userId}/`) || isAdmin;
    if (!allowed) {
      const familyMatch = key.match(/^receipts\/family\/([^/]+)\//);
      if (familyMatch) allowed = await canAccessFamilyReceipt(env, familyMatch[1], userId);
    }
    if (!allowed) {
      const tripMatch = key.match(/^trips\/([^/]+)\/(?:receipts|chat|reports)\//);
      if (tripMatch) allowed = await canAccessTripReceipt(env, tripMatch[1], userId);
    }
    if (!allowed) return fail(403, 'You cannot open this file', 'forbidden');
    const object = await bucket.get(key);
    if (!object) return fail(404, 'File not found', 'not_found');
    const bytes = await object.arrayBuffer();
    const headers = new Headers();
    // Octet-stream with a non-.pdf path makes the Android/iOS WebView save the
    // file and open the share sheet instead of sending it to a browser tab.
    headers.set('content-type', 'application/octet-stream');
    headers.set('content-disposition', `attachment; filename="${downloadName(key)}"`);
    headers.set('content-length', String(bytes.byteLength));
    headers.set('x-content-type-options', 'nosniff');
    headers.set('cache-control', 'no-store');
    if (key.startsWith('exports/')) {
      try { await bucket.delete(key); } catch { /* one-time file */ }
    }
    return new Response(bytes, { headers });
  }

  if (path === '/api/files/upload' && request.method === 'POST') {
    const uploadUrl = new URL(request.url);
    const familyId = uploadUrl.searchParams.get('family_id') || '';
    if (familyId && !(await canAccessFamilyReceipt(env, familyId, userId)) && !isAdmin) {
      return fail(403, 'You cannot upload a receipt for this family', 'forbidden');
    }
    const tripId = uploadUrl.searchParams.get('trip_id') || '';
    if (tripId && !(await canAccessTripReceipt(env, tripId, userId, { write: true })) && !isAdmin) {
      return fail(403, 'This trip is closed, or you cannot upload a file for it', 'trip_closed');
    }
    const tripKind = uploadUrl.searchParams.get('trip_kind') === 'chat' ? 'chat' : 'receipts';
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
      name = uploadUrl.searchParams.get('name') || name;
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
    const prefix = tripId
      ? `trips/${tripId}/${tripKind}/`
      : familyId ? `receipts/family/${familyId}/` : `receipts/${userId}/`;
    const key = `${prefix}${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${storedName}`;
    await bucket.put(key, bytes, {
      httpMetadata: { contentType: sniffed },
    });
    return json({ data: { key, name: storedName, size: bytes.byteLength, url: `/api/files/${key}` } }, 201);
  }

  if (path.startsWith('/api/files/') && request.method === 'GET') {
    const key = decodeURIComponent(path.slice('/api/files/'.length));
    if (!key) return fail(400, 'Missing file key', 'bad_request');
    if (!key.startsWith('receipts/') && !key.startsWith('trips/')) return fail(403, 'Only receipt files can be read', 'forbidden');
    let allowed = key.startsWith(`receipts/${userId}/`) || isAdmin;
    if (!allowed) {
      const familyMatch = key.match(/^receipts\/family\/([^/]+)\//);
      if (familyMatch) allowed = await canAccessFamilyReceipt(env, familyMatch[1], userId);
    }
    if (!allowed) {
      const tripMatch = key.match(/^trips\/([^/]+)\/(?:receipts|chat)\//);
      if (tripMatch) allowed = await canAccessTripReceipt(env, tripMatch[1], userId);
    }
    if (!allowed) {
      return fail(403, 'You cannot open this file', 'forbidden');
    }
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
    if (!key.startsWith('receipts/') && !key.startsWith('trips/')) {
      return fail(403, 'Only receipt files can be deleted', 'forbidden');
    }
    let allowed = key.startsWith(`receipts/${userId}/`) || isAdmin;
    if (!allowed) {
      const familyMatch = key.match(/^receipts\/family\/([^/]+)\//);
      if (familyMatch) allowed = await canAccessFamilyReceipt(env, familyMatch[1], userId);
    }
    if (!allowed) {
      const tripMatch = key.match(/^trips\/([^/]+)\/(?:receipts|chat)\//);
      if (tripMatch) allowed = await canAccessTripReceipt(env, tripMatch[1], userId);
    }
    if (!allowed) {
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
  'wallets', 'categories', 'settings', 'user_subscriptions',
  'push_subscriptions', 'push_devices', 'notification_log',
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

  // Family rows hold references to the account. Remove family data before the
  // user row so foreign keys stay valid and no orphaned family remains.
  const familyStatements = [];
  const { results: ownedFamilies = [] } = await env.DB.prepare(
    'SELECT id FROM families WHERE owner_user_id = ?'
  ).bind(target.id).all();
  for (const family of ownedFamilies) {
    familyStatements.push(
      env.DB.prepare('DELETE FROM family_transactions WHERE family_id = ?').bind(family.id),
      env.DB.prepare('DELETE FROM family_invites WHERE family_id = ?').bind(family.id),
      env.DB.prepare('DELETE FROM family_members WHERE family_id = ?').bind(family.id),
      env.DB.prepare('DELETE FROM families WHERE id = ?').bind(family.id),
    );
  }
  familyStatements.push(
    env.DB.prepare('DELETE FROM family_transactions WHERE actor_user_id = ? OR counterparty_user_id = ? OR created_by_user_id = ?')
      .bind(target.id, target.id, target.id),
    env.DB.prepare('DELETE FROM family_members WHERE user_id = ?').bind(target.id),
    env.DB.prepare('DELETE FROM family_invites WHERE invited_by_user_id = ? OR accepted_by_user_id = ? OR lower(target_email) = ?')
      .bind(target.id, target.id, email),
  );
  if (familyStatements.length) await env.DB.batch(familyStatements);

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
    // Tell the admin mailbox that the reconnect finished. This mail is sent
    // with the new token and never blocks the redirect.
    await sendMailReconnectNotice(env, { accountEmail: granted.accountEmail || '' });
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
    data: { sent: result.sent, web: result.web, android: result.android, ios: result.ios || 0, failed: result.failed },
  });
}

async function adminFreePremiumStatus(env) {
  let enabled = false;
  let updatedAt = 0;
  try {
    const row = await env.DB.prepare("SELECT value, updated_at FROM app_meta WHERE key = 'free_premium_enabled'").first();
    enabled = String(row?.value || '') === '1';
    updatedAt = Number(row?.updated_at || 0);
  } catch { /* table may not exist yet */ }
  return { enabled, updated_at: updatedAt };
}

async function adminFreePremiumSave(request, env) {
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const current = await adminFreePremiumStatus(env);
  const enabled = body?.enabled === undefined ? !current.enabled : Boolean(body.enabled);
  const now = nowMs();
  try {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER NOT NULL DEFAULT 0)').run();
    await env.DB.prepare(
      `INSERT INTO app_meta (key, value, updated_at) VALUES ('free_premium_enabled', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).bind(enabled ? '1' : '0', now).run();
  } catch (error) {
    return fail(500, error?.message || 'Could not save the premium mode', 'save_failed');
  }
  return json({ data: { enabled, updated_at: now } });
}

async function handleAdmin(request, env, path, auth) {
  const method = request.method;
  if (path === '/api/admin/overview' && method === 'GET') return adminOverview(env);
  if (path === '/api/admin/free-premium' && method === 'GET') return json({ data: await adminFreePremiumStatus(env) });
  if (path === '/api/admin/free-premium' && method === 'POST') return adminFreePremiumSave(request, env);
  if (path === '/api/admin/notifications' && method === 'GET') {
    return json({ data: { times: await getGlobalNotificationTimes(env) } });
  }
  if (path === '/api/admin/notifications' && method === 'POST') return adminNotificationTimesSave(request, env);
  if (path === '/api/admin/notifications/test' && method === 'POST') return adminNotificationTest(env);
  if (path === '/api/admin/users' && method === 'GET') return adminUsers(env);
  if (path === '/api/admin/subscriptions' && method === 'GET') {
    const queryUrl = new URL(request.url);
    const queryUserId = queryUrl.searchParams.get('user_id') || null;
    return json({ data: await adminSubscriptionsList(env, queryUserId) });
  }
  if (path === '/api/admin/subscriptions' && method === 'POST') return adminGrantSubscription(request, env, auth);
  if (path === '/api/admin/subscription-orders' && method === 'GET') {
    const queryUrl = new URL(request.url);
    const queryUserId = queryUrl.searchParams.get('user_id') || null;
    return json({ data: { orders: (await adminSubscriptionsList(env, queryUserId)).orders } });
  }
  const orderMatch = path.match(/^\/api\/admin\/subscription-orders\/([^/]+)$/);
  if (orderMatch && method === 'POST') {
    return adminSubscriptionOrderReview(request, env, auth, decodeURIComponent(orderMatch[1]));
  }
  if (orderMatch && method === 'DELETE') {
    return adminDeleteSubscriptionOrder(env, decodeURIComponent(orderMatch[1]));
  }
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

  // WebSocket handshakes cannot carry an Authorization header. Validate the
  // short-lived ticket from the query string instead of the normal auth gate.
  const tripWsMatch = path.match(/^\/api\/trips\/([^/]+)\/ws$/);
  if (tripWsMatch && method === 'GET') {
    return handleTripWsConnection(request, env, decodeURIComponent(tripWsMatch[1]), url);
  }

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

  if (path === '/api/trips' || path.startsWith('/api/trips/')
    || ((path === '/api/notifications' && method === 'GET')
      || (path === '/api/notifications/read' && method === 'POST'))) {
    return handleTripsRequest(request, env, path, auth, { getEntitlements: getUserEntitlements });
  }

  if (path.startsWith('/api/notifications')) {
    const handled = await handleNotificationRoutes(request, env, path, auth);
    if (handled) return handled;
    return fail(404, 'Not found', 'not_found');
  }

  if (path === '/api/walletner/quota' || path === '/api/walletner/chat' || path === '/api/walletner/alert-brief') {
    return handleWalletnerRequest(request, env, path, auth, { getEntitlements: getUserEntitlements });
  }

  if (path === '/api/entitlements' || path === '/api/plans' || path.startsWith('/api/family/') || path === '/api/family'
    || path === '/api/subscription/orders') {
    return handleFamilyRequest(request, env, path, auth);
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
  async scheduled(event, env, ctx) {
    try {
      await runTripCron(env);
    } catch (error) {
      console.error('Trip cron failed:', error?.message || error);
    }
    try {
      await checkMailHealth(env);
    } catch (error) {
      console.error('Mail health check failed:', error?.message || error);
    }
  },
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
