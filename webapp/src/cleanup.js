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
  'transactions', 'transfers', 'recurring_transactions',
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

/** Delete every R2 receipt object under one family's prefix. */
export async function deleteFamilyReceipts(env, familyId) {
  const bucket = env && (env.BUCKET || env.FILES);
  if (!bucket || !familyId) return 0;
  const keys = [];
  let cursor;
  for (;;) {
    const listed = await bucket.list({ prefix: `receipts/family/${familyId}/`, cursor, limit: 1000 });
    for (const object of listed.objects || []) keys.push(object.key);
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }
  if (!keys.length) return 0;
  return deleteReceiptKeys(bucket, keys);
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
  try {
    const familyReceipts = await env.DB.prepare(
      "SELECT receipt_key FROM family_transactions WHERE receipt_key IS NOT NULL AND receipt_key != ''"
    ).all();
    for (const row of familyReceipts.results || []) used.add(row.receipt_key);
  } catch { /* older schemas may not have family_transactions */ }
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
  // Temporary download exports are deleted after one day if never fetched.
  cursor = undefined;
  for (;;) {
    const listed = await bucket.list({ prefix: 'exports/', cursor, limit: 1000 });
    for (const object of listed.objects || []) {
      const uploaded = object.uploaded ? new Date(object.uploaded).getTime() : 0;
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

/** Delete rows whose parent goal, category or wallet is gone, with tombstones. */
async function removeOrphanRows(env, table, whereSql, now) {
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR REPLACE INTO deleted_rows (table_name, row_id, user_id, deleted_at)
       SELECT ?, id, user_id, ? FROM ${table} WHERE user_id IS NOT NULL AND (${whereSql})`
    ).bind(table, now),
    env.DB.prepare(`DELETE FROM ${table} WHERE (${whereSql})`),
  ]);
  return Number(results?.[1]?.meta?.changes || 0);
}

/** Remove child rows left behind after a parent was deleted in an older build. */
async function cleanupOrphanRows(env, now) {
  return {
    goal_details: await removeOrphanRows(
      env, 'goal_details',
      'NOT EXISTS (SELECT 1 FROM goals g WHERE g.id = goal_details.goal_id AND g.deleted_at IS NULL AND g.user_id = goal_details.user_id)',
      now,
    ),
    budget_details: await removeOrphanRows(
      env, 'budget_details',
      'NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = budget_details.category_id AND c.deleted_at IS NULL AND (c.user_id IS NULL OR c.user_id = budget_details.user_id))',
      now,
    ),
    recurring_transactions: await removeOrphanRows(
      env, 'recurring_transactions',
      'NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = recurring_transactions.category_id AND c.deleted_at IS NULL AND (c.user_id IS NULL OR c.user_id = recurring_transactions.user_id))',
      now,
    ),
    transfers: await removeOrphanRows(
      env, 'transfers',
      'NOT EXISTS (SELECT 1 FROM wallets wf WHERE wf.id = transfers.from_wallet_id AND wf.deleted_at IS NULL AND wf.user_id = transfers.user_id) OR NOT EXISTS (SELECT 1 FROM wallets wt WHERE wt.id = transfers.to_wallet_id AND wt.deleted_at IS NULL AND wt.user_id = transfers.user_id)',
      now,
    ),
  };
}

/** Clear wallet links that point at a wallet that no longer exists. */
async function cleanupDanglingLinks(env, now) {
  const links = {};
  for (const table of ['transactions', 'recurring_transactions', 'goals', 'goal_details']) {
    const result = await env.DB.prepare(
      `UPDATE ${table} SET wallet_id = NULL, updated_at = ?
       WHERE wallet_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM wallets w WHERE w.id = ${table}.wallet_id AND w.deleted_at IS NULL AND w.user_id = ${table}.user_id
       )`
    ).bind(now).run();
    links[table] = Number(result?.meta?.changes || 0);
  }
  if (typeof now === 'number') {
    try {
      const result = await env.DB.prepare(
        `UPDATE transactions SET recurrence_template_id = NULL, updated_at = ?
         WHERE recurrence_template_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM recurring_transactions r WHERE r.id = transactions.recurrence_template_id AND r.deleted_at IS NULL AND r.user_id = transactions.user_id
         )`
      ).bind(now).run();
      links.recurrence_templates = Number(result?.meta?.changes || 0);
    } catch { /* older schemas may not have recurrence_template_id */ }
    try {
      const result = await env.DB.prepare(
        `UPDATE family_members SET default_wallet_id = NULL, updated_at = ?
         WHERE default_wallet_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM wallets w WHERE w.id = family_members.default_wallet_id AND w.deleted_at IS NULL AND w.user_id = family_members.user_id
         )`
      ).bind(now).run();
      links.family_members = Number(result?.meta?.changes || 0);
    } catch { /* older schemas may not have family_members */ }
  }
  return links;
}

async function runCleanup(env, now) {
  const otp = await cleanupOtps(env, now);
  const legacy = await cleanupLegacySoftDeletes(env, now);
  const orphanRows = await cleanupOrphanRows(env, now);
  const dangling = await cleanupDanglingLinks(env, now);
  const expired = await cleanupExpiredRows(env, now);
  const orphans = await cleanupOrphanReceipts(env, now);
  return {
    otp,
    legacy,
    orphan_rows: orphanRows,
    dangling_links: dangling,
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
