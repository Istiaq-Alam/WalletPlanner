/**
 * Insight notifications.
 *
 * API routes, channel registration (browser Web Push + Android FCM), the
 * "What stands out" phrase builder and the scheduled sender.
 */

import { sendWebPush } from './webpush.js';
import { sendFcm, fcmConfigured } from './fcm.js';

export const DEFAULT_NOTIFICATION_TIMES = ['08:00', '11:00', '12:00', '16:00', '19:00', '22:00'];
const LEGACY_NOTIFICATION_TIMES = ['11:00', '12:00', '16:00', '19:00', '22:00'];
const GLOBAL_NOTIFICATION_TIMES_KEY = 'admin_notification_times';
const MAX_NOTIFICATION_TIMES = 8;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const encoder = new TextEncoder();

function pad2(value) {
  return String(value).padStart(2, '0');
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function fail(status, message, code = 'bad_request') {
  return json({ error: { code, message } }, status);
}

function parseNotificationTimes(value) {
  let list = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    const text = String(item ?? '').trim();
    if (!TIME_RE.test(text)) return null;
    if (!out.includes(text)) out.push(text);
    if (out.length > MAX_NOTIFICATION_TIMES) return null;
  }
  return out;
}

/** Turn a stored setting into a clean array. Invalid data gets the defaults. */
export function normalizeNotificationTimes(value, fallback = DEFAULT_NOTIFICATION_TIMES) {
  const parsed = parseNotificationTimes(value);
  if (parsed === null) return fallback.slice();
  if (parsed.length === LEGACY_NOTIFICATION_TIMES.length && parsed.every((time, index) => time === LEGACY_NOTIFICATION_TIMES[index])) {
    return DEFAULT_NOTIFICATION_TIMES.slice();
  }
  return parsed;
}

/** True for a valid JSON list of HH:MM times. */
export function notificationTimesAreValid(value) {
  return parseNotificationTimes(value) !== null;
}

/** Times saved by an admin apply to every user and to new devices. */
export async function getGlobalNotificationTimes(env) {
  try {
    const row = await env.DB.prepare('SELECT value FROM app_meta WHERE key = ?')
      .bind(GLOBAL_NOTIFICATION_TIMES_KEY).first();
    if (row?.value) {
      const parsed = normalizeNotificationTimes(row.value, []);
      if (parsed.length) return parsed;
    }
  } catch {
    // A missing app_meta row or table falls back to the defaults.
  }
  return DEFAULT_NOTIFICATION_TIMES.slice();
}

/** Store the global times and copy them to every existing settings row. */
export async function saveGlobalNotificationTimes(env, value, now = Date.now()) {
  const times = parseNotificationTimes(value);
  if (times === null || !times.length) return null;
  const serialized = JSON.stringify(times);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).bind(GLOBAL_NOTIFICATION_TIMES_KEY, serialized, now),
    env.DB.prepare('UPDATE settings SET notification_times = ?, updated_at = ? WHERE deleted_at IS NULL')
      .bind(serialized, now),
  ]);
  const row = await env.DB.prepare('SELECT COUNT(*) AS total FROM settings WHERE deleted_at IS NULL').first();
  return { times, updated: Number(row?.total || 0) };
}

export function validTimeZone(value) {
  const zone = String(value || '').trim();
  if (!zone || zone.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function notificationLang(value) {
  return String(value || '').toLowerCase().startsWith('bn') ? 'bn' : 'en';
}

/**
 * Send one immediate push to every browser subscription and Android device
 * of one user. Used for live trip chat messages.
 */
export async function sendUserPush(env, userId, { title, body, url = '/', tag = '' }, { respectPreference = true } = {}) {
  if (!userId) return { sent: 0, web: 0, android: 0, ios: 0, channels: 0, configured: false };
  const webReady = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
  const nativeReady = fcmConfigured(env);
  const configured = webReady || nativeReady;
  if (!configured) return { sent: 0, web: 0, android: 0, ios: 0, channels: 0, configured: false };
  if (respectPreference) {
    // The general settings switch turns off every app notification.
    const pref = await env.DB.prepare(
      'SELECT notifications_enabled FROM settings WHERE user_id = ? AND deleted_at IS NULL'
    ).bind(userId).first().catch(() => null);
    if (Number(pref?.notifications_enabled || 0) !== 1) {
      return { sent: 0, web: 0, android: 0, ios: 0, channels: 0, configured, disabled: true };
    }
  }
  // Count every registered device, even if this runtime has no FCM secret.
  // That way another runtime (the push Worker) can retry the send.
  const [subResult, deviceResult] = await Promise.all([
    env.DB.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').bind(userId).all(),
    env.DB.prepare('SELECT * FROM push_devices WHERE user_id = ?').bind(userId).all(),
  ]);
  const channels = (subResult.results || []).length + (deviceResult.results || []).length;
  let web = 0;
  let android = 0;
  let ios = 0;
  const pushTag = tag || `wp-push-${Date.now()}`;
  for (const subscription of (webReady ? (subResult.results || []) : [])) {
    const payload = {
      title, body, tag: pushTag, url,
      icon: '/icons/icon-192.png',
      badge: '/icons/favicon-32.png',
    };
    try {
      const res = await sendWebPush(env, subscription, payload);
      if (res.ok) {
        web += 1;
        await env.DB.prepare('UPDATE push_subscriptions SET last_success_at = ? WHERE id = ?')
          .bind(Date.now(), subscription.id).run().catch(() => {});
      } else if (res.gone) {
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(subscription.id).run();
      }
    } catch (error) {
      console.warn('Trip chat web push failed:', error?.message || error);
    }
  }
  for (const device of (nativeReady ? (deviceResult.results || []) : [])) {
    try {
      const res = await sendFcm(env, device.token, {
        title, body, data: { url, tag: pushTag }, tag: pushTag, platform: device.platform,
      });
      if (res.ok) {
        if (device.platform === 'ios') ios += 1;
        else android += 1;
        await env.DB.prepare('UPDATE push_devices SET last_success_at = ? WHERE id = ?')
          .bind(Date.now(), device.id).run().catch(() => {});
      } else if (res.gone) {
        await env.DB.prepare('DELETE FROM push_devices WHERE id = ?').bind(device.id).run();
      }
    } catch (error) {
      console.warn('Trip chat device push failed:', error?.message || error);
    }
  }
  return { sent: web + android + ios, web, android, ios, channels, configured: true };
}

/** Log key that stops a chat push from being sent twice (now and by cron). */
function chatPushLogKey(notificationId) {
  return `chat:${notificationId}`;
}

/**
 * Remove a stored trip notification once its push was sent to the member.
 * A failure keeps the row so the cron retry can send it later.
 */
async function deleteSentTripNotification(env, notificationId, userId) {
  if (!notificationId || !userId || !env?.DB) return;
  try {
    await env.DB.prepare('DELETE FROM trip_notifications WHERE id = ? AND user_id = ?')
      .bind(notificationId, userId).run();
  } catch { /* keep going */ }
}

/** Send one chat push and record it so the cron retry does not duplicate it. */
export async function sendChatPush(env, { notificationId, userId, title, body, url = '/', tag = '' }) {
  if (!userId) return { sent: 0, delivered: false };
  if (notificationId && env?.DB) {
    try {
      const logged = await env.DB.prepare(
        'SELECT 1 AS found FROM notification_log WHERE user_id = ? AND slot_key = ?'
      ).bind(userId, chatPushLogKey(notificationId)).first();
      if (logged) {
        await deleteSentTripNotification(env, notificationId, userId);
        return { sent: 0, already: true };
      }
    } catch { /* log table missing: send anyway */ }
  }
  const result = await sendUserPush(env, userId, { title, body, url, tag });
  const delivered = Number(result.sent || 0) > 0;
  // Delivery is finished when at least one device got it, or when the member
  // has no registered device at all. Missing push secrets stay for the cron.
  const finished = delivered || (result.configured && !Number(result.channels || 0));
  if (notificationId && env?.DB) {
    if (delivered) {
      await env.DB.prepare(
        `INSERT INTO notification_log (user_id, slot_key, sent_at, channels)
         VALUES (?, ?, ?, ?) ON CONFLICT(user_id, slot_key) DO NOTHING`
      ).bind(userId, chatPushLogKey(notificationId), Date.now(), result.sent).run().catch(() => {});
    }
    if (finished) await deleteSentTripNotification(env, notificationId, userId);
  }
  return { ...result, delivered, finished };
}

/**
 * Cron fallback for group chat push: the Pages API may not have push secrets,
 * so the push Worker (which has VAPID/FCM secrets) delivers any unread chat
 * notifications that were not pushed immediately.
 */
export async function runChatPushQueue(env, now = Date.now()) {
  const webReady = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
  const nativeReady = fcmConfigured(env);
  if (!webReady && !nativeReady) return { skipped: true, reason: 'not_configured', sent: 0 };
  const since = now - 15 * 60 * 1000;
  let rows = [];
  try {
    // Chat alerts follow the general notification switch for every user.
    const result = await env.DB.prepare(
      `SELECT n.id, n.user_id, n.trip_id, n.kind, n.title, n.body, n.created_at,
              COALESCE(t.name, 'Trip') AS trip_name
         FROM trip_notifications n
         LEFT JOIN trips t ON t.id = n.trip_id
        WHERE n.kind IN ('chat_message', 'chat_reaction') AND n.read_at IS NULL AND n.created_at >= ?
          AND EXISTS (
            SELECT 1 FROM users u WHERE u.id = n.user_id
              AND u.deleted_at IS NULL AND u.is_active = 1
          )
          AND EXISTS (
            SELECT 1 FROM settings s WHERE s.user_id = n.user_id
              AND s.deleted_at IS NULL AND s.notifications_enabled = 1
          )
          AND NOT EXISTS (
            SELECT 1 FROM notification_log l
             WHERE l.user_id = n.user_id AND l.slot_key = 'chat:' || n.id
          )
          AND NOT EXISTS (SELECT 1 FROM deleted_trips d WHERE d.trip_id = n.trip_id)
        ORDER BY n.created_at ASC LIMIT 100`
    ).bind(since).all();
    rows = result.results || [];
  } catch { return { skipped: false, sent: 0 }; }

  let sent = 0;
  for (const row of rows) {
    const bodyText = String(row.body || '').slice(0, 180);
    let delivered = 0;
    let failed = false;
    let channels = 0;
    try {
      const res = await sendUserPush(env, row.user_id, {
        title: row.kind === 'chat_reaction'
          ? `${row.trip_name} · New reaction`
          : `${row.trip_name} · New message`,
        body: bodyText,
        url: row.trip_id ? `/trip/${row.trip_id}` : '/trips',
        tag: row.trip_id ? `wp-trip-chat-${row.trip_id}` : `wp-chat-${row.id}`,
      });
      delivered = res.sent || 0;
      channels = Number(res.channels || 0);
      if (res.configured && channels > 0 && delivered === 0) failed = true;
    } catch (error) {
      failed = true;
      console.warn('Chat push queue send failed:', error?.message || error);
    }
    sent += delivered;
    if (!failed) {
      // Push is done for this member: log it and delete the stored row.
      if (env?.DB) {
        await env.DB.prepare(
          `INSERT INTO notification_log (user_id, slot_key, sent_at, channels)
           VALUES (?, ?, ?, ?) ON CONFLICT(user_id, slot_key) DO NOTHING`
        ).bind(row.user_id, chatPushLogKey(row.id), now, delivered).run().catch(() => {});
        await deleteSentTripNotification(env, row.id, row.user_id);
      }
    }
  }
  await env.DB.prepare('DELETE FROM notification_log WHERE sent_at < ?')
    .bind(now - 14 * 24 * 60 * 60 * 1000).run().catch(() => {});
  return { skipped: false, checked: rows.length, sent };
}

/* ------------------------------- endpoints -------------------------------- */

async function sha256Hex(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(String(value))));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

/** Routes under /api/notifications/*. Caller already authenticated the user. */
export async function handleNotificationRoutes(request, env, path, auth) {
  const method = request.method;
  const userId = auth.user.id;

  if (path === '/api/notifications/config' && method === 'GET') {
    return json({
      data: {
        web_push: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
        vapid_public_key: String(env.VAPID_PUBLIC_KEY || ''),
        android_push: fcmConfigured(env),
        defaults: { times: await getGlobalNotificationTimes(env) },
      },
    });
  }

  if (path === '/api/notifications/subscribe' && method === 'POST') {
    const body = await readBody(request);
    const sub = body?.subscription;
    const endpoint = String(sub?.endpoint || '').trim();
    const p256dh = String(sub?.keys?.p256dh || '').trim();
    const authSecret = String(sub?.keys?.auth || '').trim();
    if (!/^https?:\/\//i.test(endpoint) || endpoint.length > 2048) {
      return fail(422, 'Invalid push endpoint', 'bad_subscription');
    }
    if (!p256dh || !authSecret || p256dh.length > 512 || authSecret.length > 128) {
      return fail(422, 'Invalid push keys', 'bad_subscription');
    }
    const now = Date.now();
    const id = `sub_${(await sha256Hex(endpoint)).slice(0, 20)}`;
    const lang = notificationLang(body?.lang);
    const userAgent = String(body?.user_agent || request.headers.get('user-agent') || '').slice(0, 240);
    await env.DB.prepare(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, lang, user_agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
         lang = excluded.lang, user_agent = excluded.user_agent, updated_at = excluded.updated_at`
    ).bind(id, userId, endpoint, p256dh, authSecret, lang, userAgent, now, now).run();
    return json({ data: { subscribed: true } });
  }

  if (path === '/api/notifications/unsubscribe' && method === 'POST') {
    const body = await readBody(request);
    const endpoint = String(body?.endpoint || '').trim();
    if (!endpoint) return fail(422, 'Missing push endpoint', 'bad_subscription');
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
      .bind(userId, endpoint).run();
    return json({ data: { subscribed: false } });
  }

  if (path === '/api/notifications/device' && method === 'POST') {
    const body = await readBody(request);
    const token = String(body?.token || '').trim();
    const platform = String(body?.platform || '').trim().toLowerCase();
    if (!token || token.length > 4096) return fail(422, 'Missing device token', 'bad_device');
    if (platform !== 'android' && platform !== 'ios') return fail(422, 'Unsupported push platform', 'bad_platform');
    const now = Date.now();
    const tokenHash = await sha256Hex(token);
    const id = `dev_${tokenHash.slice(0, 20)}`;
    const lang = notificationLang(body?.lang);
    const deviceName = String(body?.device_name || '').slice(0, 120);
    await env.DB.prepare(
      `INSERT INTO push_devices (id, user_id, platform, token, token_hash, device_name, lang, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(token_hash) DO UPDATE SET
         user_id = excluded.user_id, token = excluded.token, platform = excluded.platform,
         device_name = excluded.device_name, lang = excluded.lang, updated_at = excluded.updated_at`
    ).bind(id, userId, platform, token, tokenHash, deviceName, lang, now, now).run();
    return json({ data: { registered: true } });
  }

  if (path === '/api/notifications/device/remove' && method === 'POST') {
    const body = await readBody(request);
    const token = String(body?.token || '').trim();
    if (token) {
      const tokenHash = await sha256Hex(token);
      await env.DB.prepare('DELETE FROM push_devices WHERE user_id = ? AND token_hash = ?')
        .bind(userId, tokenHash).run();
    } else {
      await env.DB.prepare('DELETE FROM push_devices WHERE user_id = ?').bind(userId).run();
    }
    return json({ data: { registered: false } });
  }

  if (path === '/api/notifications/test' && method === 'POST') {
    if (auth?.user?.role !== 'admin') {
      return fail(403, 'Admin access is required', 'forbidden');
    }
    const row = await env.DB.prepare(
      'SELECT locale, notifications_enabled FROM settings WHERE user_id = ? AND deleted_at IS NULL'
    ).bind(userId).first().catch(() => null);
    const copy = TEST_COPY[notificationLang(row?.locale)] || TEST_COPY.en;
    const result = await sendUserPush(env, userId, {
      title: copy.title,
      body: copy.body,
      url: '/',
      tag: `wp-test-${Date.now()}`,
    }, { respectPreference: false });
    if (!result.configured) {
      return fail(503, 'Notifications are not set up on the server yet', 'not_configured');
    }
    if (!Number(result.sent || 0) && Number(result.channels || 0) > 0) {
      return fail(502, 'Could not send the test notification', 'send_failed');
    }
    return json({ data: { sent: result.sent || 0, web: result.web || 0, android: result.android || 0, ios: result.ios || 0, channels: result.channels || 0 } });
  }

  if (path === '/api/notifications/channels' && method === 'GET') {
    const subs = await env.DB.prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id = ?')
      .bind(userId).first();
    const devices = await env.DB.prepare('SELECT COUNT(*) AS count FROM push_devices WHERE user_id = ?')
      .bind(userId).first();
    return json({
      data: {
        web: Number(subs?.count || 0),
        android: Number(devices?.count || 0),
        ios: Number(devices?.count || 0),
        web_push: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
        android_push: fcmConfigured(env),
        ios_push: fcmConfigured(env),
      },
    });
  }

  return null;
}

/* ------------------------------ phrase builder ---------------------------- */

const DEFAULT_CATEGORY_LABELS = {
  cat_salary: { en: 'Salary', bn: 'বেতন' },
  cat_pocket: { en: 'Pocket Money', bn: 'হাত খরচ' },
  cat_allowance: { en: 'Allowance', bn: 'ভাতা' },
  cat_gift_in: { en: 'Gifts In', bn: 'উপহার (আয়)' },
  cat_food: { en: 'Food & Drink', bn: 'খাবার ও পানীয়' },
  cat_groceries: { en: 'Groceries', bn: 'মুদি সামগ্রী' },
  cat_utilities: { en: 'Utility Bills', bn: 'ইউটিলিটি বিল' },
  cat_transport: { en: 'Transport', bn: 'যাতায়াত' },
  cat_school: { en: 'School', bn: 'স্কুল' },
  cat_fun: { en: 'Fun & Games', bn: 'মজা ও খেলাধুলা' },
  cat_health: { en: 'Health', bn: 'স্বাস্থ্য' },
  cat_shopping: { en: 'Shopping', bn: 'কেনাকাটা' },
  cat_savings: { en: 'Savings', bn: 'সঞ্চয়' },
  cat_mrt_recharge: { en: 'MRT Recharge', bn: 'এমআরটি রিচার্জ' },
};

const CURRENCY_SYMBOLS = {
  BDT: '৳', INR: '₹', PKR: 'Rs', LKR: 'Rs', NPR: 'रू', BTN: 'Nu.', MVR: 'Rf', AFN: '؋',
  CNY: '¥', JPY: '¥', KRW: '₩', KPW: '₩', HKD: 'HK$', TWD: 'NT$', MNT: '₮',
  IDR: 'Rp', PHP: '₱', SGD: 'S$', MYR: 'RM', THB: '฿', VND: '₫', KHR: '៛', LAK: '₭',
  MMK: 'K', BND: 'B$', KZT: '₸', KGS: 'сом', TJS: 'SM', TMT: 'm', UZS: "so'm",
  AED: 'د.إ', SAR: 'SR', QAR: 'QR', KWD: 'KD', BHD: 'BD', OMR: 'RO', JOD: 'JD',
  ILS: '₪', LBP: 'ل.ل', SYP: '£S', IQD: 'ع.د', IRR: '﷼', YER: '﷼', TRY: '₺',
  AZN: '₼', AMD: '֏', GEL: '₾', RUB: '₽', USD: '$', EUR: '€', GBP: '£', NGN: '₦',
  BRL: 'R$', AUD: 'A$', CAD: 'C$',
};
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'KPW', 'IDR', 'VND', 'KHR', 'LAK', 'MMK']);
const THREE_DECIMAL = new Set(['KWD', 'BHD', 'OMR', 'JOD', 'IQD']);
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

function localizeDigits(text, lang) {
  if (lang !== 'bn') return text;
  return String(text).replace(/[0-9]/g, (digit) => BN_DIGITS[Number(digit)]);
}

function formatMoney(minor, settings, lang) {
  const currency = String(settings?.currency || 'BDT').toUpperCase();
  const decimals = ZERO_DECIMAL.has(currency) ? 0 : THREE_DECIMAL.has(currency) ? 3 : 2;
  const value = (Number(minor) || 0) / 10 ** decimals;
  const symbol = CURRENCY_SYMBOLS[currency] || `${currency} `;
  const sign = value < 0 ? '-' : '';
  const locale = lang === 'bn' ? 'bn-BD' : (String(settings?.locale || '').startsWith('en') ? settings.locale : 'en-US');
  let body;
  try {
    body = new Intl.NumberFormat(locale, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(Math.abs(value));
  } catch {
    body = Math.abs(value).toFixed(decimals);
  }
  return `${sign}${localizeDigits(symbol, lang)}${localizeDigits(body, lang)}`;
}

function formatShortDate(ts, timeZone, lang) {
  try {
    return new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-US', {
      timeZone, month: 'short', day: 'numeric',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

const TIME_ZONE_FORMATTERS = new Map();

function zonedFormatter(timeZone) {
  let formatter = TIME_ZONE_FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    TIME_ZONE_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

function zonedParts(timeZone, ts) {
  const values = {};
  for (const part of zonedFormatter(timeZone).formatToParts(new Date(ts))) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour,
    minute: values.minute,
    dateKey: `${values.year}-${pad2(values.month)}-${pad2(values.day)}`,
    timeKey: `${pad2(values.hour)}:${pad2(values.minute)}`,
    monthKey: `${values.year}-${pad2(values.month)}`,
  };
}

function defaultCategoryLabel(id, row, lang) {
  const seeded = DEFAULT_CATEGORY_LABELS[id];
  if (seeded && (!row || row.name === seeded.en)) return seeded[lang] || seeded.en;
  return row?.name || (lang === 'bn' ? 'অন্যান্য' : 'Other');
}

const PHRASES = {
  en: {
    title: 'What stands out',
    topShare: ({ name, amount, percent }) => `${name} takes the largest share: ${amount}, or ${percent}% of spending.`,
    spendingUp: ({ percent }) => `Spending is up ${percent}% from last month.`,
    spendingDown: ({ percent }) => `Spending is down ${percent}% from last month.`,
    spendingLevel: () => 'Spending is about the same as last month.',
    spendingNew: () => 'This month has spending, but last month had none to compare.',
    covered: ({ amount }) => `Income covered spending with ${amount} left over.`,
    passed: ({ amount }) => `Spending passed income by ${amount}. Check the caps in Budgets.`,
    savingsRate: ({ percent }) => `You kept ${percent}% of your income as savings.`,
    overspentRate: ({ percent }) => `Your spending was ${percent}% more than your income.`,
    topIncome: ({ name, amount, percent }) => `${name} is your main income: ${amount}, or ${percent}% of income.`,
    dailyAvg: ({ amount }) => `You spend about ${amount} a day this month.`,
    biggestExpense: ({ name, amount }) => `Your largest single expense was ${name} at ${amount}.`,
    topDay: ({ date, amount }) => `Your highest spending day was ${date}: ${amount}.`,
    noSpendDays: ({ count, days }) => `You had ${count} of ${days} days without spending.`,
    targetReached: ({ amount }) => `You reached your monthly savings target by ${amount}.`,
    targetProgress: ({ saved, target }) => `You saved ${saved} of your ${target} monthly savings target.`,
    budgetOver: ({ amount, cap }) => `You are over your ${cap} month budget by ${amount}.`,
    budgetNear: ({ percent, amount }) => `You used ${percent}% of your month budget. ${amount} is left.`,
    empty: () => 'Add a transaction to see what stands out.',
    reminder: 'Log today’s income and expenses in WalletPlanner.',
  },
  bn: {
    title: 'যা চোখে পড়ে',
    topShare: ({ name, amount, percent }) => `${name}-এর অংশ সবচেয়ে বেশি: ${amount}, অর্থাৎ খরচের ${percent}%।`,
    spendingUp: ({ percent }) => `গত মাসের চেয়ে খরচ ${percent}% বেড়েছে।`,
    spendingDown: ({ percent }) => `গত মাসের চেয়ে খরচ ${percent}% কমেছে।`,
    spendingLevel: () => 'গত মাসের মতোই খরচ চলছে।',
    spendingNew: () => 'এই মাসে খরচ আছে, কিন্তু তুলনার জন্য গত মাসে কোনো খরচ ছিল না।',
    covered: ({ amount }) => `খরচ আয়ের মধ্যে ছিল, ${amount} উদ্বৃত্ত রয়েছে।`,
    passed: ({ amount }) => `খরচ আয়কে ${amount} ছাড়িয়ে গেছে। বাজেটে সীমা দেখুন।`,
    savingsRate: ({ percent }) => `আপনি আয়ের ${percent}% সঞ্চয় করেছেন।`,
    overspentRate: ({ percent }) => `আপনার খরচ আয়ের চেয়ে ${percent}% বেশি ছিল।`,
    topIncome: ({ name, amount, percent }) => `${name} আপনার প্রধান আয়: ${amount}, অর্থাৎ আয়ের ${percent}%।`,
    dailyAvg: ({ amount }) => `এই মাসে আপনি দিনে গড়ে প্রায় ${amount} খরচ করেন।`,
    biggestExpense: ({ name, amount }) => `আপনার সবচেয়ে বড় একটি খরচ ছিল ${name}, ${amount}।`,
    topDay: ({ date, amount }) => `সবচেয়ে বেশি খরচের দিন ছিল ${date}: ${amount}।`,
    noSpendDays: ({ count, days }) => `${days} দিনের মধ্যে ${count} দিনে আপনার কোনো খরচ হয়নি।`,
    targetReached: ({ amount }) => `আপনি মাসিক সঞ্চয় লক্ষ্য ${amount} ছাড়িয়ে গেছেন।`,
    targetProgress: ({ saved, target }) => `মাসিক সঞ্চয় লক্ষ্য ${target}-এর মধ্যে আপনি ${saved} সঞ্চয় করেছেন।`,
    budgetOver: ({ amount, cap }) => `${cap} মাসের বাজেটের চেয়ে আপনি ${amount} বেশি খরচ করেছেন।`,
    budgetNear: ({ percent, amount }) => `আপনি মাসের বাজেটের ${percent}% ব্যবহার করেছেন। বাকি ${amount}।`,
    empty: () => 'কী আলাদা তা দেখতে একটি লেনদেন যোগ করুন।',
    reminder: 'আজকের আয় ও ব্যয় WalletPlanner-এ যোগ করুন।',
  },
};

function totalsFor(rows) {
  let income = 0;
  let expense = 0;
  for (const row of rows) {
    const amount = Number(row.amount_minor) || 0;
    if (row.type === 'income') income += amount;
    else if (row.type === 'expense') expense += amount;
  }
  return { income, expense, saved: income - expense };
}

function renderInsights(data, lang) {
  const p = PHRASES[lang] || PHRASES.en;
  const money = (minor) => formatMoney(minor, data.settings, lang);
  const num = (value) => localizeDigits(value, lang);
  const out = [];
  const cur = totalsFor(data.currentRows);
  const prev = totalsFor(data.previousRows);
  const expenses = data.currentRows.filter((row) => row.type === 'expense');
  const incomes = data.currentRows.filter((row) => row.type === 'income');

  if (cur.expense > 0) {
    const byCategory = new Map();
    for (const row of expenses) {
      byCategory.set(row.category_id, (byCategory.get(row.category_id) || 0) + (Number(row.amount_minor) || 0));
    }
    const top = [...byCategory.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top) {
      const name = defaultCategoryLabel(top[0], data.categories.get(top[0]), lang);
      out.push(p.topShare({
        name, amount: money(top[1]), percent: num(Math.round((top[1] / cur.expense) * 100)),
      }));
    }
  }

  if (prev.expense > 0) {
    const change = ((cur.expense - prev.expense) / prev.expense) * 100;
    if (Math.abs(change) < 3) out.push(p.spendingLevel());
    else if (change > 0) out.push(p.spendingUp({ percent: num(Math.round(change)) }));
    else out.push(p.spendingDown({ percent: num(Math.round(Math.abs(change))) }));
  } else if (cur.expense > 0) {
    out.push(p.spendingNew());
  }

  if (cur.saved >= 0 && cur.income > 0) out.push(p.covered({ amount: money(cur.saved) }));
  else if (cur.saved < 0) out.push(p.passed({ amount: money(-cur.saved) }));

  if (cur.income > 0) {
    const percent = Math.round((Math.abs(cur.saved) / cur.income) * 100);
    out.push(cur.saved >= 0
      ? p.savingsRate({ percent: num(percent) })
      : p.overspentRate({ percent: num(percent) }));
    const byIncome = new Map();
    for (const row of incomes) {
      byIncome.set(row.category_id, (byIncome.get(row.category_id) || 0) + (Number(row.amount_minor) || 0));
    }
    const topIncome = [...byIncome.entries()].sort((a, b) => b[1] - a[1])[0];
    if (topIncome) {
      const name = defaultCategoryLabel(topIncome[0], data.categories.get(topIncome[0]), lang);
      out.push(p.topIncome({
        name, amount: money(topIncome[1]), percent: num(Math.round((topIncome[1] / cur.income) * 100)),
      }));
    }
  }

  if (cur.expense > 0) {
    const days = Math.max(Number(data.local.day) || 1, 1);
    out.push(p.dailyAvg({ amount: money(Math.round(cur.expense / days)) }));
    const biggest = expenses.reduce((best, row) => (
      (Number(row.amount_minor) || 0) > (Number(best.amount_minor) || 0) ? row : best
    ), expenses[0]);
    if (biggest) {
      const note = String(biggest.note || '').trim();
      const name = note || defaultCategoryLabel(biggest.category_id, data.categories.get(biggest.category_id), lang);
      out.push(p.biggestExpense({ name, amount: money(biggest.amount_minor) }));
    }
    const byDay = new Map();
    for (const row of expenses) {
      const parts = zonedParts(data.timeZone, Number(row.transaction_at));
      const dayKey = parts.dateKey;
      const entry = byDay.get(dayKey) || { at: Number(row.transaction_at), total: 0 };
      entry.total += Number(row.amount_minor) || 0;
      byDay.set(dayKey, entry);
    }
    const topDay = [...byDay.values()].sort((a, b) => b.total - a.total)[0];
    if (topDay) {
      const date = formatShortDate(topDay.at, data.timeZone, lang);
      if (date) out.push(p.topDay({ date, amount: money(topDay.total) }));
    }
    out.push(p.noSpendDays({ count: num(Math.max(days - byDay.size, 0)), days: num(days) }));
  }

  if (data.savingsTarget > 0) {
    if (cur.saved >= data.savingsTarget) {
      out.push(p.targetReached({ amount: money(cur.saved - data.savingsTarget) }));
    } else if (cur.saved > 0) {
      out.push(p.targetProgress({ saved: money(cur.saved), target: money(data.savingsTarget) }));
    }
  }

  if (data.budgetCap > 0) {
    if (cur.expense > data.budgetCap) {
      out.push(p.budgetOver({ amount: money(cur.expense - data.budgetCap), cap: money(data.budgetCap) }));
    } else if (cur.expense / data.budgetCap >= 0.85) {
      out.push(p.budgetNear({
        percent: num(Math.round((cur.expense / data.budgetCap) * 100)),
        amount: money(data.budgetCap - cur.expense),
      }));
    }
  }

  if (!out.length) out.push(p.empty());
  return { title: p.title, phrases: out, reminder: p.reminder };
}

async function loadInsightData(env, userId, settings, local, now) {
  const timeZone = settings.notification_timezone;
  const curMonth = local.monthKey;
  const prevDate = new Date(Date.UTC(local.year, local.month - 2, 1));
  const prevMonth = `${prevDate.getUTCFullYear()}-${pad2(prevDate.getUTCMonth() + 1)}`;

  const since = now - 65 * 24 * 60 * 60 * 1000;
  const txResult = await env.DB.prepare(
    `SELECT type, category_id, amount_minor, note, transaction_at
       FROM transactions
      WHERE user_id = ? AND deleted_at IS NULL AND transaction_at >= ? AND transaction_at <= ?`
  ).bind(userId, since, now + 24 * 60 * 60 * 1000).all();
  const rows = txResult.results || [];

  const categories = new Map();
  const catResult = await env.DB.prepare(
    `SELECT id, name, type FROM categories
      WHERE deleted_at IS NULL AND (user_id = ? OR (user_id IS NULL AND is_default = 1))`
  ).bind(userId).all();
  for (const row of catResult.results || []) categories.set(row.id, { ...row });
  const overrideResult = await env.DB.prepare(
    'SELECT category_id, name, type FROM category_overrides WHERE user_id = ?'
  ).bind(userId).all();
  for (const row of overrideResult.results || []) {
    const base = categories.get(row.category_id) || { id: row.category_id };
    categories.set(row.category_id, { ...base, name: row.name, type: row.type });
  }

  const currentRows = [];
  const previousRows = [];
  for (const row of rows) {
    const month = zonedParts(timeZone, Number(row.transaction_at)).monthKey;
    if (month === curMonth) currentRows.push(row);
    else if (month === prevMonth) previousRows.push(row);
  }

  let budget = await env.DB.prepare(
    `SELECT amount_minor FROM budgets
      WHERE user_id = ? AND deleted_at IS NULL AND year = ? AND month = ?
      ORDER BY updated_at DESC LIMIT 1`
  ).bind(userId, local.year, local.month).first();
  if (!budget) {
    budget = await env.DB.prepare(
      `SELECT amount_minor FROM budgets
        WHERE user_id = ? AND deleted_at IS NULL AND is_every_month = 1
        ORDER BY updated_at DESC LIMIT 1`
    ).bind(userId).first();
  }

  return {
    settings,
    local,
    timeZone,
    currentRows,
    previousRows,
    categories,
    budgetCap: Number(budget?.amount_minor || 0),
    savingsTarget: Number(settings.monthly_savings_target_minor || 0),
  };
}

/* ------------------------------ scheduled send ---------------------------- */

function randomItem(list) {
  if (!Array.isArray(list) || !list.length) return '';
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return list[buffer[0] % list.length];
}

function notificationPayload(phrase, insightTitle, slotKey) {
  return {
    title: insightTitle,
    body: phrase,
    tag: `wp-insight-${slotKey}`,
    url: '/analytics',
    icon: '/icons/icon-192.png',
    badge: '/icons/favicon-32.png',
  };
}

const TEST_COPY = {
  en: {
    title: 'WalletPlanner test',
    body: 'Notifications are working. Tap to add today’s income and expenses.',
  },
  bn: {
    title: 'ওয়ালেটপ্ল্যানার পরীক্ষা',
    body: 'নোটিফিকেশন কাজ করছে। আজকের আয় ও ব্যয় যোগ করতে ট্যাপ করুন।',
  },
};

/**
 * Admin test push: send one test message to every registered browser
 * subscription and Android device of an active account.
 */
export async function sendTestNotifications(env, now = Date.now()) {
  const webReady = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
  const androidReady = fcmConfigured(env);
  if (!webReady && !androidReady) {
    return { skipped: true, reason: 'not_configured', sent: 0, web: 0, android: 0, failed: 0 };
  }
  const subResult = webReady
    ? await env.DB.prepare(
      `SELECT s.id, s.endpoint, s.p256dh, s.auth, s.lang
         FROM push_subscriptions s
         JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL AND u.is_active = 1
         JOIN settings st ON st.user_id = s.user_id AND st.deleted_at IS NULL AND st.notifications_enabled = 1`
    ).all()
    : { results: [] };
  const deviceResult = androidReady
    ? await env.DB.prepare(
      `SELECT d.id, d.token, d.lang, d.platform
         FROM push_devices d
         JOIN users u ON u.id = d.user_id AND u.deleted_at IS NULL AND u.is_active = 1
         JOIN settings st ON st.user_id = d.user_id AND st.deleted_at IS NULL AND st.notifications_enabled = 1`
    ).all()
    : { results: [] };
  const subscriptions = subResult.results || [];
  const devices = deviceResult.results || [];
  let web = 0;
  let android = 0;
  let ios = 0;
  const errors = [];
  const tag = `wp-test-${now}`;

  for (const subscription of subscriptions) {
    const copy = TEST_COPY[notificationLang(subscription.lang)] || TEST_COPY.en;
    const payload = {
      title: copy.title,
      body: copy.body,
      tag,
      url: '/',
      icon: '/icons/icon-192.png',
      badge: '/icons/favicon-32.png',
    };
    try {
      const res = await sendWebPush(env, subscription, payload);
      if (res.ok) web += 1;
      else if (res.gone) {
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(subscription.id).run();
      } else errors.push({ channel: 'web', status: res.status });
    } catch (error) {
      errors.push({ channel: 'web', error: error?.message || String(error) });
    }
  }

  for (const device of devices) {
    const copy = TEST_COPY[notificationLang(device.lang)] || TEST_COPY.en;
    try {
      const res = await sendFcm(env, device.token, {
        title: copy.title,
        body: copy.body,
        data: { url: '/', slot: tag },
        tag,
        platform: device.platform,
      });
      if (res.ok) {
        if (device.platform === 'ios') ios += 1;
        else android += 1;
      } else if (res.gone) {
        await env.DB.prepare('DELETE FROM push_devices WHERE id = ?').bind(device.id).run();
      } else if (!res.skipped) errors.push({ channel: device.platform || 'android', status: res.status, error: res.error });
    } catch (error) {
      errors.push({ channel: device.platform || 'android', error: error?.message || String(error) });
    }
  }

  if (errors.length) console.warn('Test notification errors:', JSON.stringify(errors.slice(0, 10)));
  return { skipped: false, sent: web + android + ios, web, android, ios, failed: errors.length };
}

/**
 * Run by the cron Worker every minute. Each user has local times and one
 * timezone; a slot is logged once so retries never duplicate a message.
 */
export async function runScheduledPush(env, now = Date.now()) {
  const webReady = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
  const androidReady = fcmConfigured(env);
  if (!webReady && !androidReady) return { skipped: true, reason: 'not_configured', sent: 0 };

  const result = await env.DB.prepare(
    `SELECT s.user_id, s.notification_times, s.notification_timezone, s.currency, s.locale,
            s.monthly_savings_target_minor
       FROM settings s
       JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL AND u.is_active = 1
      WHERE s.deleted_at IS NULL AND s.notifications_enabled = 1
        AND s.notification_timezone IS NOT NULL AND s.notification_timezone != ''`
  ).all();
  const settingsRows = result.results || [];
  let sent = 0;
  const errors = [];

  for (const settings of settingsRows) {
    const userId = settings.user_id;
    const timeZone = String(settings.notification_timezone || '').trim();
    if (!validTimeZone(timeZone)) continue;

    const local = zonedParts(timeZone, now);
    const times = normalizeNotificationTimes(settings.notification_times);
    const slotIndex = times.indexOf(local.timeKey);
    if (slotIndex === -1) continue;

    const slotKey = `${local.dateKey}|${local.timeKey}`;
    const logged = await env.DB.prepare(
      'SELECT 1 AS found FROM notification_log WHERE user_id = ? AND slot_key = ?'
    ).bind(userId, slotKey).first();
    if (logged) continue;

    const [subResult, deviceResult] = await Promise.all([
      webReady
        ? env.DB.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').bind(userId).all()
        : Promise.resolve({ results: [] }),
      androidReady
        ? env.DB.prepare('SELECT * FROM push_devices WHERE user_id = ?').bind(userId).all()
        : Promise.resolve({ results: [] }),
    ]);
    const subscriptions = subResult.results || [];
    const devices = deviceResult.results || [];
    if (!subscriptions.length && !devices.length) continue;

    const insightData = await loadInsightData(env, userId, settings, local, now);
    const cache = new Map();
    const phraseFor = (lang) => {
      const code = notificationLang(lang);
      if (!cache.has(code)) cache.set(code, renderInsights(insightData, code));
      const rendered = cache.get(code);
      const phrase = randomItem(rendered.phrases);
      const body = rendered.reminder ? `${phrase} ${rendered.reminder}` : phrase;
      return { title: rendered.title, body };
    };

    let delivered = 0;

    for (const subscription of subscriptions) {
      const phrase = phraseFor(subscription.lang);
      const payload = notificationPayload(phrase.body, phrase.title, slotKey);
      try {
        const res = await sendWebPush(env, subscription, payload);
        if (res.ok) {
          delivered += 1;
          await env.DB.prepare('UPDATE push_subscriptions SET last_success_at = ? WHERE id = ?')
            .bind(now, subscription.id).run();
        } else if (res.gone) {
          await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(subscription.id).run();
        } else {
          errors.push({ channel: 'web', user: userId, status: res.status });
        }
      } catch (error) {
        errors.push({ channel: 'web', user: userId, error: error?.message || String(error) });
      }
    }

    for (const device of devices) {
      const phrase = phraseFor(device.lang);
      try {
        const res = await sendFcm(env, device.token, {
          title: phrase.title,
          body: phrase.body,
          data: { url: '/analytics', slot: slotKey },
          tag: `wp-insight-${slotKey}`,
          platform: device.platform,
        });
        if (res.ok) {
          delivered += 1;
          await env.DB.prepare('UPDATE push_devices SET last_success_at = ? WHERE id = ?')
            .bind(now, device.id).run();
        } else if (res.gone) {
          await env.DB.prepare('DELETE FROM push_devices WHERE id = ?').bind(device.id).run();
        } else if (!res.skipped) {
          errors.push({ channel: device.platform || 'android', user: userId, status: res.status, error: res.error });
        }
      } catch (error) {
        errors.push({ channel: device.platform || 'android', user: userId, error: error?.message || String(error) });
      }
    }

    await env.DB.prepare(
      `INSERT INTO notification_log (user_id, slot_key, sent_at, channels)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, slot_key) DO NOTHING`
    ).bind(userId, slotKey, now, delivered).run();
    sent += delivered;
  }

  if (errors.length) console.warn('Notification send errors:', JSON.stringify(errors.slice(0, 10)));
  // Keep the log small; old slots are only needed to avoid same-day duplicates.
  await env.DB.prepare('DELETE FROM notification_log WHERE sent_at < ?')
    .bind(now - 14 * 24 * 60 * 60 * 1000).run().catch(() => {});

  return { skipped: false, users: settingsRows.length, sent, errors: errors.length };
}

/* --------------------------- release update push -------------------------- */

const GITHUB_RELEASE_API = 'https://api.github.com/repos/Istiaq-Alam/WalletPlanner/releases/latest';
const RELEASE_CHECK_INTERVAL = 5 * 60 * 1000;
const RELEASE_CHECK_KEY = 'release_check_at';
const RELEASE_VERSION_KEY = 'release_latest_version';
const RELEASE_ETAG_KEY = 'release_etag';

const RELEASE_COPY = {
  en: {
    title: 'WalletPlanner update available',
    body: 'Version {version} is ready. Tap to update the app.',
  },
  bn: {
    title: 'WalletPlanner আপডেট উপলব্ধ',
    body: 'সংস্করণ {version} প্রস্তুত। অ্যাপ আপডেট করতে ট্যাপ করুন।',
  },
};

function compareReleaseVersions(left, right) {
  const parse = (value) => String(value || '').trim().replace(/^v/i, '').split('+')[0]
    .match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  const a = parse(left) ? parse(left).slice(1, 4).map((part) => Number(part) || 0) : [0, 0, 0];
  const b = parse(right) ? parse(right).slice(1, 4).map((part) => Number(part) || 0) : [0, 0, 0];
  for (let index = 0; index < 3; index += 1) {
    if (a[index] > b[index]) return 1;
    if (a[index] < b[index]) return -1;
  }
  return 0;
}

async function readAppMeta(env, key) {
  try {
    const row = await env.DB.prepare('SELECT value FROM app_meta WHERE key = ?').bind(key).first();
    return row?.value ?? null;
  } catch {
    return null;
  }
}

async function writeAppMeta(env, key, value, now) {
  try {
    await env.DB.prepare(
      `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).bind(key, String(value), now).run();
  } catch { /* keep going */ }
}

/**
 * Poll the latest GitHub release every few minutes. When a new version is
 * published, push an update notification to every user who enabled app
 * notifications. The notification opens the in-app updater when tapped.
 */
export async function runReleaseUpdatePush(env, now = Date.now()) {
  const webReady = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
  const nativeReady = fcmConfigured(env);
  if (!webReady && !nativeReady) return { skipped: true, reason: 'not_configured', sent: 0 };
  const lastCheck = Number(await readAppMeta(env, RELEASE_CHECK_KEY) || 0);
  if (lastCheck && now - lastCheck < RELEASE_CHECK_INTERVAL) {
    return { skipped: true, reason: 'throttled', sent: 0 };
  }

  let response;
  try {
    const headers = {
      accept: 'application/vnd.github+json',
      'user-agent': 'WalletPlanner-Notifications',
    };
    const etag = await readAppMeta(env, RELEASE_ETAG_KEY);
    if (etag) headers['if-none-match'] = etag;
    response = await fetch(GITHUB_RELEASE_API, { headers });
  } catch (error) {
    console.warn('Release check failed:', error?.message || error);
    return { skipped: true, reason: 'fetch_failed', sent: 0 };
  }
  await writeAppMeta(env, RELEASE_CHECK_KEY, now, now);
  if (response.status === 304) return { skipped: true, reason: 'not_modified', sent: 0 };
  if (!response.ok) {
    console.warn('Release check failed:', response.status);
    return { skipped: true, reason: 'http_error', status: response.status, sent: 0 };
  }

  let release;
  try {
    release = await response.json();
  } catch {
    return { skipped: true, reason: 'bad_json', sent: 0 };
  }
  const version = String(release?.tag_name || '').trim().replace(/^v/i, '');
  if (!version) return { skipped: true, reason: 'no_tag', sent: 0 };
  const etag = response.headers.get('etag');
  if (etag) await writeAppMeta(env, RELEASE_ETAG_KEY, etag, now);

  const previous = await readAppMeta(env, RELEASE_VERSION_KEY);
  if (!previous) {
    // First run records the current release without notifying existing users.
    await writeAppMeta(env, RELEASE_VERSION_KEY, version, now);
    return { skipped: false, initialized: true, version, sent: 0 };
  }
  if (compareReleaseVersions(version, previous) <= 0) {
    return { skipped: false, unchanged: true, version, sent: 0 };
  }

  let users = [];
  try {
    const result = await env.DB.prepare(
      `SELECT s.user_id, s.locale
         FROM settings s
         JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL AND u.is_active = 1
        WHERE s.deleted_at IS NULL AND s.notifications_enabled = 1`
    ).all();
    users = result.results || [];
  } catch {
    return { skipped: true, reason: 'db_error', sent: 0 };
  }

  let sent = 0;
  let failed = 0;
  for (const user of users) {
    const copy = RELEASE_COPY[notificationLang(user.locale)] || RELEASE_COPY.en;
    try {
      const result = await sendUserPush(env, user.user_id, {
        title: copy.title,
        body: copy.body.replace('{version}', version),
        url: '/?update=1',
        tag: `wp-release-${version}`,
      });
      sent += Number(result.sent || 0);
    } catch (error) {
      failed += 1;
      console.warn('Release update push failed:', error?.message || error);
    }
  }
  await writeAppMeta(env, RELEASE_VERSION_KEY, version, now);
  return { skipped: false, version, users: users.length, sent, failed };
}

