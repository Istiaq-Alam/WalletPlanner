/**
 * Automatic cleanup for D1 and R2.
 *
 * - Legacy soft-deleted rows become tombstones, then the rows leave D1.
 * - Receipt files with no live transaction leave R2 (after a 24 h grace).
 * - Old tombstones and expired login-attempt rows leave D1.
 * - OTP rows leave on use, on expiry, and on cleanup.
 *
 * The Worker runs this check on API requests. A timestamp in app_meta keeps
 * the full pass to once every six hours. It is safe to force at any time.
 */

import { cleanupOtps } from './otp.js';

export const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const ORPHAN_RECEIPT_MS = 24 * 60 * 60 * 1000;

const USER_TABLES = [
  'goal_details', 'goals',
  'budget_details', 'budgets',
  'transactions', 'recurring_transactions',
  'wallets', 'categories', 'settings',
];

const R2_DELETE_BATCH = 1000;

async function deleteReceiptKeys(bucket, keys) {
  let removed = 0;
  for (let index = 0; index < keys.length; index += R2_DELETE_BATCH) {
    const chunk = keys.slice(index, index + R2_DELETE_BATCH);
    await bucket.delete(chunk);
    removed += chunk.length;
  }
  return removed;
}

/** Delete every R2 receipt object under one account's prefix. */
export async function deleteUserReceipts(env, userId, extraKeys = []) {
  const bucket = env && (env.BUCKET || env.FILES);
  if (!bucket || !userId) return 0;
  const keys = new Set(extraKeys.filter(Boolean));
  let cursor;
  for (;;) {
    const listed = await bucket.list({ prefix: `receipts/${userId}/`, cursor, limit: 1000 });
    for (const object of listed.objects || []) keys.add(object.key);
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }
  if (!keys.size) return 0;
  return deleteReceiptKeys(bucket, [...keys]);
}

/** Delete one R2 object and ignore a missing file. */
export async function deleteReceiptObject(env, key) {
  const bucket = env && (env.BUCKET || env.FILES);
  if (!bucket || !key || String(key).startsWith('loc_')) return false;
  try {
    await bucket.delete(key);
    return true;
  } catch (error) {
    console.error('Receipt cleanup failed:', error?.message || error);
    return false;
  }
}

/** Remove R2 receipts that no live transaction points at. */
async function cleanupOrphanReceipts(env, now) {
  const bucket = env.BUCKET || env.FILES;
  if (!bucket) return 0;
  const { results } = await env.DB.prepare(
    "SELECT receipt_key FROM transactions WHERE receipt_key IS NOT NULL AND receipt_key != ''"
  ).all();
  const used = new Set((results || []).map((row) => row.receipt_key).filter(Boolean));
  const stale = [];
  let cursor;
  for (;;) {
    const listed = await bucket.list({ prefix: 'receipts/', cursor, limit: 1000 });
    for (const object of listed.objects || []) {
      if (used.has(object.key)) continue;
      const uploaded = object.uploaded ? new Date(object.uploaded).getTime() : 0;
      // A just-uploaded receipt can wait here until the transaction sync sends its key.
      if (uploaded && now - uploaded < ORPHAN_RECEIPT_MS) continue;
      stale.push(object.key);
    }
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }
  if (!stale.length) return 0;
  return deleteReceiptKeys(bucket, stale);
}

/** Delete old tombstones and expired login-attempt rows. */
async function cleanupExpiredRows(env, now) {
  const tombstoneCutoff = now - TOMBSTONE_TTL_MS;
  const loginCutoff = now - 15 * 60 * 1000;
  const results = await env.DB.batch([
    env.DB.prepare('DELETE FROM deleted_rows WHERE deleted_at < ?').bind(tombstoneCutoff),
    env.DB.prepare('DELETE FROM login_attempts WHERE window_start < ? AND (locked_until IS NULL OR locked_until <= ?)')
      .bind(loginCutoff, now),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
  ]);
  return {
    tombstones: Number(results?.[0]?.meta?.changes || 0),
    login_attempts: Number(results?.[1]?.meta?.changes || 0),
    sessions: Number(results?.[2]?.meta?.changes || 0),
  };
}

/**
 * Old releases soft-deleted rows and kept them. Move each one to a tombstone,
 * then remove the row itself. Receipts for those rows are removed from R2.
 */
async function cleanupLegacySoftDeletes(env, now) {
  const counts = {};
  const bucket = env.BUCKET || env.FILES;
  const removedReceipts = [];

  for (const table of USER_TABLES) {
    if (table === 'transactions' && bucket) {
      const { results } = await env.DB.prepare(
        "SELECT receipt_key FROM transactions WHERE deleted_at IS NOT NULL AND receipt_key IS NOT NULL AND receipt_key != ''"
      ).all();
      for (const row of results || []) removedReceipts.push(row.receipt_key);
    }
    const results = await env.DB.batch([
      env.DB.prepare(
        `INSERT OR REPLACE INTO deleted_rows (table_name, row_id, user_id, deleted_at)
         SELECT ?, id, user_id, ? FROM ${table} WHERE deleted_at IS NOT NULL AND user_id IS NOT NULL`
      ).bind(table, now),
      env.DB.prepare(`DELETE FROM ${table} WHERE deleted_at IS NOT NULL AND user_id IS NOT NULL`),
    ]);
    counts[table] = Number(results?.[1]?.meta?.changes || 0);
  }

  let receipts = 0;
  if (bucket && removedReceipts.length) {
    try {
      receipts = await deleteReceiptKeys(bucket, [...new Set(removedReceipts)]);
    } catch (error) {
      console.error('Soft-deleted receipt cleanup failed:', error?.message || error);
    }
  }
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  return { rows: total, receipts, by_table: counts };
}

async function runCleanup(env, now) {
  const otp = await cleanupOtps(env, now);
  const legacy = await cleanupLegacySoftDeletes(env, now);
  const expired = await cleanupExpiredRows(env, now);
  const orphans = await cleanupOrphanReceipts(env, now);
  return {
    otp,
    legacy,
    expired,
    orphan_receipts: orphans,
    cleaned_at: now,
  };
}

/**
 * Run the full cleanup when six hours have passed, or at once when forced.
 * Returns { skipped: true } while the last run is still fresh.
 */
export async function runAutoCleanup(env, { force = false, now = Date.now() } = {}) {
  if (!env?.DB) return { skipped: true, reason: 'no_database' };
  if (!force) {
    const row = await env.DB.prepare("SELECT value FROM app_meta WHERE key = 'last_cleanup_at'").first();
    const last = Number(row?.value || 0);
    if (last && now - last < CLEANUP_INTERVAL_MS) {
      return { skipped: true, last_cleanup_at: last };
    }
  }
  const result = await runCleanup(env, now);
  await env.DB.prepare(
    `INSERT INTO app_meta (key, value, updated_at) VALUES ('last_cleanup_at', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(String(now), now).run();
  return result;
}
