/**
 * WalletTrip backend: isolated group trips, ledger, chat REST fallback,
 * validity warnings/cleanup, receipts and hard delete.
 *
 * Personal wallets and transactions are never touched from this module.
 */

import { signJwt, verifyJwt } from './auth.js';
import { sendMail } from './otp.js';
import { sendChatPush } from './notifications.js';
import { buildTripReportPdfBase64 } from './trip-pdf.js';

const TRIP_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const TRIP_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TRIP_ARCHIVE_AFTER_MS = 24 * 60 * 60 * 1000;
const TRIP_DELETE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const TRIP_WALLET_ONLY = new Set(['MRT']);
const TRIP_REACTIONS = new Set(['love', 'haha', 'like', 'dislike', 'sad', 'angry']);
const TRIP_REACTION_EMOJI = { love: '❤️', haha: '😂', like: '👍', dislike: '👎', sad: '😢', angry: '😡' };
const TRIP_CURRENCIES = new Set(['BDT', 'INR', 'USD', 'EUR', 'GBP', 'SAR', 'AED', 'MYR', 'SGD', 'PKR', 'LKR', 'NPR']);
const TRIP_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_FOOTER = 'অবশিষ্ট টাকা চাহিয়া লজ্জা দিবেন না';
const R2_DELETE_BATCH = 1000;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const fail = (status, message, code = 'bad_request') => json({ error: { code, message } }, status);
const nowMs = () => Date.now();
const newId = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

async function readJson(request) {
  try {
    return (await request.json()) || {};
  } catch {
    return {};
  }
}

async function deleteTripReceipt(env, key) {
  const bucket = env && (env.BUCKET || env.FILES);
  if (!bucket || !key || String(key).startsWith('loc_')) return;
  try { await bucket.delete(key); } catch { /* ignore missing file */ }
}

/** Trip ledger entries may reuse a photo already attached to trip chat. */
function isTripReceiptKey(tripId, key) {
  const text = String(key || '');
  return Boolean(text && (
    text.startsWith(`trips/${tripId}/receipts/`)
    || text.startsWith(`trips/${tripId}/chat/`)
  ));
}

/** Delete a trip R2 photo only after no ledger entry or chat message uses it. */
async function releaseTripReceiptIfUnused(env, tripId, key) {
  if (!isTripReceiptKey(tripId, key)) return;
  const [txRef, msgRef] = await Promise.all([
    env.DB.prepare(
      'SELECT id FROM trip_transactions WHERE trip_id = ? AND receipt_key = ? AND deleted_at IS NULL LIMIT 1'
    ).bind(tripId, key).first().catch(() => null),
    env.DB.prepare(
      'SELECT id FROM trip_messages WHERE trip_id = ? AND receipt_key = ? LIMIT 1'
    ).bind(tripId, key).first().catch(() => null),
  ]);
  if (txRef || msgRef) return;
  await deleteTripReceipt(env, key);
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function newInviteCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((byte) => TRIP_CODE_ALPHABET[byte % TRIP_CODE_ALPHABET.length]).join('');
}

function periodKey(now = nowMs()) {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function isoDate(value) {
  const text = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

function dateMs(value) {
  const text = isoDate(value);
  if (!text) return NaN;
  const time = Date.parse(`${text}T23:59:59.999Z`);
  return Number.isFinite(time) ? time : NaN;
}

function featuresOf(row) {
  if (row && typeof row === 'object') return row;
  try {
    const parsed = JSON.parse(String(row || '{}'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Entitlements including the 7-day grace window and monthly trip quota. */
export async function tripEntitlements({ getEntitlements, env, userId, now = nowMs() }) {
  const ent = await getEntitlements(env, userId, now);
  const features = featuresOf(ent?.features || {});
  const active = ent?.status === 'active' || ent?.status === 'grace';
  const walletTrip = active && Boolean(features.wallet_trip);
  const maxTrips = walletTrip ? Math.max(1, Number(features.max_trips_per_month || 2)) : 0;
  const quotaRow = await env.DB.prepare(
    'SELECT COUNT(*) AS used FROM trip_quota_log WHERE user_id = ? AND period_key = ?'
  ).bind(userId, periodKey(now)).first();
  return {
    ...ent,
    features,
    trip_writable: walletTrip,
    max_trips_per_month: maxTrips,
    trips_used_this_month: Number(quotaRow?.used || 0),
    trips_remaining_this_month: walletTrip ? Math.max(maxTrips - Number(quotaRow?.used || 0), 0) : 0,
    family_writable: walletTrip ? Boolean(features.wallet_family) : Boolean(ent?.writable),
  };
}

function canCreateTrip(ent) {
  return Boolean(ent?.trip_writable) && Number(ent.trips_used_this_month || 0) < Number(ent.max_trips_per_month || 0);
}

async function getTrip(env, tripId) {
  if (!tripId) return null;
  return env.DB.prepare('SELECT * FROM trips WHERE id = ?').bind(tripId).first();
}

async function getTripMember(env, tripId, userId) {
  if (!tripId || !userId) return null;
  return env.DB.prepare(
    'SELECT * FROM trip_members WHERE trip_id = ? AND user_id = ? AND is_guest = 0'
  ).bind(tripId, userId).first();
}

async function requireTripMember(env, tripId, userId) {
  const member = await getTripMember(env, tripId, userId);
  if (!member) {
    throw Object.assign(new Error('You are not a member of this WalletTrip'), {
      status: 403, code: 'not_trip_member',
    });
  }
  return member;
}

function isManager(member) {
  return member?.role === 'head' || member?.role === 'co_admin';
}

function sanitizeMember(row, viewerId) {
  if (!row) return null;
  const own = row.user_id && row.user_id === viewerId;
  return {
    ...row,
    is_guest: Number(row.is_guest || 0),
    personal_cash_minor: own ? Number(row.personal_cash_minor || 0) : 0,
    personal_cash_private: own ? 1 : 0,
  };
}

function sanitizeTx(row) {
  return row ? { ...row, deleted_at: row.deleted_at ? Number(row.deleted_at) : null } : row;
}

/** Closed trips are read-only. Archived trips keep the closed state. */
function isTripClosed(trip, now = nowMs()) {
  if (!trip) return false;
  if (trip.status === 'chat_expired' || trip.archived_at) return true;
  const validUntil = Number(trip.valid_until || 0);
  return validUntil > 0 && validUntil <= now;
}

function closedTripFail() {
  return fail(410, 'This WalletTrip is closed. It is read-only now.', 'trip_closed');
}

async function tripRecipients(env, tripId) {
  const { results = [] } = await env.DB.prepare(
    `SELECT DISTINCT u.id, u.email, u.name
       FROM trip_members tm
       JOIN users u ON u.id = tm.user_id
      WHERE tm.trip_id = ? AND tm.is_guest = 0
        AND u.deleted_at IS NULL AND u.email IS NOT NULL AND u.email != ''`
  ).bind(tripId).all();
  return results;
}

async function loadTripReportData(env, trip) {
  const [membersRes, budgetsRes, txRes] = await Promise.all([
    env.DB.prepare('SELECT * FROM trip_members WHERE trip_id = ? ORDER BY joined_at ASC').bind(trip.id).all(),
    env.DB.prepare('SELECT * FROM trip_category_budgets WHERE trip_id = ? ORDER BY label ASC').bind(trip.id).all(),
    env.DB.prepare('SELECT * FROM trip_transactions WHERE trip_id = ? ORDER BY tx_at ASC').bind(trip.id).all(),
  ]);
  return {
    trip,
    members: membersRes.results || [],
    categoryBudgets: budgetsRes.results || [],
    transactions: (txRes.results || []).filter((row) => !row.deleted_at).map(sanitizeTx),
  };
}

async function tripPayload(env, trip, viewerId, viewerMember) {
  const [membersRes, budgetsRes, txRes, invitesRes, messagesRes] = await Promise.all([
    env.DB.prepare(
      'SELECT tm.*, u.avatar_url AS avatar_url, u.last_seen_at AS user_last_seen_at FROM trip_members tm LEFT JOIN users u ON u.id = tm.user_id WHERE tm.trip_id = ? ORDER BY tm.joined_at ASC'
    ).bind(trip.id).all(),
    env.DB.prepare('SELECT * FROM trip_category_budgets WHERE trip_id = ? ORDER BY label ASC').bind(trip.id).all(),
    env.DB.prepare('SELECT * FROM trip_transactions WHERE trip_id = ? ORDER BY tx_at DESC, created_at DESC LIMIT 2000').bind(trip.id).all(),
    isManager(viewerMember)
      ? env.DB.prepare(
        "SELECT * FROM trip_invites WHERE trip_id = ? AND status = 'active' AND expires_at > ? ORDER BY created_at DESC LIMIT 5"
      ).bind(trip.id, nowMs()).all()
      : Promise.resolve({ results: [] }),
    env.DB.prepare(
      'SELECT * FROM trip_messages WHERE trip_id = ? ORDER BY client_ts ASC, server_ts ASC, id ASC'
    ).bind(trip.id).all(),
  ]);
  const invites = invitesRes.results || [];
  return {
    // The app reads invites from the trip row, so keep them there as well.
    trip: {
      ...trip,
      can_manage: isManager(viewerMember) ? 1 : 0,
      my_role: viewerMember?.role || 'member',
      archived: trip.archived_at ? 1 : 0,
      closed: isTripClosed(trip) ? 1 : 0,
      invites,
    },
    members: (membersRes.results || []).map((row) => sanitizeMember(row, viewerId)),
    category_budgets: budgetsRes.results || [],
    transactions: (txRes.results || []).filter((row) => !row.deleted_at).map(sanitizeTx),
    messages: messagesRes.results || [],
    invites,
  };
}

async function tripListPayload({ env, userId, getEntitlements }) {
  const ent = await tripEntitlements({ getEntitlements, env, userId });
  const { results: memberships = [] } = await env.DB.prepare(
    'SELECT * FROM trip_members WHERE user_id = ? AND is_guest = 0'
  ).bind(userId).all();
  const tripIds = memberships.map((row) => row.trip_id);
  const trips = [];
  const members = [];
  const budgets = [];
  const transactions = [];
  const messages = [];
  for (const tripId of tripIds) {
    const trip = await getTrip(env, tripId);
    if (!trip) continue;
    const member = memberships.find((row) => row.trip_id === tripId);
    const payload = await tripPayload(env, trip, userId, member);
    trips.push(payload.trip);
    members.push(...payload.members);
    budgets.push(...payload.category_budgets);
    transactions.push(...payload.transactions);
    messages.push(...payload.messages);
  }
  const { results: tombstones = [] } = await env.DB.prepare(
    'SELECT trip_id, deleted_at FROM deleted_trips ORDER BY deleted_at DESC LIMIT 500'
  ).all();
  const { results: notifications = [] } = await env.DB.prepare(
    'SELECT * FROM trip_notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50'
  ).bind(userId).all();
  return {
    trips, members, category_budgets: budgets, transactions, messages,
    deleted_trips: tombstones,
    notifications,
    unread_notifications: notifications.filter((row) => !row.read_at).length,
    entitlements: ent,
    quota: {
      used: ent.trips_used_this_month,
      max: ent.max_trips_per_month,
      remaining: ent.trips_remaining_this_month,
      period: periodKey(),
    },
  };
}

async function insertNotification(env, { userId, tripId, kind, title, body, now }) {
  const id = newId('tnotif');
  await env.DB.prepare(
    `INSERT INTO trip_notifications (id, user_id, trip_id, kind, title, body, read_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
  ).bind(id, userId, tripId || null, kind, title, body, now).run();
  return id;
}

async function notifyTripMembers(env, trip, { kind, title, body, now, email = false }) {
  const recipients = await tripRecipients(env, trip.id);
  const userIds = recipients.length ? recipients.map((row) => row.id) : [trip.owner_user_id];
  for (const userId of userIds) {
    await insertNotification(env, { userId, tripId: trip.id, kind, title, body, now });
  }
  if (!email) return recipients.length || 1;
  for (const recipient of recipients) {
    if (!recipient.email) continue;
    try {
      const subjectLine = `${title} — ${trip.name}`;
      const text = [
        `Hello ${recipient.name || recipient.email},`,
        '',
        title,
        '',
        body,
        '',
        'Open WalletPlanner, go to WalletTrip, to view or export your PDF or Excel report.',
        '',
        'WalletPlanner - WalletTrip',
      ].join('\r\n');
      await sendMail(env, {
        to: recipient.email,
        subject: subjectLine,
        html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:20px">
          <h2 style="color:#078A6E">${esc(title)}</h2>
          <p style="color:#334155;line-height:1.5">${esc(body)}</p>
          <p style="color:#64748b;font-size:13px">Open WalletPlanner → WalletTrip to view or export your PDF or Excel report.</p>
        </div>`,
        text,
      });
    } catch (error) {
      console.warn('Trip alert mail failed:', error?.message || error);
    }
  }
  return recipients.length || 1;
}

/**
 * Email the PDF trip report once to every registered member. Delivery rows
 * stop a retry after a temporary mail failure from emailing the same member
 * twice. Returns ok=false while any member still waits for the report.
 */
async function sendTripReportEmails(env, trip, now) {
  const recipients = await tripRecipients(env, trip.id);
  const deliveredRes = await env.DB.prepare(
    'SELECT user_id FROM trip_report_deliveries WHERE trip_id = ?'
  ).bind(trip.id).all().catch(() => ({ results: [] }));
  const delivered = new Set((deliveredRes.results || []).map((row) => row.user_id));
  const pending = recipients.filter((row) => !delivered.has(row.id));
  const firstMail = !trip.report_mailed_at;

  if (!pending.length) {
    if (firstMail) {
      await env.DB.prepare(
        'UPDATE trips SET report_mailed_at = COALESCE(report_mailed_at, ?), updated_at = ? WHERE id = ?'
      ).bind(now, now, trip.id).run();
    }
    return { ok: true, sent: 0, failed: 0, total: recipients.length };
  }

  const reportData = await loadTripReportData(env, trip);
  const pdf = buildTripReportPdfBase64(reportData);
  const appUrl = String(env.APP_URL || 'https://walletplanner.pages.dev').replace(/\/+$/, '');
  let sent = 0;
  let failed = 0;
  for (const recipient of pending) {
    if (!recipient.email) continue;
    try {
      const subject = `Your WalletTrip report is ready — ${trip.name}`;
      const text = [
        `Hello ${recipient.name || recipient.email},`,
        '',
        `Your trip "${trip.name}" has reached its expiry date and is now closed.`,
        'The PDF report is attached to this email. The group chat and ledger stay available to read in WalletPlanner, but nobody can add or change anything after closure.',
        '',
        'The trip will be archived 24 hours after expiry. If it is not deleted by a moderator, it will be removed automatically 30 days after archiving.',
        '',
        `Open WalletTrip: ${appUrl}/trips`,
        '',
        'WalletPlanner - WalletTrip',
      ].join('\r\n');
      const html = `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:20px">
        <h2 style="color:#078A6E">Your WalletTrip report is ready</h2>
        <p style="color:#334155;line-height:1.55">Hello ${esc(recipient.name || recipient.email)},</p>
        <p style="color:#334155;line-height:1.55">Your trip <strong>${esc(trip.name)}</strong> has reached its expiry date and is now closed. The PDF report is attached to this email.</p>
        <p style="color:#334155;line-height:1.55">The group chat and ledger stay available to read in WalletPlanner, but nobody can add or change anything after closure. The trip will be archived 24 hours after expiry and is removed automatically 30 days after archiving if a moderator does not delete it sooner.</p>
        <a href="${esc(appUrl)}/trips" target="_blank" rel="noopener" style="display:inline-block;padding:11px 22px;border-radius:10px;background:#078A6E;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:700;">Open WalletTrip</a>
      </div>`;
      await sendMail(env, {
        to: recipient.email,
        subject,
        html,
        text,
        attachments: [{
          filename: pdf.filename,
          contentType: 'application/pdf',
          contentBase64: pdf.base64,
        }],
      });
      await env.DB.prepare(
        'INSERT OR IGNORE INTO trip_report_deliveries (trip_id, user_id, sent_at) VALUES (?, ?, ?)'
      ).bind(trip.id, recipient.id, now).run();
      sent += 1;
    } catch (error) {
      failed += 1;
      console.warn('Trip report mail failed:', recipient.email, error?.message || error);
    }
  }

  if (failed === 0) {
    await env.DB.prepare(
      'UPDATE trips SET report_mailed_at = COALESCE(report_mailed_at, ?), updated_at = ? WHERE id = ?'
    ).bind(now, now, trip.id).run();
    if (firstMail) {
      const title = 'WalletTrip report emailed';
      const body = `The PDF report for "${trip.name}" was emailed to every member. The group chat is closed.`;
      for (const recipient of recipients) {
        await insertNotification(env, {
          userId: recipient.id, tripId: trip.id, kind: 'trip_report', title, body, now,
        });
      }
    }
  }
  return { ok: failed === 0, sent, failed, total: recipients.length };
}

/** Remove a trip from D1, R2, live rooms and local tombstones. */
async function purgeTrip(env, tripId, now = nowMs()) {
  const removedFiles = await deleteR2Prefix(env, `trips/${tripId}/`);
  if (env.TRIP_ROOMS) {
    try {
      const stub = env.TRIP_ROOMS.get(env.TRIP_ROOMS.idFromName(tripId));
      await stub.fetch('https://trip-room/destroy', { method: 'POST' });
    } catch { /* room may not exist */ }
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM trip_messages WHERE trip_id = ?').bind(tripId),
    env.DB.prepare('DELETE FROM trip_transactions WHERE trip_id = ?').bind(tripId),
    env.DB.prepare('DELETE FROM trip_category_budgets WHERE trip_id = ?').bind(tripId),
    env.DB.prepare('DELETE FROM trip_members WHERE trip_id = ?').bind(tripId),
    env.DB.prepare('DELETE FROM trip_invites WHERE trip_id = ?').bind(tripId),
    env.DB.prepare('DELETE FROM trip_notifications WHERE trip_id = ?').bind(tripId),
    env.DB.prepare('DELETE FROM trip_report_deliveries WHERE trip_id = ?').bind(tripId),
    env.DB.prepare('DELETE FROM trips WHERE id = ?').bind(tripId),
    env.DB.prepare('INSERT OR REPLACE INTO deleted_trips (trip_id, deleted_at) VALUES (?, ?)').bind(tripId, now),
  ]);
  return removedFiles;
}

/** Broadcast a frame to every live socket in a trip room. */
async function tripBroadcast(env, tripId, payload) {
  const ns = env.TRIP_ROOMS;
  if (!ns || !tripId) return false;
  try {
    const stub = ns.get(ns.idFromName(tripId));
    await stub.fetch('https://trip-room/broadcast', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return true;
  } catch {
    return false;
  }
}

async function deleteR2Prefix(env, prefix) {
  const bucket = env.BUCKET || env.FILES;
  if (!bucket || !prefix) return 0;
  let removed = 0;
  let cursor;
  for (;;) {
    const listed = await bucket.list({ prefix, cursor, limit: 1000 });
    const keys = (listed.objects || []).map((object) => object.key);
    for (let index = 0; index < keys.length; index += R2_DELETE_BATCH) {
      await bucket.delete(keys.slice(index, index + R2_DELETE_BATCH));
      removed += Math.min(R2_DELETE_BATCH, keys.length - index);
    }
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }
  return removed;
}

/* --------------------------------- handlers -------------------------------- */

async function handleTripCreate(request, env, auth, { getEntitlements }) {
  const ent = await tripEntitlements({ getEntitlements, env, userId: auth.user.id });
  if (!ent.trip_writable) return fail(403, 'WalletTrip needs an active WalletTrip plan.', 'plan_required');
  if (!canCreateTrip(ent)) return fail(403, 'You already created 2 trips this month.', 'quota_exceeded');

  const body = await readJson(request);
  const name = String(body.name || '').trim();
  if (!name || name.length > 80) return fail(422, 'Enter a trip name', 'invalid_trip_name');
  const currency = String(body.currency || 'BDT').toUpperCase();
  if (TRIP_WALLET_ONLY.has(currency) || !TRIP_CURRENCIES.has(currency)) {
    return fail(422, 'Pick a valid trip currency', 'invalid_trip_currency');
  }
  const startDate = isoDate(body.start_date);
  const endDate = isoDate(body.end_date);
  if (!startDate || !endDate) return fail(422, 'Pick the trip start and end dates', 'invalid_trip_dates');
  if (startDate > endDate) return fail(422, 'End date must be after the start date', 'invalid_trip_dates');
  let validUntil = body.valid_until === undefined || body.valid_until === null || body.valid_until === ''
    ? dateMs(endDate) + 24 * 60 * 60 * 1000
    : Number(body.valid_until);
  if (!Number.isFinite(validUntil) || validUntil <= nowMs()) {
    return fail(422, 'Group validity date must be in the future', 'invalid_valid_until');
  }
  const planned = Math.max(1, Math.min(500, Math.round(Number(body.planned_members) || 1)));
  const totalBudget = Number(body.total_budget_minor);
  if (!Number.isSafeInteger(totalBudget) || totalBudget < 0) {
    return fail(422, 'Trip budget cannot be negative', 'invalid_trip_budget');
  }
  const perHead = body.per_head_budget_minor === undefined || body.per_head_budget_minor === null || body.per_head_budget_minor === ''
    ? Math.round(totalBudget / planned)
    : Number(body.per_head_budget_minor);
  if (!Number.isSafeInteger(perHead) || perHead < 0) {
    return fail(422, 'Per-head budget cannot be negative', 'invalid_per_head_budget');
  }
  const footer = body.report_footer_note === undefined
    ? DEFAULT_FOOTER
    : String(body.report_footer_note || '').trim().slice(0, 200);
  const categories = Array.isArray(body.category_budgets) ? body.category_budgets : [];

  const now = nowMs();
  const tripId = newId('trip');
  const memberId = newId('tm');
  const code = newInviteCode();
  const displayName = String(auth.user.name || auth.user.email || 'Organizer').slice(0, 80);
  const statements = [
    env.DB.prepare(
      `INSERT INTO trips (id, name, owner_user_id, currency, start_date, end_date, valid_until,
        planned_members, total_budget_minor, per_head_budget_minor, report_footer_note, status,
        created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
    ).bind(
      tripId, name, auth.user.id, currency, startDate, endDate, Math.round(validUntil),
      planned, totalBudget, perHead, footer, now, now,
    ),
    env.DB.prepare(
      `INSERT INTO trip_members (id, trip_id, user_id, display_name, role, payment_status,
        personal_cash_minor, confirmed_at, is_guest, joined_at, updated_at)
       VALUES (?, ?, ?, ?, 'head', 'pending', 0, NULL, 0, ?, ?)`
    ).bind(memberId, tripId, auth.user.id, displayName, now, now),
    env.DB.prepare(
      `INSERT INTO trip_invites (id, trip_id, created_by_user_id, invite_code, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?)`
    ).bind(newId('tinv'), tripId, auth.user.id, code, now + TRIP_INVITE_TTL_MS, now),
    env.DB.prepare(
      `INSERT INTO trip_quota_log (id, user_id, trip_id, period_key, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).bind(newId('tq'), auth.user.id, tripId, periodKey(now), now),
  ];
  const seenKeys = new Set();
  for (const item of categories.slice(0, 20)) {
    const key = String(item?.category_key || '').trim().toLowerCase().slice(0, 40);
    if (!key || seenKeys.has(key)) continue;
    const budget = Number(item?.budget_minor);
    if (!Number.isSafeInteger(budget) || budget < 0) continue;
    seenKeys.add(key);
    statements.push(env.DB.prepare(
      `INSERT INTO trip_category_budgets (id, trip_id, category_key, label, budget_minor, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(newId('tcb'), tripId, key, String(item?.label || key).slice(0, 80), budget, now));
  }
  await env.DB.batch(statements);
  const trip = await getTrip(env, tripId);
  const member = await getTripMember(env, tripId, auth.user.id);
  return json({ data: { ...(await tripPayload(env, trip, auth.user.id, member)), invite_code: code } }, 201);
}

async function handleTripJoin(request, env, auth) {
  const body = await readJson(request);
  let code = String(body.invite_code || body.code || '').trim().toUpperCase();
  if (!code && body.link) {
    const match = String(body.link).match(/\/trip\/join\/([A-Z0-9]{6,8})/i);
    if (match) code = match[1].toUpperCase();
  }
  if (!/^[A-Z0-9]{6,8}$/.test(code)) return fail(422, 'Enter a valid invite code', 'invalid_invite_code');
  const invite = await env.DB.prepare(
    "SELECT * FROM trip_invites WHERE invite_code = ? AND status = 'active' AND expires_at > ?"
  ).bind(code, nowMs()).first();
  if (!invite) return fail(404, 'This invite code is expired or invalid', 'invite_not_found');
  const trip = await getTrip(env, invite.trip_id);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip, nowMs())) return closedTripFail();
  const now = nowMs();
  const existing = await getTripMember(env, trip.id, auth.user.id);
  if (!existing) {
    const count = await env.DB.prepare(
      'SELECT COUNT(*) AS total FROM trip_members WHERE trip_id = ? AND is_guest = 0'
    ).bind(trip.id).first();
    const max = 200;
    if (Number(count?.total || 0) >= max) return fail(409, 'This trip is full', 'trip_full');
    await env.DB.prepare(
      `INSERT OR IGNORE INTO trip_members (id, trip_id, user_id, display_name, role, payment_status,
        personal_cash_minor, confirmed_at, is_guest, joined_at, updated_at)
       VALUES (?, ?, ?, ?, 'member', 'pending', 0, NULL, 0, ?, ?)`
    ).bind(newId('tm'), trip.id, auth.user.id, String(auth.user.name || 'Member').slice(0, 80), now, now).run();
    await tripBroadcast(env, trip.id, { type: 'tx_changed', reason: 'member_joined' });
  }
  const member = await getTripMember(env, trip.id, auth.user.id);
  const payload = await tripPayload(env, trip, auth.user.id, member);
  return json({ data: { ...payload, needs_onboarding: !member?.confirmed_at } });
}

async function handleTripPatch(request, env, auth, tripId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  if (!isManager(member)) return fail(403, 'Only the trip head can edit this trip', 'forbidden');
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  const body = await readJson(request);
  const now = nowMs();
  const name = body.name === undefined ? trip.name : String(body.name || '').trim();
  if (!name || name.length > 80) return fail(422, 'Enter a trip name', 'invalid_trip_name');
  const startDate = body.start_date === undefined ? trip.start_date : isoDate(body.start_date);
  const endDate = body.end_date === undefined ? trip.end_date : isoDate(body.end_date);
  if (!startDate || !endDate || startDate > endDate) return fail(422, 'Pick valid trip dates', 'invalid_trip_dates');
  const validUntil = body.valid_until === undefined ? Number(trip.valid_until) : Number(body.valid_until);
  if (!Number.isFinite(validUntil) || validUntil <= 0) return fail(422, 'Pick a valid group expiry', 'invalid_valid_until');
  const planned = body.planned_members === undefined
    ? Number(trip.planned_members) : Math.max(1, Math.min(500, Math.round(Number(body.planned_members) || 1)));
  const totalBudget = body.total_budget_minor === undefined
    ? Number(trip.total_budget_minor) : Number(body.total_budget_minor);
  if (!Number.isSafeInteger(totalBudget) || totalBudget < 0) return fail(422, 'Trip budget cannot be negative', 'invalid_trip_budget');
  const perHead = body.per_head_budget_minor === undefined
    ? Number(trip.per_head_budget_minor) : Number(body.per_head_budget_minor);
  if (!Number.isSafeInteger(perHead) || perHead < 0) return fail(422, 'Per-head budget cannot be negative', 'invalid_per_head_budget');
  const footer = body.report_footer_note === undefined
    ? trip.report_footer_note : String(body.report_footer_note || '').trim().slice(0, 200);
  const currency = body.currency === undefined ? trip.currency : String(body.currency || '').toUpperCase();
  if (TRIP_WALLET_ONLY.has(currency) || !TRIP_CURRENCIES.has(currency)) {
    return fail(422, 'Pick a valid trip currency', 'invalid_trip_currency');
  }
  await env.DB.prepare(
    `UPDATE trips SET name = ?, currency = ?, start_date = ?, end_date = ?, valid_until = ?,
       planned_members = ?, total_budget_minor = ?, per_head_budget_minor = ?, report_footer_note = ?,
       updated_at = ?
     WHERE id = ?`
  ).bind(
    name, currency, startDate, endDate, Math.round(validUntil), planned, totalBudget, perHead, footer,
    now, tripId,
  ).run();
  if (Array.isArray(body.category_budgets)) {
    for (const item of body.category_budgets.slice(0, 20)) {
      const key = String(item?.category_key || '').trim().toLowerCase().slice(0, 40);
      if (!key) continue;
      const budget = Number(item?.budget_minor);
      if (!Number.isSafeInteger(budget) || budget < 0) continue;
      await env.DB.prepare(
        `INSERT INTO trip_category_budgets (id, trip_id, category_key, label, budget_minor, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(trip_id, category_key) DO UPDATE SET
           label = excluded.label, budget_minor = excluded.budget_minor, updated_at = excluded.updated_at`
      ).bind(newId('tcb'), tripId, key, String(item?.label || key).slice(0, 80), budget, now).run();
    }
  }
  const saved = await getTrip(env, tripId);
  await tripBroadcast(env, tripId, { type: 'tx_changed', reason: 'trip_updated' });
  return json({ data: await tripPayload(env, saved, auth.user.id, member) });
}

async function handleTripDelete(request, env, auth, tripId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  // After archiving, any moderator (head or co-admin) can delete the trip.
  // An active trip still belongs to the head only.
  const canDelete = trip.archived_at ? isManager(member) : member.role === 'head';
  if (!canDelete) return fail(403, 'Only a trip moderator can delete this trip', 'forbidden');
  const body = await readJson(request);
  const confirmName = String(body.confirmName || body.confirm_name || '').trim();
  if (confirmName !== trip.name) return fail(422, 'Type the trip name to confirm deletion', 'confirm_name_mismatch');

  const now = nowMs();
  // R2 files, live room, D1 rows and tombstone. trip_quota_log stays for the monthly limit.
  const removedFiles = await purgeTrip(env, tripId, now);
  return json({ data: { id: tripId, deleted: true, removed_files: removedFiles, deleted_at: now } });
}

async function handleTripMePatch(request, env, auth, tripId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  const body = await readJson(request);
  const displayName = body.display_name === undefined
    ? member.display_name : String(body.display_name || '').trim().slice(0, 80);
  if (!displayName) return fail(422, 'Enter your display name', 'invalid_display_name');
  let status = member.payment_status;
  if (body.payment_status !== undefined) {
    const next = String(body.payment_status || '').toLowerCase();
    if (!['pending', 'claimed', 'done'].includes(next)) return fail(422, 'Invalid payment status', 'invalid_payment_status');
    if (next === 'done' && !isManager(member)) return fail(403, 'Only the trip head can mark payment done', 'forbidden');
    status = next;
  }
  const personalCash = body.personal_cash_minor === undefined
    ? Number(member.personal_cash_minor || 0) : Number(body.personal_cash_minor);
  if (!Number.isSafeInteger(personalCash) || personalCash < 0) {
    return fail(422, 'Personal cash cannot be negative', 'invalid_personal_cash');
  }
  const now = nowMs();
  await env.DB.prepare(
    `UPDATE trip_members SET display_name = ?, payment_status = ?, personal_cash_minor = ?,
       confirmed_at = ?, updated_at = ? WHERE id = ?`
  ).bind(displayName, status, personalCash, member.confirmed_at || now, now, member.id).run();
  await tripBroadcast(env, tripId, { type: 'tx_changed', reason: 'member_updated' });
  const saved = await getTripMember(env, tripId, auth.user.id);
  return json({ data: { member: sanitizeMember(saved, auth.user.id) } });
}

async function sendTripInviteEmail(env, { toEmail, recipientName, inviterName, trip, code, joinUrl, authUrl, expiresAt, accountExists }) {
  const safeTrip = esc(trip.name);
  const safeInviter = esc(inviterName || 'The trip head');
  const safeName = esc(recipientName || toEmail.split('@')[0]);
  const safeCode = esc(code);
  const safeJoinUrl = esc(joinUrl);
  const safeAuthUrl = esc(authUrl);
  const expiryText = esc(new Date(expiresAt).toISOString().slice(0, 10));
  const subject = accountExists
    ? `${inviterName || 'The trip head'} invited you to join ${trip.name} on WalletPlanner`
    : `You are invited to ${trip.name} on WalletPlanner — install and join`;
  const intro = accountExists
    ? `<p style="color:#334155;line-height:1.6">Hi ${safeName}, you already have a WalletPlanner account. Sign in and open the invite link, or enter the code in WalletTrip → Join with code.</p>`
    : `<p style="color:#334155;line-height:1.6">Hi ${safeName}, you do not have a WalletPlanner account yet. Create a free account, install the app, then join the trip.</p>`;
  const installSteps = accountExists ? '' : `
    <div style="margin:18px 0;padding:14px 16px;border-radius:12px;background:#F6F8F7;color:#334155;line-height:1.6">
      <strong style="display:block;margin-bottom:6px;color:#0f172a">How to install WalletPlanner</strong>
      <ol style="margin:0;padding-left:18px">
        <li>Open the account link on your phone and create your free account with this email.</li>
        <li>Install the app on your home screen: Android Chrome menu → Install app (or Add to Home screen); iPhone Safari Share → Add to Home Screen.</li>
        <li>Sign in. The invite link opens WalletTrip, or enter the code below.</li>
      </ol>
    </div>`;
  const actionUrl = accountExists ? safeJoinUrl : safeAuthUrl;
  const actionLabel = accountExists ? 'Open WalletTrip invite' : 'Create account and join';
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#0f172a">
      <h2 style="margin:0 0 10px;color:#078A6E">Join ${safeTrip} on WalletPlanner</h2>
      <p style="color:#334155;line-height:1.6;margin:0 0 12px"><strong>${safeInviter}</strong> invited you to join the trip <strong>${safeTrip}</strong> (${esc(trip.start_date || '')}${trip.end_date && trip.end_date !== trip.start_date ? ` — ${esc(trip.end_date)}` : ''}).</p>
      ${intro}
      <div style="margin:18px 0;padding:16px;border-radius:12px;background:#EAF8F4;border:1px solid #BDE8DC;text-align:center">
        <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#0f6f5c;margin-bottom:4px">Invite code</div>
        <div style="font-size:28px;font-weight:800;letter-spacing:0.18em;color:#078A6E">${safeCode}</div>
        <div style="font-size:12px;color:#64748b;margin-top:6px">Expires on ${expiryText}</div>
      </div>
      ${installSteps}
      <p style="margin:18px 0"><a href="${actionUrl}" style="display:inline-block;padding:12px 20px;border-radius:999px;background:#078A6E;color:#ffffff;text-decoration:none;font-weight:700">${actionLabel}</a></p>
      <p style="color:#64748b;font-size:13px;line-height:1.5;margin:0">Or open this link in your browser:<br /><a href="${safeJoinUrl}" style="color:#078A6E">${safeJoinUrl}</a></p>
      <p style="color:#64748b;font-size:12px;line-height:1.5;margin-top:18px">If you were not expecting this invite, you can ignore this email.</p>
    </div>`;
  const displayName = recipientName || toEmail.split('@')[0];
  const dates = `${trip.start_date || ''}${trip.end_date && trip.end_date !== trip.start_date ? ` - ${trip.end_date}` : ''}`;
  const lines = [
    `Hello ${displayName},`,
    '',
    `${inviterName || 'The trip head'} invited you to join the trip "${trip.name}"${dates ? ` (${dates})` : ''} on WalletPlanner.`,
    '',
    accountExists
      ? 'You already have a WalletPlanner account. Sign in and open the invite link, or enter the code in WalletTrip > Join with code.'
      : 'You do not have a WalletPlanner account yet. Create a free account, install the app, then join the trip.',
    '',
    `Invite code: ${code}`,
    `Join link: ${joinUrl}`,
    `Code expires: ${new Date(expiresAt).toISOString().slice(0, 10)}`,
  ];
  if (!accountExists) {
    lines.push(
      '',
      'How to install WalletPlanner:',
      '1. Open this link on your phone and create your free account with this email:',
      `   ${authUrl}`,
      '2. Install the app on your home screen. Android Chrome: menu > Install app (or Add to Home screen). iPhone Safari: Share > Add to Home Screen.',
      '3. Sign in. The invite link opens WalletTrip, or enter the invite code above.',
    );
  }
  lines.push('', 'If you were not expecting this invite, you can ignore this email.', '', 'WalletPlanner - WalletTrip');
  return sendMail(env, { to: toEmail, subject, html, text: lines.join('\r\n') });
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function handleTripInviteCreate(request, env, auth, tripId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  if (!isManager(member)) return fail(403, 'Only the trip head can create invites', 'forbidden');
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  const body = await readJson(request);

  // Accept one or many emails: an array in `emails`, or comma/semicolon/newline
  // separated text in `email` / `target_email`.
  const rawList = Array.isArray(body.emails)
    ? body.emails.map((value) => String(value || ''))
    : String(body.email || body.target_email || '').split(/[\s,;]+/);
  const emails = [];
  for (const raw of rawList) {
    const value = String(raw || '').trim().toLowerCase();
    if (!value) continue;
    if (!EMAIL_PATTERN.test(value) || value.length > 200) {
      return fail(422, 'Enter a valid email address', 'invalid_email');
    }
    if (!emails.includes(value)) emails.push(value);
  }

  const now = nowMs();
  const expiresAt = now + TRIP_INVITE_TTL_MS;
  const origin = new URL(request.url).origin;
  const created = [];
  const results = [];

  const createRow = async (targetEmail) => {
    const code = newInviteCode();
    const inviteId = newId('tinv');
    await env.DB.prepare(
      `INSERT INTO trip_invites (id, trip_id, created_by_user_id, invite_code, target_email, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
    ).bind(inviteId, tripId, auth.user.id, code, targetEmail, expiresAt, now).run();
    const invite = await env.DB.prepare('SELECT * FROM trip_invites WHERE id = ?').bind(inviteId).first();
    created.push(invite);
    return invite;
  };

  if (!emails.length) {
    await createRow(null);
  } else {
    for (const targetEmail of emails) {
      const targetUser = await env.DB.prepare(
        'SELECT id, email, name FROM users WHERE LOWER(email) = ? AND deleted_at IS NULL LIMIT 1'
      ).bind(targetEmail).first();
      if (targetUser?.id) {
        const existingMember = await getTripMember(env, tripId, targetUser.id);
        if (existingMember) {
          results.push({ email: targetEmail, status: 'already_member', email_sent: false });
          continue;
        }
      }
      const invite = await createRow(targetEmail);
      const code = invite.invite_code;
      let emailSent = false;
      let emailError = '';
      const joinPath = `/trip/join/${code}`;
      const joinUrl = `${origin}${joinPath}`;
      const authUrl = `${origin}/auth?next=${encodeURIComponent(joinPath)}`;
      try {
        await sendTripInviteEmail(env, {
          toEmail: targetEmail,
          recipientName: targetUser?.name || '',
          inviterName: member.display_name || '',
          trip,
          code,
          joinUrl,
          authUrl,
          expiresAt,
          accountExists: Boolean(targetUser),
        });
        emailSent = true;
      } catch (error) {
        emailError = error?.message || 'Email send failed';
        console.warn('Trip invite email failed:', emailError);
      }
      if (targetUser?.id) {
        try {
          await insertNotification(env, {
            userId: targetUser.id,
            tripId,
            kind: 'trip_invite',
            title: `Trip invite: ${trip.name}`,
            body: `${member.display_name || 'Trip head'} invited you to join. Open WalletTrip and use invite code ${code}.`,
            now,
          });
        } catch (error) {
          console.warn('Trip invite notification failed:', error?.message || error);
        }
      }
      results.push({ email: targetEmail, status: emailSent ? 'sent' : 'failed', email_sent: emailSent, email_error: emailError });
    }
  }

  const invite = created[0] || null;
  const sentCount = results.filter((row) => row.email_sent).length;
  const failedResults = results.filter((row) => row.status === 'failed');
  // A single email that is already a member keeps the old 409 response.
  if (emails.length === 1 && results[0]?.status === 'already_member') {
    return fail(409, 'This email is already a member of this trip', 'already_member');
  }
  return json({
    data: {
      invite,
      invites: created,
      results,
      join_path: invite ? `/trip/join/${invite.invite_code}` : '',
      trip_name: trip.name,
      target_email: emails[0] || null,
      account_exists: false,
      email_sent: emails.length ? sentCount > 0 : false,
      email_error: failedResults.length ? (failedResults[0].email_error || 'Email send failed') : '',
      sent_count: sentCount,
      failed_count: failedResults.length,
      skipped_count: results.filter((row) => row.status === 'already_member').length,
    },
  }, 201);
}

async function handleTripInviteRevoke(env, auth, tripId, inviteId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  if (!isManager(member)) return fail(403, 'Only the trip head can revoke invites', 'forbidden');
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  await env.DB.prepare(
    "UPDATE trip_invites SET status = 'revoked' WHERE id = ? AND trip_id = ?"
  ).bind(inviteId, tripId).run();
  return json({ data: { id: inviteId, revoked: true } });
}

async function handleGuestCreate(request, env, auth, tripId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  if (!isManager(member)) return fail(403, 'Only the trip head can add guests', 'forbidden');
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  const body = await readJson(request);
  const name = String(body.display_name || body.name || '').trim().slice(0, 80);
  if (!name) return fail(422, 'Enter the guest name', 'invalid_display_name');
  const now = nowMs();
  const id = newId('tg');
  const paymentStatus = ['pending', 'done', 'claimed'].includes(body.payment_status) ? body.payment_status : 'done';
  await env.DB.prepare(
    `INSERT INTO trip_members (id, trip_id, user_id, display_name, role, payment_status,
      personal_cash_minor, confirmed_at, is_guest, joined_at, updated_at)
     VALUES (?, ?, NULL, ?, 'member', ?, 0, ?, 1, ?, ?)`
  ).bind(id, tripId, name, paymentStatus, now, now, now).run();
  await tripBroadcast(env, tripId, { type: 'tx_changed', reason: 'guest_added' });
  const row = await env.DB.prepare('SELECT * FROM trip_members WHERE id = ?').bind(id).first();
  return json({ data: { member: sanitizeMember(row, auth.user.id) } }, 201);
}

async function handleMemberPatch(request, env, auth, tripId, memberId) {
  const me = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  const existing = await env.DB.prepare(
    'SELECT * FROM trip_members WHERE id = ? AND trip_id = ?'
  ).bind(memberId, tripId).first();
  if (!existing) return fail(404, 'Member not found', 'not_found');
  const own = existing.user_id === auth.user.id;
  if (!own && !isManager(me)) return fail(403, 'Only the trip head can edit members', 'forbidden');
  const body = await readJson(request);
  const now = nowMs();
  const displayName = body.display_name === undefined
    ? existing.display_name : String(body.display_name || '').trim().slice(0, 80);
  if (!displayName) return fail(422, 'Enter a display name', 'invalid_display_name');
  let paymentStatus = existing.payment_status;
  if (body.payment_status !== undefined) {
    const next = String(body.payment_status || '').toLowerCase();
    if (!['pending', 'claimed', 'done'].includes(next)) return fail(422, 'Invalid payment status', 'invalid_payment_status');
    if (next === 'done' && !isManager(me)) return fail(403, 'Only the trip head can confirm payment', 'forbidden');
    paymentStatus = next;
  }
  let role = existing.role;
  if (body.role !== undefined && isManager(me) && existing.role !== 'head') {
    const next = String(body.role || '').toLowerCase();
    if (!['member', 'co_admin'].includes(next)) return fail(422, 'Invalid role', 'invalid_role');
    role = next;
  }
  const personalCash = body.personal_cash_minor === undefined
    ? Number(existing.personal_cash_minor || 0) : Number(body.personal_cash_minor);
  if (!Number.isSafeInteger(personalCash) || personalCash < 0) {
    return fail(422, 'Personal cash cannot be negative', 'invalid_personal_cash');
  }
  if (!own && body.personal_cash_minor !== undefined) {
    return fail(403, 'Personal trip cash is private', 'forbidden');
  }
  const confirmedAt = existing.confirmed_at || (own && body.display_name !== undefined ? now : existing.confirmed_at);
  await env.DB.prepare(
    `UPDATE trip_members SET display_name = ?, payment_status = ?, role = ?,
       personal_cash_minor = ?, confirmed_at = ?, updated_at = ? WHERE id = ?`
  ).bind(displayName, paymentStatus, role, personalCash, confirmedAt, now, memberId).run();
  await tripBroadcast(env, tripId, { type: 'tx_changed', reason: 'member_updated' });
  const saved = await env.DB.prepare('SELECT * FROM trip_members WHERE id = ?').bind(memberId).first();
  return json({ data: { member: sanitizeMember(saved, auth.user.id) } });
}

async function handleMemberDelete(env, auth, tripId, memberId) {
  const me = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  const existing = await env.DB.prepare(
    'SELECT * FROM trip_members WHERE id = ? AND trip_id = ?'
  ).bind(memberId, tripId).first();
  if (!existing) return fail(404, 'Member not found', 'not_found');
  if (existing.role === 'head') return fail(403, 'The trip head cannot be removed', 'forbidden');
  if (!isManager(me)) return fail(403, 'Only the trip head can remove members', 'forbidden');
  await env.DB.prepare('DELETE FROM trip_members WHERE id = ?').bind(memberId).run();
  await tripBroadcast(env, tripId, { type: 'tx_changed', reason: 'member_removed' });
  return json({ data: { id: memberId, removed: true } });
}

function parseTxInput(body, existing = null) {
  const type = body.type === undefined ? existing?.type : String(body.type || '').toLowerCase();
  if (!['income', 'expense'].includes(type)) {
    return { error: ['Invalid transaction type', 'invalid_tx_type'] };
  }
  const title = body.title === undefined ? existing?.title : String(body.title || '').trim().slice(0, 120);
  if (!title) return { error: ['Enter a title or member name', 'invalid_tx_title'] };
  const unit = body.unit_amount_minor === undefined
    ? Number(existing?.unit_amount_minor) : Number(body.unit_amount_minor);
  if (!Number.isSafeInteger(unit) || unit <= 0) return { error: ['Amount must be more than zero', 'invalid_tx_amount'] };
  const quantity = body.quantity === undefined ? Number(existing?.quantity ?? 1) : Number(body.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000) {
    return { error: ['Quantity must be more than zero', 'invalid_tx_quantity'] };
  }
  const total = Math.round(unit * quantity);
  if (!Number.isSafeInteger(total) || total <= 0) return { error: ['Total must be more than zero', 'invalid_tx_amount'] };
  const mode = body.payment_mode === undefined ? (existing?.payment_mode || 'cash') : String(body.payment_mode).toLowerCase();
  if (!['cash', 'card'].includes(mode)) return { error: ['Pick cash or card', 'invalid_payment_mode'] };
  const categoryKey = body.category_key === undefined
    ? (existing?.category_key || 'misc') : String(body.category_key || 'misc').trim().toLowerCase().slice(0, 40);
  const categoryLabel = body.category_label === undefined
    ? (existing?.category_label || (categoryKey === 'misc' ? 'Miscellaneous' : categoryKey))
    : String(body.category_label || 'Miscellaneous').trim().slice(0, 80);
  const memberId = body.member_id === undefined ? (existing?.member_id || null) : (body.member_id || null);
  const memberName = body.member_name_snapshot === undefined
    ? (existing?.member_name_snapshot || null) : (body.member_name_snapshot ? String(body.member_name_snapshot).slice(0, 80) : null);
  const note = body.note === undefined ? (existing?.note || null) : (body.note ? String(body.note).slice(0, 300) : null);
  const receiptKey = body.receipt_key === undefined ? (existing?.receipt_key || null) : (body.receipt_key || null);
  const txAt = body.tx_at === undefined ? Number(existing?.tx_at || Date.now()) : Number(body.tx_at);
  if (!Number.isFinite(txAt)) return { error: ['Invalid transaction date', 'invalid_tx_date'] };
  return {
    value: {
      type, title, unit_amount_minor: unit, quantity, total_amount_minor: total,
      category_key: categoryKey, category_label: categoryLabel, payment_mode: mode,
      member_id: memberId, member_name_snapshot: memberName, note,
      receipt_key: receiptKey ? String(receiptKey).slice(0, 300) : null,
      tx_at: Math.round(txAt),
    },
  };
}

async function handleTxCreate(request, env, auth, tripId) {
  await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  const body = await readJson(request);
  const parsed = parseTxInput(body);
  if (parsed.error) return fail(422, parsed.error[0], parsed.error[1]);
  const v = parsed.value;
  if (v.member_id) {
    const member = await env.DB.prepare('SELECT id FROM trip_members WHERE id = ? AND trip_id = ?').bind(v.member_id, tripId).first();
    if (!member) return fail(422, 'Member not found in this trip', 'invalid_member');
  }
  if (v.receipt_key && !isTripReceiptKey(tripId, v.receipt_key)) {
    return fail(422, 'Invalid receipt key', 'invalid_receipt');
  }
  const clientRef = body.client_ref ? String(body.client_ref).slice(0, 120) : null;
  if (clientRef) {
    const existing = await env.DB.prepare(
      'SELECT * FROM trip_transactions WHERE trip_id = ? AND client_ref = ?'
    ).bind(tripId, clientRef).first();
    if (existing) return json({ data: { transaction: sanitizeTx(existing), duplicate: true } });
  }
  const id = body.id ? String(body.id).slice(0, 80) : newId('ttx');
  const now = nowMs();
  await env.DB.prepare(
    `INSERT INTO trip_transactions
      (id, trip_id, type, title, unit_amount_minor, quantity, total_amount_minor, category_key,
       category_label, payment_mode, member_id, member_name_snapshot, note, receipt_key, tx_at,
       created_by_user_id, client_ref, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).bind(
    id, tripId, v.type, v.title, v.unit_amount_minor, v.quantity, v.total_amount_minor,
    v.category_key, v.category_label, v.payment_mode, v.member_id, v.member_name_snapshot,
    v.note, v.receipt_key, v.tx_at, auth.user.id, clientRef, now, now,
  ).run();
  const row = await env.DB.prepare('SELECT * FROM trip_transactions WHERE id = ?').bind(id).first();
  await tripBroadcast(env, tripId, { type: 'tx_changed', reason: 'tx_created' });
  return json({ data: { transaction: sanitizeTx(row) } }, 201);
}

async function handleTxPatch(request, env, auth, tripId, txId) {
  const me = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  const existing = await env.DB.prepare(
    'SELECT * FROM trip_transactions WHERE id = ? AND trip_id = ? AND deleted_at IS NULL'
  ).bind(txId, tripId).first();
  if (!existing) return fail(404, 'Trip entry not found', 'not_found');
  if (!isManager(me) && existing.created_by_user_id !== auth.user.id) {
    return fail(403, 'Only the creator or the trip head can edit this entry', 'forbidden');
  }
  const body = await readJson(request);
  const parsed = parseTxInput(body, existing);
  if (parsed.error) return fail(422, parsed.error[0], parsed.error[1]);
  const v = parsed.value;
  if (v.receipt_key && !isTripReceiptKey(tripId, v.receipt_key)) {
    return fail(422, 'Invalid receipt key', 'invalid_receipt');
  }
  await env.DB.prepare(
    `UPDATE trip_transactions SET type = ?, title = ?, unit_amount_minor = ?, quantity = ?,
       total_amount_minor = ?, category_key = ?, category_label = ?, payment_mode = ?,
       member_id = ?, member_name_snapshot = ?, note = ?, receipt_key = ?, tx_at = ?, updated_at = ?
     WHERE id = ? AND trip_id = ?`
  ).bind(
    v.type, v.title, v.unit_amount_minor, v.quantity, v.total_amount_minor, v.category_key,
    v.category_label, v.payment_mode, v.member_id, v.member_name_snapshot, v.note,
    v.receipt_key, v.tx_at, nowMs(), txId, tripId,
  ).run();
  if (existing.receipt_key && existing.receipt_key !== v.receipt_key) {
    await releaseTripReceiptIfUnused(env, tripId, existing.receipt_key);
  }
  const row = await env.DB.prepare('SELECT * FROM trip_transactions WHERE id = ?').bind(txId).first();
  await tripBroadcast(env, tripId, { type: 'tx_changed', reason: 'tx_updated' });
  return json({ data: { transaction: sanitizeTx(row) } });
}

async function handleTxDelete(env, auth, tripId, txId) {
  const me = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return closedTripFail();
  const existing = await env.DB.prepare(
    'SELECT * FROM trip_transactions WHERE id = ? AND trip_id = ? AND deleted_at IS NULL'
  ).bind(txId, tripId).first();
  if (!existing) return fail(404, 'Trip entry not found', 'not_found');
  if (existing.created_by_user_id !== auth.user.id) {
    return fail(403, 'Only the creator can delete this entry', 'forbidden');
  }
  const now = nowMs();
  await env.DB.prepare('DELETE FROM trip_transactions WHERE id = ? AND trip_id = ?').bind(txId, tripId).run();
  if (existing.receipt_key) await releaseTripReceiptIfUnused(env, tripId, existing.receipt_key);
  await tripBroadcast(env, tripId, { type: 'tx_changed', reason: 'tx_deleted' });
  return json({ data: { id: txId, deleted_at: now, deleted: true } });
}

async function handleMessagesGet(request, env, auth, tripId, url) {
  await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 200, 1), 200);
  const after = Number(url.searchParams.get('after_ts')) || 0;
  let results = [];
  if (after) {
    const page = await env.DB.prepare(
      `SELECT * FROM trip_messages WHERE trip_id = ? AND client_ts > ?
        ORDER BY client_ts ASC, server_ts ASC, id ASC LIMIT ?`
    ).bind(tripId, after, limit).all();
    results = page.results || [];
  } else {
    // Without after_ts return the newest messages, oldest first.
    const page = await env.DB.prepare(
      `SELECT * FROM (
         SELECT * FROM trip_messages WHERE trip_id = ?
          ORDER BY client_ts DESC, server_ts DESC, id DESC LIMIT ?
       ) ORDER BY client_ts ASC, server_ts ASC, id ASC`
    ).bind(tripId, limit).all();
    results = page.results || [];
  }
  return json({
    data: {
      messages: results,
      chat_expired: isTripClosed(trip),
      archived: trip.archived_at ? 1 : 0,
      valid_until: Number(trip.valid_until),
    },
  });
}

async function notifyChatMembers(env, trip, { senderUserId, senderName, body, receipt, now }) {
  try {
    const { results = [] } = await env.DB.prepare(
      'SELECT user_id FROM trip_members WHERE trip_id = ? AND user_id IS NOT NULL AND is_guest = 0 AND user_id != ?'
    ).bind(trip.id, senderUserId).all();
    if (!results.length) return;
    const preview = String(body || '').trim().slice(0, 140) || (receipt ? '[Photo]' : '');
    const title = `${trip.name} · New message`;
    const bodyText = `${senderName}: ${preview}`;
    const entries = results.map((row) => ({ id: newId('tnotif'), user_id: row.user_id }));
    const statements = entries.map((entry) => env.DB.prepare(
      `INSERT INTO trip_notifications (id, user_id, trip_id, kind, title, body, read_at, created_at)
       VALUES (?, ?, ?, 'chat_message', ?, ?, NULL, ?)`
    ).bind(entry.id, entry.user_id, trip.id, title, bodyText, now));
    await env.DB.batch(statements);
    // Immediate push to every joined group member (sender excluded above).
    await Promise.all(entries.map((entry) => sendChatPush(env, {
      notificationId: entry.id,
      userId: entry.user_id,
      title: `${trip.name} · ${senderName}`,
      body: preview,
      url: `/trip/${trip.id}`,
      tag: `wp-trip-chat-${trip.id}`,
    }).catch((error) => {
      console.warn('Trip chat push failed:', error?.message || error);
    })));
  } catch (error) {
    console.warn('Trip chat notification failed:', error?.message || error);
  }
}

async function notifyReactionMembers(env, trip, { message, reactorUserId, reactorName, reaction, now }) {
  try {
    const { results = [] } = await env.DB.prepare(
      'SELECT user_id FROM trip_members WHERE trip_id = ? AND user_id IS NOT NULL AND is_guest = 0 AND user_id != ?'
    ).bind(trip.id, reactorUserId).all();
    if (!results.length) return;
    const emoji = TRIP_REACTION_EMOJI[reaction] || '';
    const preview = String(message.body || '').trim().slice(0, 120) || (message.receipt_key ? '[Photo]' : '');
    const senderName = message.sender_name_snapshot || 'Member';
    const entries = results.map((row) => {
      const target = row.user_id === message.sender_user_id ? 'your message' : `${senderName}'s message`;
      const body = `${reactorName}: reacted ${emoji} to ${target}${preview ? ` — ${preview}` : ''}`;
      return { id: newId('tnotif'), user_id: row.user_id, body };
    });
    const title = `${trip.name} · New reaction`;
    await env.DB.batch(entries.map((entry) => env.DB.prepare(
      `INSERT INTO trip_notifications (id, user_id, trip_id, kind, title, body, read_at, created_at)
       VALUES (?, ?, ?, 'chat_reaction', ?, ?, NULL, ?)`
    ).bind(entry.id, entry.user_id, trip.id, title, entry.body, now)));
    // Immediate push to every joined group member (reactor excluded above).
    await Promise.all(entries.map((entry) => sendChatPush(env, {
      notificationId: entry.id,
      userId: entry.user_id,
      title,
      body: `${reactorName} reacted ${emoji} to ${entry.user_id === message.sender_user_id ? 'your message' : `${senderName}'s message`}${preview ? ` — ${preview}` : ''}`,
      url: `/trip/${trip.id}`,
      tag: `wp-trip-chat-${trip.id}`,
    }).catch((error) => {
      console.warn('Trip reaction push failed:', error?.message || error);
    })));
  } catch (error) {
    console.warn('Trip reaction notification failed:', error?.message || error);
  }
}

async function handleMessagePost(request, env, auth, tripId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return fail(410, 'This trip chat has expired', 'chat_expired');
  const body = await readJson(request);
  const id = body.id ? String(body.id).slice(0, 80) : crypto.randomUUID();
  const existing = await env.DB.prepare('SELECT * FROM trip_messages WHERE id = ?').bind(id).first();
  if (existing) return json({ data: { message: existing, duplicate: true } });
  const text = String(body.body || '').trim().slice(0, 4000);
  const receiptKey = body.receipt_key ? String(body.receipt_key).slice(0, 300) : null;
  if (!text && !receiptKey) return fail(422, 'Write a message or add a photo', 'empty_message');
  if (receiptKey && !receiptKey.startsWith(`trips/${tripId}/chat/`)) {
    return fail(422, 'Invalid chat photo key', 'invalid_receipt');
  }
  const now = nowMs();
  const clientTs = Math.min(Math.max(Number(body.client_ts) || now, Number(trip.created_at) - 60_000), now + 300_000);
  let replyPreview = null;
  const replyTo = body.reply_to_id ? String(body.reply_to_id).slice(0, 80) : null;
  if (replyTo) {
    const parent = await env.DB.prepare(
      'SELECT body, receipt_key, sender_name_snapshot FROM trip_messages WHERE id = ? AND trip_id = ?'
    ).bind(replyTo, tripId).first();
    if (parent) {
      replyPreview = parent.body
        ? `${parent.sender_name_snapshot}: ${String(parent.body).slice(0, 120)}`
        : `${parent.sender_name_snapshot}: photo`;
    }
  }
  await env.DB.prepare(
    `INSERT OR IGNORE INTO trip_messages
      (id, trip_id, sender_user_id, sender_name_snapshot, body, reply_to_id, reply_preview_snapshot,
       receipt_key, client_ts, server_ts, created_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).bind(
    id, tripId, auth.user.id, member.display_name || auth.user.name || 'Member',
    text || null, replyTo, replyPreview, receiptKey, Math.round(clientTs), now, now,
  ).run();
  const row = await env.DB.prepare('SELECT * FROM trip_messages WHERE id = ?').bind(id).first();
  await notifyChatMembers(env, trip, {
    senderUserId: auth.user.id,
    senderName: member.display_name || auth.user.name || 'Member',
    body: text,
    receipt: Boolean(receiptKey),
    now,
  });
  await tripBroadcast(env, tripId, { type: 'chat_new', message: row });
  return json({ data: { message: row } }, 201);
}

function parseReactionMap(raw) {
  if (!raw) return {};
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return {}; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [userId, reaction] of Object.entries(value)) {
    if (userId && TRIP_REACTIONS.has(reaction)) out[userId] = reaction;
  }
  return out;
}

async function handleMessageReaction(request, env, auth, tripId, msgId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return fail(410, 'This trip chat has expired', 'chat_expired');
  const body = await readJson(request);
  const raw = body?.reaction;
  const reaction = TRIP_REACTIONS.has(raw) ? raw : null;
  if (raw !== null && raw !== undefined && reaction === null) {
    return fail(422, 'Invalid reaction', 'invalid_reaction');
  }
  const msg = await env.DB.prepare(
    'SELECT * FROM trip_messages WHERE id = ? AND trip_id = ?'
  ).bind(msgId, tripId).first();
  if (!msg) return fail(404, 'Message not found', 'not_found');
  const map = parseReactionMap(msg.reactions);
  const previous = map[auth.user.id] || null;
  const next = reaction || null;
  if (previous === next) {
    const unchanged = Object.keys(map).length ? JSON.stringify(map) : null;
    return json({ data: { id: msgId, reactions: unchanged } });
  }
  if (next) map[auth.user.id] = next;
  else delete map[auth.user.id];
  const keys = Object.keys(map);
  const encoded = keys.length ? JSON.stringify(map) : null;
  await env.DB.prepare(
    'UPDATE trip_messages SET reactions = ? WHERE id = ? AND trip_id = ?'
  ).bind(encoded, msgId, tripId).run();
  // Broadcast first so every open chat updates at once. Then notify members.
  await tripBroadcast(env, tripId, { type: 'chat_reaction', id: msgId, reactions: encoded });
  if (next) {
    await notifyReactionMembers(env, trip, {
      message: msg,
      reactorUserId: auth.user.id,
      reactorName: member.display_name || auth.user.name || 'Member',
      reaction: next,
      now: nowMs(),
    });
  }
  return json({ data: { id: msgId, reactions: encoded } });
}

async function handleMessageDelete(env, auth, tripId, msgId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return fail(410, 'This trip chat has expired', 'chat_expired');
  const msg = await env.DB.prepare('SELECT * FROM trip_messages WHERE id = ? AND trip_id = ?').bind(msgId, tripId).first();
  if (!msg) return fail(404, 'Message not found', 'not_found');
  if (msg.sender_user_id !== auth.user.id) {
    return fail(403, 'Only the sender can delete this message', 'forbidden');
  }
  const now = nowMs();
  // Hard delete: remove the message row from D1 and its photo from R2.
  await env.DB.prepare('DELETE FROM trip_messages WHERE id = ? AND trip_id = ?').bind(msgId, tripId).run();
  await releaseTripReceiptIfUnused(env, tripId, msg.receipt_key);
  await tripBroadcast(env, tripId, { type: 'chat_deleted', id: msgId, deleted_at: now });
  return json({ data: { id: msgId, deleted: true, deleted_at: now } });
}

async function handleTripPresence(env, auth, tripId) {
  await requireTripMember(env, tripId, auth.user.id);
  const online = new Set();
  if (env.TRIP_ROOMS) {
    try {
      const stub = env.TRIP_ROOMS.get(env.TRIP_ROOMS.idFromName(tripId));
      const response = await stub.fetch('https://trip-room/presence', { method: 'GET' });
      if (response.ok) {
        const payload = await response.json();
        for (const id of payload.online || []) online.add(id);
      }
    } catch { /* fall back to heartbeat data */ }
  }
  // App heartbeat: any member active in the app within the last 2 minutes.
  try {
    const { results = [] } = await env.DB.prepare(
      `SELECT tm.user_id FROM trip_members tm
         JOIN users u ON u.id = tm.user_id
        WHERE tm.trip_id = ? AND tm.user_id IS NOT NULL AND tm.is_guest = 0
          AND u.deleted_at IS NULL AND u.is_active = 1 AND u.last_seen_at >= ?`
    ).bind(tripId, nowMs() - 2 * 60 * 1000).all();
    for (const row of results) if (row.user_id) online.add(row.user_id);
  } catch { /* ignore */ }
  return json({ data: { online: [...online] } });
}

async function handleWsTicket(request, env, auth, tripId) {
  await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return fail(410, 'This trip chat has expired', 'chat_expired');
  const member = await getTripMember(env, tripId, auth.user.id);
  const exp = Math.floor(Date.now() / 1000) + 300;
  const ticket = await signJwt(env, {
    sub: auth.user.id, sid: 'ws', trip_id: tripId,
    name: member.display_name || auth.user.name || 'Member', exp,
  });
  return json({ data: { ticket, expires_at: exp * 1000 } });
}

/**
 * WebSocket handshake. Browsers cannot send the Authorization header on a
 * WebSocket request, so this route validates the short-lived ws ticket before
 * the normal API auth gate and builds the member identity from the ticket.
 */
export async function handleTripWsConnection(request, env, tripId, url) {
  const ticket = url.searchParams.get('ticket') || '';
  let payload = null;
  try {
    payload = await verifyJwt(env, ticket);
  } catch { /* invalid */ }
  if (!payload || payload.sid !== 'ws' || !payload.sub || payload.trip_id !== tripId) {
    return fail(401, 'Invalid or expired chat ticket', 'invalid_ws_ticket');
  }
  const user = await env.DB.prepare('SELECT id, name, role, is_active FROM users WHERE id = ? AND deleted_at IS NULL')
    .bind(payload.sub).first();
  if (!user) return fail(401, 'Your account no longer exists', 'account_deleted');
  if (!Number(user.is_active)) return fail(403, 'This account is suspended. Contact an administrator.', 'account_suspended');
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  if (isTripClosed(trip)) return fail(410, 'This trip chat has expired', 'chat_expired');
  const member = await requireTripMember(env, tripId, user.id);
  if (!env.TRIP_ROOMS) return fail(503, 'Live chat is not available right now', 'chat_unavailable');
  const stub = env.TRIP_ROOMS.get(env.TRIP_ROOMS.idFromName(tripId));
  const headers = new Headers(request.headers);
  headers.set('Upgrade', 'websocket');
  headers.set('Connection', 'Upgrade');
  headers.set('x-trip-user-id', user.id);
  headers.set('x-trip-user-name', member.display_name || user.name || 'Member');
  headers.set('x-trip-id', tripId);
  return stub.fetch(`https://trip-room/ws`, { method: 'GET', headers });
}

/** Structured report data backing the PDF/Excel exporters. */
async function handleTripReport(env, auth, tripId) {
  const member = await requireTripMember(env, tripId, auth.user.id);
  const trip = await getTrip(env, tripId);
  if (!trip) return fail(404, 'Trip not found', 'not_found');
  const payload = await tripPayload(env, trip, auth.user.id, member);
  return json({ data: payload });
}

/* ---------------------------------- routes --------------------------------- */

export async function handleTripsRequest(request, env, path, auth, deps) {
  const method = request.method;
  const userId = auth.user.id;
  const url = new URL(request.url);

  if (path === '/api/trips' && method === 'GET') {
    return json({ data: await tripListPayload({ env, userId, getEntitlements: deps.getEntitlements }) });
  }
  if (path === '/api/trips' && method === 'POST') {
    return handleTripCreate(request, env, auth, deps);
  }
  if (path === '/api/trips/join' && method === 'POST') {
    return handleTripJoin(request, env, auth);
  }
  if (path === '/api/notifications' && method === 'GET') {
    const { results = [] } = await env.DB.prepare(
      'SELECT * FROM trip_notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50'
    ).bind(userId).all();
    return json({ data: { notifications: results, unread: results.filter((row) => !row.read_at).length } });
  }
  if (path === '/api/notifications/read' && method === 'POST') {
    const body = await readJson(request);
    const now = nowMs();
    if (body.id) {
      await env.DB.prepare('UPDATE trip_notifications SET read_at = ? WHERE id = ? AND user_id = ?')
        .bind(now, String(body.id), userId).run();
    } else {
      await env.DB.prepare('UPDATE trip_notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
        .bind(now, userId).run();
    }
    return json({ data: { read: true } });
  }

  let match = path.match(/^\/api\/trips\/([^/]+)$/);
  if (match) {
    const tripId = decodeURIComponent(match[1]);
    if (method === 'GET') {
      const member = await requireTripMember(env, tripId, userId);
      const trip = await getTrip(env, tripId);
      if (!trip) return fail(404, 'Trip not found', 'not_found');
      return json({ data: await tripPayload(env, trip, userId, member) });
    }
    if (method === 'PATCH') return handleTripPatch(request, env, auth, tripId);
    if (method === 'DELETE') return handleTripDelete(request, env, auth, tripId);
  }

  match = path.match(/^\/api\/trips\/([^/]+)\/invites$/);
  if (match && method === 'POST') return handleTripInviteCreate(request, env, auth, decodeURIComponent(match[1]));
  match = path.match(/^\/api\/trips\/([^/]+)\/invites\/([^/]+)$/);
  if (match && method === 'DELETE') {
    return handleTripInviteRevoke(env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }
  match = path.match(/^\/api\/trips\/([^/]+)\/me$/);
  if (match && method === 'PATCH') return handleTripMePatch(request, env, auth, decodeURIComponent(match[1]));
  match = path.match(/^\/api\/trips\/([^/]+)\/members$/);
  if (match && method === 'POST') return handleGuestCreate(request, env, auth, decodeURIComponent(match[1]));
  match = path.match(/^\/api\/trips\/([^/]+)\/members\/([^/]+)$/);
  if (match && method === 'PATCH') {
    return handleMemberPatch(request, env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }
  if (match && method === 'DELETE') {
    return handleMemberDelete(env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }

  match = path.match(/^\/api\/trips\/([^/]+)\/transactions$/);
  if (match) {
    const tripId = decodeURIComponent(match[1]);
    if (method === 'POST') return handleTxCreate(request, env, auth, tripId);
    if (method === 'GET') {
      await requireTripMember(env, tripId, userId);
      const { results = [] } = await env.DB.prepare(
        'SELECT * FROM trip_transactions WHERE trip_id = ? AND deleted_at IS NULL ORDER BY tx_at DESC LIMIT 2000'
      ).bind(tripId).all();
      return json({ data: { transactions: results.map(sanitizeTx) } });
    }
  }
  match = path.match(/^\/api\/trips\/([^/]+)\/transactions\/([^/]+)$/);
  if (match) {
    const tripId = decodeURIComponent(match[1]);
    const txId = decodeURIComponent(match[2]);
    if (method === 'PATCH') return handleTxPatch(request, env, auth, tripId, txId);
    if (method === 'DELETE') return handleTxDelete(env, auth, tripId, txId);
  }

  match = path.match(/^\/api\/trips\/([^/]+)\/messages$/);
  if (match) {
    const tripId = decodeURIComponent(match[1]);
    if (method === 'GET') return handleMessagesGet(request, env, auth, tripId, url);
    if (method === 'POST') return handleMessagePost(request, env, auth, tripId);
  }
  match = path.match(/^\/api\/trips\/([^/]+)\/messages\/([^/]+)\/reaction$/);
  if (match && (method === 'PATCH' || method === 'POST')) {
    return handleMessageReaction(request, env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }
  match = path.match(/^\/api\/trips\/([^/]+)\/messages\/([^/]+)$/);
  if (match && method === 'DELETE') {
    return handleMessageDelete(env, auth, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  }

  match = path.match(/^\/api\/trips\/([^/]+)\/presence$/);
  if (match && method === 'GET') return handleTripPresence(env, auth, decodeURIComponent(match[1]));
  match = path.match(/^\/api\/trips\/([^/]+)\/ws-ticket$/);
  if (match && method === 'POST') return handleWsTicket(request, env, auth, decodeURIComponent(match[1]));
  match = path.match(/^\/api\/trips\/([^/]+)\/ws$/);
  if (match && method === 'GET') return handleTripWsConnection(request, env, decodeURIComponent(match[1]), url);
  match = path.match(/^\/api\/trips\/([^/]+)\/report$/);
  if (match && method === 'GET') return handleTripReport(env, auth, decodeURIComponent(match[1]));

  return fail(404, 'Not found', 'not_found');
}

/**
 * Hourly cron:
 * - 72h / 24h expiry warnings to all members.
 * - At expiry: close chat (history stays readable) and email the PDF report to every member.
 * - 24h after expiry: archive the trip (read-only, moderator can delete).
 * - 30 days after archiving: remove the trip from D1 and R2 automatically.
 */
export async function runTripCron(env, now = nowMs()) {
  if (!env?.DB) return { checked: 0, expired: 0, warned: 0, reported: 0, archived: 0, deleted: 0 };
  const { results = [] } = await env.DB.prepare(
    "SELECT * FROM trips WHERE status IN ('active', 'chat_expired')"
  ).all();
  let expired = 0;
  let warned = 0;
  let reported = 0;
  let archived = 0;
  let deleted = 0;
  for (const original of results) {
    let trip = { ...original };
    const tripId = trip.id;
    const remaining = Number(trip.valid_until) - now;
    try {
      if (remaining > 0 && trip.status === 'active') {
        if (remaining <= 72 * 3600 * 1000 && remaining > 24 * 3600 * 1000 && !trip.warned_72h_at) {
          await env.DB.prepare('UPDATE trips SET warned_72h_at = ?, updated_at = ? WHERE id = ?').bind(now, now, tripId).run();
          await notifyTripMembers(env, trip, {
            kind: 'expiry_72h',
            title: 'WalletTrip expires in 3 days',
            body: `The trip "${trip.name}" expires in 3 days. Its PDF report will be emailed to every member and the group chat will close automatically.`,
            now, email: true,
          });
          warned += 1;
        }
        if (remaining <= 24 * 3600 * 1000 && !trip.warned_24h_at) {
          await env.DB.prepare('UPDATE trips SET warned_24h_at = ?, updated_at = ? WHERE id = ?').bind(now, now, tripId).run();
          await notifyTripMembers(env, trip, {
            kind: 'expiry_24h',
            title: 'WalletTrip expires tomorrow',
            body: `The trip "${trip.name}" expires in less than 24 hours. Its PDF report will be emailed to every member when it closes.`,
            now, email: true,
          });
          warned += 1;
        }
        continue;
      }

      // Close the trip at expiry. The chat history and ledger stay readable,
      // but no member (including the head) can add entries or messages.
      if (trip.status !== 'chat_expired') {
        if (env.TRIP_ROOMS) {
          try {
            const stub = env.TRIP_ROOMS.get(env.TRIP_ROOMS.idFromName(tripId));
            await stub.fetch('https://trip-room/expire-chat', { method: 'POST' });
          } catch { /* ignore */ }
        }
        await env.DB.prepare(
          "UPDATE trips SET status = 'chat_expired', chat_deleted_at = COALESCE(chat_deleted_at, ?), updated_at = ? WHERE id = ?"
        ).bind(now, now, tripId).run();
        trip = { ...trip, status: 'chat_expired', chat_deleted_at: trip.chat_deleted_at || now };
        await notifyTripMembers(env, trip, {
          kind: 'chat_deleted',
          title: 'WalletTrip closed',
          body: `The trip "${trip.name}" reached its expiry date and is now read-only. The chat history and ledger remain available to read. The PDF report is being emailed to every member.`,
          now, email: false,
        });
        expired += 1;
      }

      // Email the PDF report once to every registered member.
      if (!trip.report_mailed_at) {
        const reportResult = await sendTripReportEmails(env, trip, now);
        if (reportResult.sent > 0) reported += 1;
        if (reportResult.ok) trip.report_mailed_at = now;
      }

      // Archive 24 hours after expiry. Archived trips stay visible in the list
      // as read-only entries and a moderator can delete them.
      if (!trip.archived_at && now >= Number(trip.valid_until) + TRIP_ARCHIVE_AFTER_MS) {
        await env.DB.prepare(
          'UPDATE trips SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL'
        ).bind(now, now, tripId).run();
        trip.archived_at = now;
        await notifyTripMembers(env, trip, {
          kind: 'trip_archived',
          title: 'WalletTrip archived',
          body: `The trip "${trip.name}" is archived and read-only. A moderator can delete it now, or it will be removed automatically 30 days after archiving.`,
          now, email: false,
        });
        archived += 1;
      }

      // Delete the archived trip from D1 and R2 after 30 days.
      if (trip.archived_at && now >= Number(trip.archived_at) + TRIP_DELETE_AFTER_MS) {
        await purgeTrip(env, tripId, now);
        deleted += 1;
      }
    } catch (error) {
      console.warn('Trip cron item failed:', error?.message || error);
    }
  }
  return { checked: results.length, expired, warned, reported, archived, deleted };
}

/** True when a user may upload or read a trip R2 object. */
export async function canAccessTripReceipt(env, tripId, userId, { write = false } = {}) {
  if (!tripId || !userId) return false;
  const row = await env.DB.prepare(
    'SELECT id FROM trip_members WHERE trip_id = ? AND user_id = ? AND is_guest = 0'
  ).bind(tripId, userId).first();
  if (!row) return false;
  if (write) {
    const trip = await getTrip(env, tripId);
    if (!trip || isTripClosed(trip)) return false;
  }
  return true;
}
