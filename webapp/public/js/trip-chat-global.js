/**
 * Global floating trip chat head.
 *
 * Visible on every app page for a signed-in user who has at least one active
 * trip. It shows unread chat messages across trips and opens the trip chat.
 */

import { getTripState, getActiveUserId } from './db-offline.js';
import { t, localizeDigits } from './i18n.js';
import { navigate } from './router.js';

function seenKey(userId, tripId) {
  return `wp_trip_chat_seen_${userId}_${tripId}`;
}

function currentPath() {
  return window.location.pathname.replace(/\/+$/, '') || '/';
}

function isChatScreen() {
  return document.body.classList.contains('is-chat-open');
}

export async function refreshGlobalChatHead() {
  const button = document.getElementById('global-chat-head');
  const badge = document.getElementById('global-chat-badge');
  if (!button) return;
  const userId = getActiveUserId();
  const path = currentPath();
  const hiddenPage = !userId || path === '/auth'
    || document.body.classList.contains('is-auth')
    || document.body.classList.contains('is-onboarding')
    || isChatScreen();
  if (hiddenPage) {
    button.hidden = true;
    return;
  }

  let state;
  try { state = await getTripState(); } catch { button.hidden = true; return; }
  const trips = state.trips || [];
  const members = state.members || [];
  const messages = state.messages || [];
  const notifications = state.notifications || [];

  const tripIds = trips
    .filter((trip) => trip && trip.status !== 'chat_expired'
      && members.some((member) => member.trip_id === trip.id && member.user_id === userId && !Number(member.is_guest || 0)))
    .map((trip) => trip.id);
  if (!tripIds.length) {
    button.hidden = true;
    return;
  }

  const currentMatch = path.match(/^\/trip\/([^/]+)$/);
  const currentTripId = currentMatch ? decodeURIComponent(currentMatch[1]) : '';
  const unreadByTrip = new Map();
  const latestUnreadTs = new Map();
  let total = 0;

  for (const tripId of tripIds) {
    const otherTs = messages
      .filter((msg) => msg && msg.trip_id === tripId && !msg.deleted_at
        && msg.sender_user_id && msg.sender_user_id !== userId)
      .map((msg) => Number(msg.client_ts || msg.created_at || 0));
    const notifTs = notifications
      .filter((row) => row && row.trip_id === tripId
        && (row.kind === 'chat_message' || row.kind === 'chat_reaction') && !row.read_at)
      .map((row) => Number(row.created_at || 0));
    const allTs = [...otherTs, ...notifTs];
    const latest = allTs.length ? Math.max(...allTs) : 0;
    let seenRaw = null;
    try { seenRaw = localStorage.getItem(seenKey(userId, tripId)); } catch { /* ignore */ }
    if (seenRaw === null) {
      try { localStorage.setItem(seenKey(userId, tripId), String(latest)); } catch { /* ignore */ }
      seenRaw = String(latest);
    }
    const seen = Number(seenRaw || 0);
    const messageUnread = otherTs.filter((ts) => ts > seen);
    const notifUnread = notifTs.filter((ts) => ts > seen);
    const count = Math.max(messageUnread.length, notifUnread.length);
    if (count > 0) {
      unreadByTrip.set(tripId, count);
      latestUnreadTs.set(tripId, Math.max(0, ...messageUnread, ...notifUnread));
      total += count;
    }
  }

  // Prefer the trip with the newest unread message, then the current trip,
  // then the trip updated most recently.
  const unreadTrips = [...unreadByTrip.keys()].sort((a, b) => (latestUnreadTs.get(b) || 0) - (latestUnreadTs.get(a) || 0));
  let targetTripId = unreadTrips[0]
    || (currentTripId && tripIds.includes(currentTripId) ? currentTripId : '');
  if (!targetTripId) {
    const sorted = trips
      .filter((trip) => tripIds.includes(trip.id))
      .sort((a, b) => Number(b.updated_at || b.created_at || 0) - Number(a.updated_at || a.created_at || 0));
    targetTripId = sorted[0]?.id || tripIds[0];
  }

  button.hidden = false;
  button.dataset.targetTrip = targetTripId || '';
  const label = total > 0 ? `${t('trip.tabChat')} — ${t('trip.newMessages')}` : t('trip.tabChat');
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
  if (badge) {
    badge.hidden = total <= 0;
    badge.textContent = total > 1 ? localizeDigits(String(total)) : '';
  }
}

export function initGlobalChatHead() {
  const button = document.getElementById('global-chat-head');
  if (!button || button.dataset.bound === '1') return;
  button.dataset.bound = '1';
  button.addEventListener('click', () => {
    const tripId = button.dataset.targetTrip || '';
    if (!tripId) return;
    const path = currentPath();
    const encoded = encodeURIComponent(tripId);
    if (path === `/trip/${encoded}` && typeof window.__wpTripOpenChat === 'function') {
      window.__wpTripOpenChat();
      return;
    }
    window.__wpOpenChatTripId = tripId;
    navigate(`/trip/${encoded}`);
  });

  const refresh = () => { refreshGlobalChatHead().catch(() => {}); };
  window.addEventListener('wp:synced', refresh);
  window.addEventListener('wp:changed', refresh);
  window.addEventListener('wp:route-rendered', refresh);
  window.addEventListener('wp:chat-updated', refresh);
  window.addEventListener('wp:lang-changed', refresh);
  window.addEventListener('wp:profile-changed', refresh);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });
  window.setInterval(() => {
    if (document.visibilityState === 'visible') refresh();
  }, 15_000);
  refresh();
}
