/**
 * Client bridge for insight notifications.
 *
 * Browser users get Web Push through the service worker. The Android app
 * exposes window.WalletPlannerPush, which registers the FCM token with the
 * same Cloudflare API. Both channels use the same server message.
 */

import { getSettings, saveSettings, getActiveUserId } from './db-offline.js';
import { currentLanguage } from './i18n.js';
import { request, isOnline } from './api.js';

export const DEFAULT_NOTIFICATION_TIMES = ['08:00', '11:00', '12:00', '16:00', '19:00', '22:00'];
const LEGACY_NOTIFICATION_TIMES = ['11:00', '12:00', '16:00', '19:00', '22:00'];

export function parseNotificationTimes(value) {
  let list = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value);
    } catch {
      return DEFAULT_NOTIFICATION_TIMES.slice();
    }
  }
  if (!Array.isArray(list)) return DEFAULT_NOTIFICATION_TIMES.slice();
  const out = [];
  for (const item of list) {
    const text = String(item ?? '').trim();
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(text) && !out.includes(text)) out.push(text);
  }
  if (out.length === LEGACY_NOTIFICATION_TIMES.length && out.every((value, index) => value === LEGACY_NOTIFICATION_TIMES[index])) {
    return DEFAULT_NOTIFICATION_TIMES.slice();
  }
  return out.length ? out : DEFAULT_NOTIFICATION_TIMES.slice();
}

export function currentTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function hasNativePush() {
  return Boolean(window.WalletPlannerPush && typeof window.WalletPlannerPush.requestPermission === 'function');
}

function nativeCall(method, params = {}) {
  const bridge = window.WalletPlannerPush;
  if (!bridge) return Promise.reject(Object.assign(new Error('unsupported'), { code: 'unsupported' }));
  const fn = bridge[method];
  if (typeof fn !== 'function') {
    return Promise.reject(Object.assign(new Error('unsupported'), { code: 'unsupported' }));
  }
  return Promise.resolve(fn(params)).catch((error) => {
    const code = typeof error === 'string' ? error : (error?.code || error?.message || 'failed');
    throw Object.assign(new Error(code), { code });
  });
}

function urlBase64ToUint8Array(value) {
  const padded = `${String(value).replace(/-/g, '+').replace(/_/g, '/')}${'='.repeat((4 - (String(value).length % 4)) % 4)}`;
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function errorCode(error) {
  return String(error?.code || error?.name || error?.message || 'failed');
}

async function config() {
  const response = await request('/api/notifications/config');
  return response?.data || {};
}

function nativePlatformHint() {
  return window.WalletPlannerUpdate?.platform === 'ios' ? 'ios' : 'android';
}

function nativePlatformFor(status) {
  const platform = String(status?.platform || '').toLowerCase();
  if (platform === 'ios' || platform === 'android') return platform;
  return nativePlatformHint();
}

async function registerNativeDevice({ ask = true } = {}) {
  let status = await nativeCall('getStatus').catch(() => null);
  if (ask && (!status || status.permission === 'default')) {
    status = await nativeCall('requestPermission').catch(() => status);
  }
  const permission = status?.permission || 'default';
  if (permission !== 'granted') {
    if (ask) throw Object.assign(new Error('permission_denied'), { code: 'permission_denied' });
    return null;
  }
  const token = String(status?.token || '').trim() || String((await nativeCall('getToken'))?.token || '').trim();
  if (!token) {
    if (ask) throw Object.assign(new Error('no_token'), { code: 'no_token' });
    return null;
  }
  const platform = nativePlatformFor(status);
  await request('/api/notifications/device', {
    method: 'POST',
    body: {
      token,
      platform,
      lang: currentLanguage(),
      device_name: `${platform === 'ios' ? 'iOS' : 'Android'} · WalletPlanner App`,
    },
  });
  return { channel: platform, token, platform };
}

async function registerNative() {
  return registerNativeDevice({ ask: true });
}

async function currentWebSubscription() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const registration = await navigator.serviceWorker.ready;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

async function registerWeb(initialInfo) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
  }
  const info = initialInfo || await config();
  if (!info.web_push || !info.vapid_public_key) {
    throw Object.assign(new Error('not_configured'), { code: 'not_configured' });
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw Object.assign(new Error('permission_denied'), { code: 'permission_denied' });
  }
  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(info.vapid_public_key),
    });
  }
  await request('/api/notifications/subscribe', {
    method: 'POST',
    body: {
      subscription: subscription.toJSON(),
      lang: currentLanguage(),
      user_agent: navigator.userAgent,
    },
  });
  return { channel: 'web', subscription };
}

/** Turn on notifications for this device and save the enabled setting. */
export async function enableNotifications() {
  if (!isOnline()) throw Object.assign(new Error('offline'), { code: 'offline' });
  if (!getActiveUserId()) throw Object.assign(new Error('unauthorized'), { code: 'unauthorized' });
  let info = null;
  try { info = await config(); } catch { /* native registration can still continue */ }
  const result = hasNativePush() ? await registerNative() : await registerWeb(info);
  const current = getSettings();
  let times = parseNotificationTimes(current.notification_times);
  const globalTimes = info?.defaults?.times;
  if (Array.isArray(globalTimes) && globalTimes.length
    && JSON.stringify(times) === JSON.stringify(DEFAULT_NOTIFICATION_TIMES)) {
    times = parseNotificationTimes(globalTimes);
  }
  saveSettings({
    notifications_enabled: 1,
    notification_times: JSON.stringify(times),
    notification_timezone: currentTimeZone(),
  });
  return result;
}

/** Send one test notification to this user's registered devices. */
export async function generateNotification() {
  if (!isOnline()) throw Object.assign(new Error('offline'), { code: 'offline' });
  const response = await request('/api/notifications/test', { method: 'POST', body: {} });
  return response?.data || {};
}

/** Turn notifications off and remove this device from the sender list. */
export async function disableNotifications() {
  try {
    if (hasNativePush()) {
      const status = await nativeCall('getStatus').catch(() => null);
      const token = String(status?.token || '').trim();
      if (token) {
        await request('/api/notifications/device/remove', {
          method: 'POST',
          body: { token },
        }).catch(() => {});
      }
    } else {
      const subscription = await currentWebSubscription();
      if (subscription) {
        await request('/api/notifications/unsubscribe', {
          method: 'POST',
          body: { endpoint: subscription.endpoint },
        }).catch(() => {});
        await subscription.unsubscribe().catch(() => {});
      }
    }
  } finally {
    saveSettings({ notifications_enabled: 0 });
  }
}

/** Best-effort removal before sign out, so a shared device stops getting alerts. */
export async function removeDeviceFromNotifications() {
  if (!getActiveUserId() || !isOnline()) return;
  try {
    if (hasNativePush()) {
      const status = await nativeCall('getStatus').catch(() => null);
      const token = String(status?.token || '').trim();
      if (token) {
        await request('/api/notifications/device/remove', { method: 'POST', body: { token } }).catch(() => {});
      }
    } else {
      const subscription = await currentWebSubscription();
      if (subscription) {
        await request('/api/notifications/unsubscribe', {
          method: 'POST',
          body: { endpoint: subscription.endpoint },
        }).catch(() => {});
      }
    }
  } catch { /* sign out must still work */ }
}

/** Re-register an existing permission/token, or update language and timezone. */
export async function initNotifications() {
  if (!getActiveUserId() || !isOnline()) return;
  const settings = getSettings();
  const timeZone = currentTimeZone();
  if (timeZone && settings.notification_timezone !== timeZone) {
    saveSettings({ notification_timezone: timeZone });
  }
  // The general switch controls every notification: insights, chat, trips
  // and app release updates.
  if (hasNativePush()) {
    if (Number(settings.notifications_enabled) !== 1) return;
    try {
      await registerNativeDevice({ ask: true });
    } catch { /* permission denied or offline: try again next start */ }
    return;
  }
  if (!settings.notifications_enabled) return;
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      const subscription = await currentWebSubscription();
      if (subscription) {
        await request('/api/notifications/subscribe', {
          method: 'POST',
          body: {
            subscription: subscription.toJSON(),
            lang: currentLanguage(),
            user_agent: navigator.userAgent,
          },
        });
      }
    }
  } catch { /* offline or server not configured: try again next start */ }
}

/** A native token refresh or sign-in asks the web layer to re-register. */
export async function syncNativePushToken(token) {
  if (!token || !getActiveUserId() || !isOnline()) return;
  // The general switch turns off every notification channel.
  if (Number(getSettings().notifications_enabled) !== 1) return;
  try {
    const platform = nativePlatformHint();
    await request('/api/notifications/device', {
      method: 'POST',
      body: {
        token: String(token),
        platform,
        lang: currentLanguage(),
        device_name: `${platform === 'ios' ? 'iOS' : 'Android'} · WalletPlanner App`,
      },
    });
  } catch { /* try again next start */ }
}

export function notificationErrorKey(error) {
  const code = errorCode(error);
  if (code === 'permission_denied' || code === 'NotAllowedError') return 'settings.notificationsDenied';
  if (code === 'not_configured') return 'settings.notificationsNotConfigured';
  if (code === 'send_failed') return 'settings.notificationsSendFailed';
  if (code === 'forbidden') return 'settings.notificationsAdminOnly';
  if (code === 'unsupported') return 'settings.notificationsUnsupported';
  if (code === 'offline') return 'settings.notificationsOffline';
  return 'settings.notificationsFailed';
}

window.addEventListener('wp:native-push-token', (event) => {
  const token = event?.detail?.token || '';
  syncNativePushToken(token);
});
