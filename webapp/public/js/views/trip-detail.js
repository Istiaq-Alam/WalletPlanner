/**
 * WalletTrip detail: ledger, insights, live group chat and members/settings.
 * Every write is cached locally first and flushed through the trip queues, so
 * the screen keeps working offline. Chat merges by id and sorts by client_ts.
 */

import {
  escapeHtml, icon, toast, openSheet, closeSheet, confirmSheet, setBusy, fmtMoney, fmtDate,
  parseAmountToMinor, currencyName, todayInputValue, inputValueToMs, progressRing,
} from '../ui.js';
import { t, localizeDigits } from '../i18n.js';
import {
  getTripState, putTripLocalRow, removeTripLocalRow, cacheTripMessage, removeTripMessageLocal,
  queueTripTx, queueTripChat, updateTripChatOutboxItem, getTripChatOutbox, removeTripChatOutboxItems,
  getTripTxQueue, removeTripTxQueueItems, saveLocalFile, deleteLocalFile, getLocalFile,
  getActiveUserId, getActiveAccount,
} from '../db-offline.js';
import {
  request, isOnline, refreshTripDetail, refreshTripMessages, refreshTrips, syncNow,
  uploadReceipt, deleteReceipt, flushTripChatOutbox, receiptObjectUrl as fetchReceiptObjectUrl, forgetReceiptObject,
} from '../api.js';
import {
  tripSummary, tripMembers, tripTransactions, sortTripMessages, canManageTrip, TRIP_CATEGORY_DEFAULTS,
} from '../trip-store.js';
import { connectTripChat, disconnectTripChat, sendTripFrame, tripSocketStatus } from '../trip-ws.js';
import { exportTripPdf, exportTripExcel } from '../trip-report.js';
import { navigate } from '../router.js';
import { downloadBlobFile } from '../export-utils.js';
import { animateRings } from '../animate.js';
import { bindChatViewport } from '../chat-viewport.js';
import {
  CHAT_REACTIONS, parseReactions, summarizeReactions, toggleUserReaction,
  openReactionPopover, bindChatLongPress, closeReactionPopover, playReactionBurst,
} from '../chat-reactions.js';

const UUID = () => (crypto.randomUUID ? crypto.randomUUID() : `msg_${Date.now()}_${Math.random().toString(16).slice(2)}`);

let currentTripId = null;
let activeTab = 'ledger';
let chatDraft = '';
let lastTripTab = 'ledger';
let replyToId = null;
let replyPreview = '';
let presence = { online: new Set(), lastSeen: {} };
let wsHandler = null;
let wsStatusHandler = null;
let onboardingShownFor = '';
let tourShownFor = '';
let paintFn = null;
let repaintTimer = null;
let presenceTimer = null;
let chatPollTimer = null;
let chatPollBusy = false;
let chatScrollMemory = null;
let chatViewportCleanup = null;
let chatLongPressCleanup = null;
let chatReturnScroll = 0;
const deletedChatIds = new Set();

function closeChatViewport() {
  closeReactionPopover();
  if (chatLongPressCleanup) {
    chatLongPressCleanup();
    chatLongPressCleanup = null;
  }
  if (chatViewportCleanup) {
    chatViewportCleanup();
    chatViewportCleanup = null;
  }
}

function tripIdFromPath() {
  const match = window.location.pathname.match(/^\/trip\/([^/]+)\/?$/);
  if (!match || match[1] === 'join') return '';
  return decodeURIComponent(match[1]);
}

function money(minor, currency) {
  return fmtMoney(Number(minor) || 0, { currency });
}

function tripIsArchived(trip) {
  return Boolean(trip?.archived_at) || trip?.status === 'archived';
}

function tripIsClosed(trip) {
  if (!trip) return false;
  if (trip.archived_at || trip.status === 'chat_expired' || trip.status === 'archived') return true;
  const validUntil = Number(trip.valid_until || 0);
  return validUntil > 0 && validUntil <= Date.now();
}

function timeLabel(ms) {
  if (!ms) return '';
  try {
    return new Date(Number(ms)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

function lastSeenLabel(ms) {
  if (!ms) return t('trip.offline');
  const diff = Date.now() - Number(ms);
  if (diff < 60_000) return t('trip.justNow');
  if (diff < 3_600_000) return t('trip.minutesAgo', { count: localizeDigits(String(Math.round(diff / 60_000))) });
  if (diff < 86_400_000) return t('trip.hoursAgo', { count: localizeDigits(String(Math.round(diff / 3_600_000))) });
  return `${t('trip.lastSeen')} ${fmtDate(ms, 'short')}`;
}

function scheduleRepaint() {
  if (repaintTimer) return;
  repaintTimer = setTimeout(() => {
    repaintTimer = null;
    paintFn?.();
  }, 60);
}

function chatSeenKey(tripId) {
  try { return `wp_trip_chat_seen_${getActiveUserId()}_${tripId}`; } catch { return ''; }
}

function markChatSeen(tripId, extraTs = 0) {
  try {
    if (tripId) localStorage.setItem(chatSeenKey(tripId), String(Math.max(Date.now(), Number(extraTs) || 0)));
  } catch { /* ignore */ }
}

function memberAvatarUrl(member, userId) {
  const direct = member?.avatar_url || member?.user_avatar_url || '';
  if (/^https:\/\//.test(direct)) return direct;
  if (member?.user_id && member.user_id === userId) {
    const own = getActiveAccount()?.avatar || '';
    if (/^https:\/\//.test(own)) return own;
  }
  return '';
}

function memberAvatarHtml(name, avatarUrl, extraClass = '') {
  const cls = `trip-avatar${extraClass ? ` ${extraClass}` : ''}`;
  if (/^https:\/\//.test(avatarUrl || '')) {
    return `<span class="${cls}"><img src="${escapeHtml(avatarUrl)}" alt="" loading="lazy" decoding="async" /></span>`;
  }
  const initial = String(name || '?').trim().slice(0, 1).toUpperCase() || '?';
  return `<span class="${cls}" aria-hidden="true">${escapeHtml(initial)}</span>`;
}

async function hydratePhotoNode(node) {
  if (!node || node.dataset.photoDone) return;
  node.dataset.photoDone = '1';
  const key = node.dataset.photoKey;
  if (!key) return;
  try {
    let url = null;
    if (key.startsWith('loc_')) {
      const local = await getLocalFile(key);
      if (local?.blob) url = URL.createObjectURL(local.blob);
    } else {
      url = await fetchReceiptObjectUrl(key);
    }
    if (url) {
      node.innerHTML = `<img src="${url}" alt="${escapeHtml(t('trip.receiptPhoto'))}" loading="lazy" decoding="async" />`;
      const chatScroll = node.closest?.('#trip-chat-scroll');
      const img = node.querySelector('img');
      if (chatScroll && img) {
        // Keep the reader's place: follow the photo only when already at the bottom.
        img.addEventListener('load', () => {
          if (isNearChatBottom(chatScroll)) scrollChatToBottom(chatScroll);
        }, { once: true });
      }
    }
  } catch { /* keep placeholder */ }
}

/** Load receipt photos only when they are close to the screen. */
function hydratePhotos(root) {
  const nodes = [...(root?.querySelectorAll?.('[data-photo-key]') || [])];
  if (!nodes.length) return;
  if (!('IntersectionObserver' in window)) {
    nodes.forEach((node) => hydratePhotoNode(node));
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      hydratePhotoNode(entry.target);
    }
  }, { rootMargin: '140px' });
  nodes.forEach((node) => observer.observe(node));
}

function isPresenceOnline(userId, member = null) {
  if (!userId) return false;
  if (presence.online.has(userId)) return true;
  // The signed-in user is active while this app is open and online.
  if (userId === getActiveUserId() && (typeof navigator === 'undefined' || navigator.onLine !== false)) return true;
  // App heartbeat: active in the app within the last 2 minutes.
  const lastSeen = Number(member?.user_last_seen_at || 0);
  return lastSeen > 0 && Date.now() - lastSeen < 2 * 60_000;
}

function updatePresenceUi(root, ctx) {
  const memberList = tripMembers(ctx.trip.id, ctx.members);
  root.querySelectorAll('[data-presence-user]').forEach((node) => {
    const userId = node.dataset.presenceUser || '';
    const member = memberList.find((row) => row.user_id === userId);
    const online = isPresenceOnline(userId, member);
    const seen = presence.lastSeen[userId] || member?.last_seen_at;
    node.title = online ? t('trip.online') : lastSeenLabel(seen);
    node.classList.toggle('is-online', online);
    node.querySelector('.presence-dot')?.classList.toggle('is-online', online);
  });
  const onlineCount = memberList.filter((member) => isPresenceOnline(member.user_id, member)).length;
  root.querySelectorAll('[data-chat-online-count]').forEach((node) => {
    node.textContent = t('trip.onlineCount', { count: localizeDigits(String(onlineCount)) });
  });
}

function tripReactionLabels() {
  const labels = { menu: t('trip.reactMenu') };
  for (const meta of CHAT_REACTIONS) labels[meta.id] = t(`trip.${meta.labelKey}`);
  return labels;
}

function tripReactionBadgeHtml(msg, userId) {
  const summary = summarizeReactions(msg.reactions, userId);
  const chips = [];
  const parts = [];
  for (const meta of CHAT_REACTIONS) {
    const count = summary.counts[meta.id] || 0;
    if (!count) continue;
    const countText = localizeDigits(String(count));
    const label = t(`trip.${meta.labelKey}`);
    chips.push(`<button type="button" class="chat-react-chip is-${meta.id}${summary.mine === meta.id ? ' is-mine' : ''}" data-react-open="${meta.id}" aria-label="${escapeHtml(`${label} ${countText}`)}">${meta.emoji}<b>${countText}</b></button>`);
    parts.push(`${label} ${countText}`);
  }
  if (!chips.length) return '';
  return `<span class="chat-react-badge trip-react-badge" data-react-badge role="group" aria-label="${escapeHtml(parts.join(', '))}">${chips.join('')}</span>`;
}

/** Bottom sheet that lists the members who gave each reaction on a message. */
function openReactionListSheet({ trip, members, message }) {
  const memberList = tripMembers(trip.id, members);
  const userId = getActiveUserId();
  const summary = summarizeReactions(message.reactions, userId);
  const available = CHAT_REACTIONS.filter((meta) => (summary.counts[meta.id] || 0) > 0);
  if (!available.length) return;
  let active = 'all';
  const emojiById = new Map(CHAT_REACTIONS.map((meta) => [meta.id, meta.emoji]));
  const order = new Map(memberList.map((member, index) => [member.user_id, index]));
  const usersFor = (reactionId) => Object.entries(parseReactions(message.reactions))
    .filter(([, reaction]) => reactionId === 'all' || reaction === reactionId)
    .map(([id, reaction]) => {
      const member = memberList.find((row) => row.user_id === id);
      const isMe = id === userId;
      return {
        id,
        reaction,
        emoji: emojiById.get(reaction) || '',
        isMe,
        name: member?.display_name || (isMe ? t('trip.you') : t('trip.memberFallback')),
        avatar: memberAvatarUrl(member, userId),
      };
    })
    .sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999) || a.name.localeCompare(b.name));

  const totalCount = localizeDigits(String(summary.total || usersFor('all').length));
  const allLabel = t('trip.reactionsAll');
  const allTab = `<button type="button" class="chat-react-sheet-tab is-all" role="tab" data-react-tab="all" aria-selected="true" aria-label="${escapeHtml(`${allLabel} ${totalCount}`)}">
      <span class="chat-react-sheet-all-label">${escapeHtml(allLabel)}</span>
      <span class="chat-react-sheet-count">${totalCount}</span>
    </button>`;
  const tabHtml = available.map((meta) => {
    const count = localizeDigits(String(summary.counts[meta.id] || 0));
    const label = t(`trip.${meta.labelKey}`);
    return `<button type="button" class="chat-react-sheet-tab" role="tab" data-react-tab="${meta.id}" aria-selected="false" aria-label="${escapeHtml(`${label} ${count}`)}">
      <span class="chat-react-sheet-emoji" aria-hidden="true">${meta.emoji}</span>
      <span class="chat-react-sheet-count">${count}</span>
    </button>`;
  }).join('');

  openSheet({
    title: t('trip.reactionsTitle'),
    className: 'chat-react-list-sheet',
    backdropClassName: 'chat-react-backdrop',
    render: () => `
      <div class="chat-react-sheet-grab" aria-hidden="true"></div>
      <div class="sheet-head">
        <div>
          <h2 class="sheet-title">${escapeHtml(t('trip.reactionsTitle'))}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close')}</button>
      </div>
      <div class="chat-react-sheet-tabs" role="tablist" aria-label="${escapeHtml(t('trip.reactionsTitle'))}">${allTab}${tabHtml}</div>
      <div class="sheet-body chat-react-sheet-body" role="list" data-react-user-list></div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      const list = sheet.querySelector('[data-react-user-list]');
      const draw = () => {
        sheet.querySelectorAll('[data-react-tab]').forEach((tab) => {
          const on = tab.dataset.reactTab === active;
          tab.classList.toggle('is-active', on);
          tab.setAttribute('aria-selected', String(on));
        });
        const rows = usersFor(active);
        list.innerHTML = rows.map((row) => `
          <div class="chat-react-user" role="listitem">
            ${memberAvatarHtml(row.name, row.avatar, 'is-sm')}
            <div class="chat-react-user-name">
              <strong>${escapeHtml(row.name)}</strong>
              ${row.isMe ? `<span class="chat-react-you">${escapeHtml(t('trip.you'))}</span>` : ''}
            </div>
            <span class="chat-react-user-emoji" aria-hidden="true">${row.emoji}</span>
          </div>`).join('');
      };
      sheet.querySelector('.chat-react-sheet-tabs')?.addEventListener('click', (event) => {
        const tab = event.target.closest('[data-react-tab]');
        if (!tab) return;
        active = tab.dataset.reactTab;
        draw();
      });
      draw();
    },
  });
}

function chatMessageHtml(msg, memberList, userId, readOnly = false) {
  const own = msg.sender_user_id === userId;
  const senderMember = memberList.find((m) => m.user_id === msg.sender_user_id);
  const sender = msg.sender_name_snapshot || senderMember?.display_name || t('trip.memberFallback');
  const senderAvatar = memberAvatarUrl(senderMember, userId);
  const pending = msg.status === 'pending' || msg._pending;
  // Only the sender can delete a message, and nobody can change a closed trip.
  const canDelete = own && !readOnly;
  const reactionBadge = tripReactionBadgeHtml(msg, userId);
  return `
    <div class="trip-msg ${own ? 'is-own' : ''}" data-msg-id="${escapeHtml(msg.id)}" data-sender="${escapeHtml(msg.sender_user_id || '')}">
      ${memberAvatarHtml(sender, senderAvatar)}
      <div class="trip-msg-body">
        <div class="trip-msg-meta"><strong>${escapeHtml(own ? t('trip.you') : sender)}</strong><span>${escapeHtml(timeLabel(msg.client_ts))}${pending ? ` ${icon('clock', 12)}` : ''}</span></div>
        <div class="trip-msg-line">
          <div class="trip-msg-content">
            ${msg.reply_preview_snapshot || msg.reply_to_id ? `<div class="trip-msg-reply">${icon('repeat', 12)} ${escapeHtml(msg.reply_preview_snapshot || t('trip.replyPhoto'))}</div>` : ''}
            ${msg.body ? `<div class="trip-msg-bubble-wrap"><div class="trip-msg-bubble">${escapeHtml(msg.body)}</div>${msg.receipt_key ? '' : reactionBadge}</div>` : ''}
            ${msg.receipt_key ? `<div class="trip-msg-photo-wrap">
              <div class="trip-msg-photo" data-photo-key="${escapeHtml(msg.receipt_key)}">${icon('image', 20)}</div>
              ${reactionBadge}
            </div>
              ${!readOnly && canManageTrip(memberList.find((m) => m.user_id === userId)) ? `<button class="pill-action" type="button" data-log-expense="${escapeHtml(msg.receipt_key)}">${icon('receipt', 13)} ${escapeHtml(t('trip.logAsExpense'))}</button>` : ''}` : ''}
            ${!msg.body && !msg.receipt_key ? reactionBadge : ''}
          </div>
          ${readOnly ? '' : `<div class="trip-msg-actions">
            <button class="trip-msg-tool" type="button" data-reply-to="${escapeHtml(msg.id)}" aria-label="${escapeHtml(t('trip.reply'))}" title="${escapeHtml(t('trip.reply'))}">${icon('repeat', 14)}</button>
            ${canDelete ? `<button class="trip-msg-tool danger-text" type="button" data-delete-msg="${escapeHtml(msg.id)}" aria-label="${escapeHtml(t('common.delete'))}" title="${escapeHtml(t('common.delete'))}">${icon('trash', 14)}</button>` : ''}
          </div>`}
        </div>
      </div>
    </div>`;
}

/** Add one live chat message without rebuilding the whole trip screen. */
function isNearChatBottom(scroll) {
  if (!scroll) return true;
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 96;
}

function scrollChatToBottom(scroll) {
  if (!scroll) return;
  const jump = () => { scroll.scrollTop = scroll.scrollHeight; };
  jump();
  // Run after layout and after paint so late layout changes settle at the bottom.
  requestAnimationFrame(() => {
    jump();
    requestAnimationFrame(jump);
  });
  setTimeout(jump, 80);
}

function appendChatMessage(root, ctx, message) {
  if (activeTab !== 'chat' || !message?.id) return false;
  const scroll = root.querySelector('#trip-chat-scroll');
  if (!scroll) return false;
  if ([...scroll.querySelectorAll('[data-msg-id]')].some((node) => node.dataset.msgId === message.id)) return false;
  // Follow new messages only when the reader is at the bottom or sent it.
  const stick = isNearChatBottom(scroll) || message.sender_user_id === getActiveUserId();
  scroll.querySelector('.trip-chat-empty')?.remove();
  const memberList = tripMembers(ctx.trip.id, ctx.members);
  scroll.insertAdjacentHTML('beforeend', chatMessageHtml(message, memberList, getActiveUserId(), tripIsClosed(ctx.trip)));
  const node = scroll.lastElementChild;
  if (node) hydratePhotos(node);
  if (stick) scrollChatToBottom(scroll);
  return true;
}

/** Update one chat message in place without rebuilding the chat screen. */
function replaceChatMessage(root, ctx, message) {
  if (activeTab !== 'chat' || !message?.id) return false;
  const existing = root.querySelector(`#trip-chat-scroll [data-msg-id="${CSS.escape(message.id)}"]`);
  if (!existing) return false;
  const memberList = tripMembers(ctx.trip.id, ctx.members);
  const holder = document.createElement('div');
  holder.innerHTML = chatMessageHtml(message, memberList, getActiveUserId(), tripIsClosed(ctx.trip));
  const next = holder.firstElementChild;
  if (!next) return false;
  existing.replaceWith(next);
  hydratePhotos(next);
  return true;
}

/** Replace one bubble in place and animate its reaction badge after a change. */
function applyReactionDom(root, ctx, message, animate = true, picked = null) {
  if (activeTab !== 'chat' || !message?.id) return;
  replaceChatMessage(root, ctx, message);
  if (!animate) return;
  const msgEl = root.querySelector(`[data-msg-id="${CSS.escape(message.id)}"]`);
  const badge = msgEl?.querySelector('[data-react-badge]');
  if (badge) badge.classList.add('is-pop');
  // Text bubbles and photo messages both pulse and show the emoji burst.
  const anchor = msgEl?.querySelector('.trip-msg-bubble, .trip-msg-photo');
  if (!anchor) return;
  anchor.classList.remove('is-reacted');
  void anchor.offsetWidth;
  anchor.classList.add('is-reacted');
  setTimeout(() => anchor.classList.remove('is-reacted'), 950);
  if (picked) playReactionBurst(anchor, picked);
}

function updateReplyBar(root) {
  const bar = root.querySelector('#trip-chat-reply');
  if (!bar) return;
  bar.hidden = !replyToId;
  const label = bar.querySelector('span');
  if (label && replyToId) label.innerHTML = `${icon('repeat', 13)} ${escapeHtml(replyPreview)}`;
}

function renderChatEmpty(scroll) {
  if (!scroll) return;
  scroll.innerHTML = `<div class="empty trip-chat-empty"><div class="empty-icon">${icon('message', 24)}</div><h3>${escapeHtml(t('trip.chatEmptyTitle'))}</h3><p>${escapeHtml(t('trip.chatEmptyBody'))}</p></div>`;
}

/* ---------------------------- data + paint shell --------------------------- */

async function loadContext(tripId) {
  const state = await getTripState();
  const trip = (state.trips || []).find((row) => row.id === tripId) || null;
  return {
    trip,
    members: state.members || [],
    categoryBudgets: state.categoryBudgets || [],
    transactions: state.transactions || [],
    messages: (state.messages || []).filter((row) => row.trip_id === tripId),
    notifications: (state.notifications || []).filter((row) => row.trip_id === tripId),
    entitlements: state.entitlements || null,
    userId: getActiveUserId(),
  };
}

export async function render(root) {
  const tripId = tripIdFromPath();
  if (!tripId) { navigate('/trips'); return; }
  if (tripId !== currentTripId) {
    currentTripId = tripId;
    deletedChatIds.clear();
    activeTab = 'ledger';
    lastTripTab = 'ledger';
    chatDraft = '';
    replyToId = null;
    replyPreview = '';
    presence = { online: new Set(), lastSeen: {} };
    onboardingShownFor = '';
    tourShownFor = '';
  }
  let ctx = await loadContext(tripId);
  if (!ctx.trip && isOnline()) {
    await refreshTrips();
    ctx = await loadContext(tripId);
    if (ctx.trip) await refreshTripDetail(tripId);
  }
  if (!ctx.trip) {
    document.body.classList.remove('is-trip-detail');
    root.className = 'view view-trip-detail';
    root.innerHTML = `<div class="empty"><div class="empty-icon">${icon('plane', 24)}</div>
      <h3>${escapeHtml(t('trip.notFound'))}</h3><p>${escapeHtml(t('trip.notFoundBody'))}</p>
      <button class="btn primary" type="button" data-trip-back>${escapeHtml(t('trip.backToTrips'))}</button></div>`;
    root.querySelector('[data-trip-back]')?.addEventListener('click', () => navigate('/trips'));
    return;
  }

  const paint = async () => {
    // Stop stale repaints after the user leaves this trip page.
    if (currentTripId !== tripId || tripIdFromPath() !== tripId) return;
    // Keep the same object so chat closures always see the latest data.
    Object.assign(ctx, await loadContext(tripId));
    if (currentTripId !== tripId || tripIdFromPath() !== tripId) return;
    if (!ctx.trip) { if (window.location.pathname.startsWith('/trip/')) navigate('/trips'); return; }
    paintFn = () => paint();
    paintView(root, ctx);
    hydratePhotos(root);
  };
  paintFn = () => paint();
  await paint();

  document.body.classList.add('is-trip-detail');
  // The bottom-nav + button adds a trip income/expense while this screen is open.
  window.__wpTripOpenEntry = (type = 'expense') => {
    if (!ctx?.trip) return false;
    openTxSheet({ root, ctx, type });
    return true;
  };
  window.__wpTripOpenChat = () => {
    if (!ctx?.trip) return false;
    if (!history.state?.wpTripChat) {
      try { history.pushState({ ...(history.state || {}), wpTripChat: tripId }, '', window.location.pathname); } catch { /* ignore */ }
    }
    activeTab = 'chat';
    paintView(root, ctx);
    hydratePhotos(root);
    return true;
  };
  window.__wpTripBackHandler = () => {
    if (activeTab !== 'chat') return false;
    activeTab = 'ledger';
    lastTripTab = 'ledger';
    paintView(root, ctx);
    hydratePhotos(root);
    window.dispatchEvent(new CustomEvent('wp:chat-updated', { detail: { tripId } }));
    return true;
  };
  if (window.__wpOpenChatTripId === tripId) {
    window.__wpOpenChatTripId = null;
    window.__wpTripOpenChat();
  }

  if (isOnline()) {
    refreshTripDetail(tripId).then(async () => {
      if (currentTripId !== tripId || tripIdFromPath() !== tripId) return;
      const msgData = await refreshTripMessages(tripId);
      for (const message of msgData?.messages || []) await cacheTripMessage(message);
      if (msgData?.chat_expired) { /* next repaint shows expired banner */ }
      await paint();
    }).catch(() => {});
  }

  // Live chat socket.
  if (wsHandler) window.removeEventListener('wp:trip-event', wsHandler);
  wsHandler = async (event) => {
    const detail = event.detail || {};
    if (detail.tripId !== currentTripId) return;
    const frame = detail.frame || {};
    if (frame.type === 'presence_snapshot') {
      presence.online = new Set(frame.online || []);
      presence.lastSeen = { ...(frame.last_seen || {}) };
      updatePresenceUi(root, ctx);
      return;
    }
    if (frame.type === 'presence_update') {
      presence.online = new Set(frame.online || []);
      if (frame.user_id && frame.last_seen_at) presence.lastSeen[frame.user_id] = frame.last_seen_at;
      else if (frame.user_id && frame.offline) presence.lastSeen[frame.user_id] = frame.last_seen_at || Date.now();
      updatePresenceUi(root, ctx);
      return;
    }
    if (frame.type === 'chat_new' && frame.message) {
      const myId = getActiveUserId();
      const saved = { ...frame.message, status: 'sent' };
      if (deletedChatIds.has(saved.id)) {
        // A delete raced with the send: flush the queued delete again.
        if (saved.sender_user_id === myId) flushTripChatOutbox(currentTripId).catch(() => {});
        return;
      }
      await cacheTripMessage(saved);
      ctx.messages = [...(ctx.messages || []).filter((row) => row.id !== saved.id), saved];
      if (saved.sender_user_id === myId) flushTripChatOutbox(currentTripId).catch(() => {});
      if (saved.sender_user_id !== myId && activeTab !== 'chat') {
        toast(t('trip.newChatToast', { name: saved.sender_name_snapshot || t('trip.memberFallback') }));
      }
      if (activeTab === 'chat') {
        markChatSeen(currentTripId, saved.client_ts);
        if (saved.sender_user_id === myId) {
          // The sender's optimistic copy is already on screen: refresh it in
          // place so the composer keeps focus and the keyboard stays open.
          if (!replaceChatMessage(root, ctx, saved)) appendChatMessage(root, ctx, saved);
        } else {
          appendChatMessage(root, ctx, saved);
        }
      }
      window.dispatchEvent(new CustomEvent('wp:chat-updated', { detail: { tripId: currentTripId } }));
      return;
    }
    if (frame.type === 'chat_ack' && frame.id) {
      if (deletedChatIds.has(frame.id)) return;
      const local = ctx.messages.find((row) => row.id === frame.id);
      const saved = { ...(local || frame.message || { id: frame.id }), ...(frame.message || {}), status: 'sent' };
      await cacheTripMessage(saved);
      ctx.messages = [...(ctx.messages || []).filter((row) => row.id !== saved.id), saved];
      // Keep the chat scroll position and focus: update the row in place.
      if (activeTab === 'chat') replaceChatMessage(root, ctx, saved);
      return;
    }
    if (frame.type === 'chat_reaction' && frame.id) {
      const row = (ctx.messages || []).find((item) => item.id === frame.id);
      if (!row) return;
      const nextReactions = frame.reactions ?? null;
      if ((row.reactions ?? null) === nextReactions) return;
      row.reactions = nextReactions;
      await cacheTripMessage(row);
      if (activeTab === 'chat') applyReactionDom(root, ctx, row, true);
      return;
    }
    if (frame.type === 'chat_deleted' && frame.id) {
      deletedChatIds.add(frame.id);
      const removed = (ctx.messages || []).find((row) => row.id === frame.id);
      await purgeChatOutboxForMessage(frame.id);
      await removeTripMessageLocal(frame.id);
      if (removed?.receipt_key) {
        if (String(removed.receipt_key).startsWith('loc_')) deleteLocalFile(removed.receipt_key).catch(() => {});
        forgetReceiptObject(removed.receipt_key);
      }
      ctx.messages = (ctx.messages || []).filter((row) => row.id !== frame.id);
      if (activeTab === 'chat') {
        root.querySelector(`[data-msg-id="${CSS.escape(frame.id)}"]`)?.remove();
        const scroll = root.querySelector('#trip-chat-scroll');
        if (scroll && !scroll.querySelector('[data-msg-id]')) renderChatEmpty(scroll);
      }
      return;
    }
    if (frame.type === 'chat_expired') { await paint(); return; }
    if (frame.type === 'trip_deleted') {
      toast(t('trip.deletedByHead'));
      navigate('/trips');
      return;
    }
    if (frame.type === 'tx_changed') {
      if (activeTab === 'chat') {
        refreshTripDetail(currentTripId).catch(() => {});
        return;
      }
      refreshTripDetail(currentTripId).then(() => scheduleRepaint()).catch(() => scheduleRepaint());
    }
  };
  window.addEventListener('wp:trip-event', wsHandler);
  if (wsStatusHandler) window.removeEventListener('wp:trip-ws-status', wsStatusHandler);
  wsStatusHandler = (event) => {
    if (event.detail?.tripId !== currentTripId) return;
    const status = event.detail.status;
    const state = chatStatusState(status, tripIsClosed(ctx.trip));
    const label = root.querySelector('[data-chat-status]');
    if (label) label.textContent = state.label;
    root.querySelector('.trip-chat-screen .trip-live-dot')?.classList.toggle('is-live', state.live);
    if ((status === 'open' || status === 'rest') && ctx.userId) {
      presence.online.add(ctx.userId);
      updatePresenceUi(root, ctx);
      refreshTripPresence().catch(() => {});
      syncChatNow();
    }
  };
  window.addEventListener('wp:trip-ws-status', wsStatusHandler);
  if (tripIsClosed(ctx.trip)) disconnectTripChat();
  else connectTripChat(tripId);

  // Real-time chat fallback: even if the live socket drops or is blocked,
  // fetch new messages every few seconds and show them without a refresh.
  async function syncChatNow() {
    if (tripIsClosed(ctx.trip)) return;
    if (chatPollBusy || !isOnline() || tripId !== currentTripId || document.visibilityState === 'hidden') return;
    chatPollBusy = true;
    try {
      await flushTripChatOutbox(tripId).catch(() => {});
      const known = ctx.messages || [];
      const data = await refreshTripMessages(tripId);
      if (tripId !== currentTripId) return;
      // A failed poll returns null; never treat it as an empty chat and wipe
      // the local messages.
      if (!data || !Array.isArray(data.messages)) return;
      const incoming = data.messages;
      const incomingIds = new Set(incoming.map((message) => message.id));
      const byId = new Map(known.map((row) => [row.id, row]));
      let changed = false;
      const fresh = [];
      const updated = [];
      for (const message of incoming) {
        if (deletedChatIds.has(message.id)) continue;
        const saved = { ...message, status: 'sent' };
        const existing = byId.get(saved.id);
        if (!existing) {
          byId.set(saved.id, saved);
          ctx.messages.push(saved);
          changed = true;
          fresh.push(saved);
        } else {
          const reactionsChanged = (existing.reactions ?? null) !== (saved.reactions ?? null);
          const contentChanged = existing.status !== 'sent' || Number(existing.server_ts || 0) !== Number(saved.server_ts || 0);
          if (reactionsChanged || contentChanged) {
            Object.assign(existing, saved);
            changed = true;
            updated.push({ message: existing, reactionChanged: reactionsChanged });
          }
        }
        await cacheTripMessage(saved);
      }
      // When the server returned the whole recent history, drop messages that
      // were deleted on another device so local storage stays clean too.
      if (incoming.length < 200) {
        const stale = (ctx.messages || []).filter((row) => (
          row && row.status !== 'pending' && !deletedChatIds.has(row.id) && !incomingIds.has(row.id)
        ));
        for (const row of stale) {
          await removeTripMessageLocal(row.id);
          if (row.receipt_key) {
            if (String(row.receipt_key).startsWith('loc_')) deleteLocalFile(row.receipt_key).catch(() => {});
            forgetReceiptObject(row.receipt_key);
          }
          if (activeTab === 'chat') root.querySelector(`[data-msg-id="${CSS.escape(row.id)}"]`)?.remove();
          deletedChatIds.add(row.id);
          changed = true;
        }
        if (stale.length) ctx.messages = (ctx.messages || []).filter((row) => !stale.some((s) => s.id === row.id));
      }
      if (!changed) return;
      if (activeTab === 'chat') {
        if (fresh.length) {
          for (const message of fresh) appendChatMessage(root, ctx, message);
        }
        for (const item of updated) {
          if (item.reactionChanged) applyReactionDom(root, ctx, item.message, true);
          else replaceChatMessage(root, ctx, item.message);
        }
        // Do not rebuild the chat for status changes; keep focus and scroll.
      }
      window.dispatchEvent(new CustomEvent('wp:chat-updated', { detail: { tripId } }));
    } catch { /* keep current messages */ } finally {
      chatPollBusy = false;
    }
  }
  if (chatPollTimer) clearInterval(chatPollTimer);
  chatPollTimer = setInterval(() => { syncChatNow(); }, 3000);

  // Presence fallback: also read online users from the server directly, so
  // green dots show even when the first socket snapshot is missed.
  async function refreshTripPresence() {
    if (!isOnline()) return;
    try {
      const response = await request(`/api/trips/${encodeURIComponent(tripId)}/presence`, { timeout: 8_000 });
      const list = response?.data?.online;
      if (!Array.isArray(list) || tripId !== currentTripId) return;
      presence.online = new Set(list);
      if (ctx.userId && tripSocketStatus() === 'open') presence.online.add(ctx.userId);
      updatePresenceUi(root, ctx);
    } catch { /* keep current presence */ }
  }
  refreshTripPresence().catch(() => {});
  if (presenceTimer) clearInterval(presenceTimer);
  presenceTimer = setInterval(() => {
    if (tripId === currentTripId && document.visibilityState !== 'hidden') refreshTripPresence().catch(() => {});
  }, 20_000);

  // First-open confirmation modal, then the short WalletTrip tour.
  const tourKey = `wp_trip_tour_${ctx.userId || 'local'}_${tripId}`;
  const tourSeen = (() => { try { return localStorage.getItem(tourKey) === '1'; } catch { return true; } })();
  const showTourIfNeeded = () => {
    if (tourSeen || tourShownFor === tripId) return;
    const memberNow = (ctx.members || []).find((row) => row.trip_id === tripId && row.user_id === ctx.userId);
    // Never cover the trip details form while the member is still entering
    // their name and payment status, and never replace another open sheet.
    if (!memberNow?.confirmed_at) return;
    if (document.querySelector('.sheet-backdrop')) return;
    tourShownFor = tripId;
    openTripTourSheet({ trip: ctx.trip, onDone: paint });
  };
  const myMember = ctx.members.find((row) => row.trip_id === tripId && row.user_id === ctx.userId);
  if (myMember && !myMember.confirmed_at) {
    if (onboardingShownFor !== tripId) {
      onboardingShownFor = tripId;
      openOnboardingSheet({
        root,
        trip: ctx.trip,
        member: myMember,
        onDone: async () => {
          await paint();
          setTimeout(showTourIfNeeded, 250);
        },
      });
    }
  } else if (myMember?.confirmed_at) {
    setTimeout(showTourIfNeeded, 350);
  }

}

// Disconnect live chat when navigating away from a trip.
if (typeof window !== 'undefined' && !window.__wpTripRouteListener) {
  window.__wpTripRouteListener = true;
  window.addEventListener('wp:route-rendered', (event) => {
    const path = event.detail?.path || window.location.pathname;
    if (!/^\/trip\/[^/]+$/.test(path) || path.startsWith('/trip/join')) {
      currentTripId = null;
      paintFn = null;
      if (repaintTimer) { clearTimeout(repaintTimer); repaintTimer = null; }
      window.__wpTripOpenEntry = null;
      window.__wpTripOpenChat = null;
      window.__wpTripBackHandler = null;
      closeChatViewport();
      chatReturnScroll = 0;
      document.body.classList.remove('is-trip-detail');
      document.body.classList.remove('is-chat-open');
      if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
      if (chatPollTimer) { clearInterval(chatPollTimer); chatPollTimer = null; }
      disconnectTripChat();
      if (wsHandler) { window.removeEventListener('wp:trip-event', wsHandler); wsHandler = null; }
      if (wsStatusHandler) { window.removeEventListener('wp:trip-ws-status', wsStatusHandler); wsStatusHandler = null; }
    }
  });
}

/* --------------------------------- paint ---------------------------------- */

function paintView(root, ctx) {
  const { trip, members, categoryBudgets, transactions, entitlements, userId } = ctx;
  const myMember = members.find((row) => row.trip_id === trip.id && row.user_id === userId);
  const manager = canManageTrip(myMember);
  const archived = tripIsArchived(trip);
  const expired = tripIsClosed(trip);
  const validUntil = Number(trip.valid_until || 0);
  const expiring = !expired && validUntil > Date.now() && validUntil <= Date.now() + 3 * 86400000;
  const summary = tripSummary(trip, members, categoryBudgets, transactions);
  // Keep the chat input focused (and the keyboard open) across any repaint.
  const previousChatInput = activeTab === 'chat' ? root.querySelector('#trip-chat-input') : null;
  const chatHadFocus = Boolean(previousChatInput && document.activeElement === previousChatInput);
  const chatSelection = chatHadFocus ? [previousChatInput.selectionStart, previousChatInput.selectionEnd] : null;
  // Tour balance = per-head fees collected from the head and members who
  // confirmed payment, minus expenses paid from the tour (no member selected).
  const confirmedFeeMinor = Number(summary.tourBalanceMinor || 0);
  const currency = trip.currency || 'BDT';
  root.className = 'view view-trip-detail';

  // Chat is a focused full-screen Messenger-style screen.
  if (activeTab === 'chat') {
    if (!chatViewportCleanup) chatReturnScroll = window.scrollY || 0;
    closeChatViewport();
    root.classList.add('trip-chat-opened');
    document.body.classList.add('is-chat-open');
    if (expired) disconnectTripChat();
    markChatSeen(trip.id, Math.max(0, ...(ctx.messages || []).map((m) => Number(m.client_ts || m.created_at || 0))));
    window.dispatchEvent(new CustomEvent('wp:chat-updated', { detail: { tripId: trip.id } }));
    // Remember the reading position so a repaint does not jump the chat.
    const previousChatScroll = root.querySelector('#trip-chat-scroll');
    chatScrollMemory = previousChatScroll ? {
      tripId: trip.id,
      top: previousChatScroll.scrollTop,
      stick: isNearChatBottom(previousChatScroll),
    } : null;
    root.innerHTML = chatHtml({ trip, members, myMember, userId, expired });
    root.querySelectorAll('[data-chat-back]').forEach((button) => {
      button.addEventListener('click', () => {
        if (history.state?.wpTripChat) {
          history.back();
          return;
        }
        activeTab = 'ledger';
        lastTripTab = 'ledger';
        paintView(root, ctx);
        hydratePhotos(root);
        window.dispatchEvent(new CustomEvent('wp:chat-updated', { detail: { tripId: trip.id } }));
      });
    });
    const stickOnRender = chatScrollMemory ? chatScrollMemory.stick : true;
    wireChat(root, ctx);
    const chatScreen = root.querySelector('.trip-chat-screen');
    if (chatScreen) {
      chatViewportCleanup = bindChatViewport({
        screen: chatScreen,
        scroller: root.querySelector('#trip-chat-scroll'),
        routePath: `/trip/${trip.id}`,
        followBottom: stickOnRender,
      });
    }
    if (chatHadFocus) {
      const nextInput = root.querySelector('#trip-chat-input');
      if (nextInput) {
        nextInput.focus({ preventScroll: true });
        if (chatSelection && typeof chatSelection[0] === 'number') {
          try { nextInput.setSelectionRange(chatSelection[0], chatSelection[1]); } catch { /* ignore */ }
        }
        nextInput.style.height = 'auto';
        nextInput.style.height = `${Math.min(nextInput.scrollHeight, 110)}px`;
      }
    }
    return;
  }

  closeChatViewport();
  const restoreScroll = chatReturnScroll;
  chatReturnScroll = 0;
  document.body.classList.remove('is-chat-open');
  const tabs = [
    ['ledger', t('trip.tabLedger'), 'ledger'],
    ['budget', t('trip.tabBudget'), 'budget'],
    ['insights', t('trip.tabInsights'), 'chart'],
    ['members', t('trip.tabMembers'), 'users'],
  ];
  const navButton = ([id, label, ic]) => `
    <button class="tab ${activeTab === id ? 'active' : ''}" type="button" data-trip-tab="${id}" aria-pressed="${activeTab === id}">
      ${icon(ic, 22)}<span>${escapeHtml(label)}</span>
    </button>`;
  root.innerHTML = `
    <div class="page-head trip-detail-head">
      <button class="settings-back" type="button" data-trip-back aria-label="${escapeHtml(t('settings.backAria'))}">${icon('arrowLeft', 20)}</button>
      <div class="page-head-main">
        <h1 class="page-title">${escapeHtml(trip.name)}</h1>
        <p class="page-sub">${escapeHtml(trip.start_date || '')}${trip.end_date && trip.end_date !== trip.start_date ? ` — ${escapeHtml(trip.end_date)}` : ''} · ${escapeHtml(t('trip.membersCount', { count: localizeDigits(String(summary.actualMembers)) }))}</p>
      </div>
      ${archived ? `<span class="trip-status is-archived">${escapeHtml(t('trip.statusArchived'))}</span>` : expired ? `<span class="trip-status is-expired">${escapeHtml(t('trip.statusExpired'))}</span>` : expiring ? `<span class="trip-status is-warn">${escapeHtml(t('trip.expiringSoon'))}</span>` : ''}
    </div>

    ${archived ? `<div class="card trip-expired-banner trip-archived-banner">${icon('clock', 18)} <span>${escapeHtml(t('trip.archivedBanner'))}</span></div>` : expired ? `<div class="card trip-expired-banner">${icon('clock', 18)} <span>${escapeHtml(t('trip.chatExpiredBanner'))}</span></div>` : expiring ? `<div class="card trip-expired-banner trip-expiry-warning">${icon('clock', 18)} <span>${escapeHtml(t('trip.expiringBanner', { date: fmtDate(validUntil, 'long') }))}</span></div>` : ''}

    ${(activeTab === 'ledger' || activeTab === 'insights') ? `
    <section class="hero hero-compact trip-hero" aria-labelledby="trip-balance-label">
      <div class="hero-top">
        <p class="hero-label" id="trip-balance-label">${escapeHtml(t('trip.balanceLabel'))}</p>
        <span class="month-pill month-pill-static">${icon('calendar', 14)}<span>${escapeHtml(fmtDate(validUntil, 'short'))}</span></span>
      </div>
      <p class="hero-amount hero-amount-sm">${escapeHtml(money(confirmedFeeMinor, currency))}</p>
      <div class="hero-note trip-hero-note">
        <span>${escapeHtml(t('trip.perPersonCost'))}: ${escapeHtml(money(summary.perPersonCostMinor, currency))}</span>
        <span>${escapeHtml(t('trip.remainingPerPerson'))}: ${escapeHtml(money(summary.perPersonRemainingStandardMinor, currency))}</span>
      </div>
      <div class="hero-split">
        <div class="hero-half hero-half-income">
          <span class="glass-circle hero-arrow-income">${icon('arrowDown', 16)}</span>
          <div>
            <p class="hero-sub">${escapeHtml(t('trip.tabBudget'))}</p>
            <p class="hero-sub-amount">${escapeHtml(money(summary.totalIncomeMinor, currency))}</p>
          </div>
        </div>
        <div class="hero-half hero-half-expense">
          <span class="glass-circle hero-arrow-expense">${icon('arrowUp', 16)}</span>
          <div>
            <p class="hero-sub">${escapeHtml(t('trip.expense'))}</p>
            <p class="hero-sub-amount">${escapeHtml(money(summary.totalExpenseMinor, currency))}</p>
          </div>
        </div>
      </div>
    </section>` : ''}

    <div class="trip-tab-body">
      ${activeTab === 'ledger' ? ledgerHtml({ trip, members, transactions, summary, manager, myMember, userId, currency }) : ''}
      ${activeTab === 'budget' ? budgetHtml({ trip, summary, currency }) : ''}
      ${activeTab === 'insights' ? insightsHtml({ trip, members, summary, myMember, userId, currency, manager }) : ''}
      ${activeTab === 'members' ? membersHtml({ trip, members, myMember, manager, summary, currency, validUntil, archived, closed: expired }) : ''}
    </div>

    <nav class="tabbar trip-tabbar" aria-label="${escapeHtml(t('trip.tabsAria'))}">
      <div class="tabbar-inner">
        ${tabs.slice(0, 2).map(navButton).join('')}
        <div class="tab-fab-slot">
          ${expired ? '' : `<button class="fab pressable" type="button" data-trip-fab aria-label="${escapeHtml(t('trip.addExpense'))}">${icon('plus', 26)}</button>`}
        </div>
        ${tabs.slice(2).map(navButton).join('')}
      </div>
    </nav>`;

  const back = root.querySelector('[data-trip-back]');
  back?.addEventListener('click', () => navigate('/trips'));
  root.querySelectorAll('[data-trip-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      const nextTab = button.dataset.tripTab;
      lastTripTab = nextTab;
      activeTab = nextTab;
      paintView(root, ctx);
      hydratePhotos(root);
    });
  });
  root.querySelector('[data-trip-fab]')?.addEventListener('click', () => openTxSheet({ root, ctx, type: 'expense' }));

  if (activeTab === 'ledger') wireLedger(root, ctx);
  else if (activeTab === 'insights') wireInsights(root, ctx);
  else if (activeTab === 'members') wireMembers(root, ctx);
  else if (activeTab === 'budget') animateRings(root);
  if (restoreScroll) {
    requestAnimationFrame(() => {
      if (activeTab !== 'chat') window.scrollTo(0, restoreScroll);
    });
  }
}

/* --------------------------------- budget --------------------------------- */

function budgetHtml({ summary, currency }) {
  const cats = summary.categoryBreakdown || [];
  const spent = Number(summary.totalExpenseMinor || 0);
  const budget = Number(summary.totalBudgetMinor || 0);
  const plan = budget > 0 ? budget : (Number(summary.totalIncomeMinor || 0) || 0);
  const remaining = budget > 0 ? Math.max(budget - spent, 0) : Math.max(plan - spent, 0);
  const ratio = plan > 0 ? Math.min(spent / plan, 1) : 0;
  const isOver = plan > 0 && spent > plan;
  const ringColor = isOver ? '#E53935' : 'url(#trip-ring-gradient)';
  const ringAmount = budget > 0 ? remaining : spent;
  const ringSub = budget > 0
    ? (isOver ? t('budgets.overBudget') : t('budgets.leftToSpend'))
    : t('budgets.spentNoCap');
  return `
    <svg width="0" height="0" class="svg-defs" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="trip-ring-gradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--accent-bright)" />
          <stop offset="100%" stop-color="var(--accent-primary)" />
        </linearGradient>
      </defs>
    </svg>
    <section class="card ring-card trip-budget-ring" aria-label="${escapeHtml(t('trip.tabBudget'))}">
      <div class="ring-wrap">
        ${progressRing(ratio, {
          size: 200,
          stroke: 20,
          color: ringColor,
          track: 'var(--ring-track)',
          label: `
            <span class="ring-icon">${icon('budget', 24)}</span>
            <span class="ring-amount tnum">${escapeHtml(money(ringAmount, currency))}</span>
            <span class="ring-sub">${escapeHtml(ringSub)}</span>`,
        })}
      </div>
      <div class="ring-footer">
        <div>
          <p class="ring-foot-label">${escapeHtml(t('budgets.spent'))}</p>
          <p class="ring-foot-value text-expense tnum">${escapeHtml(money(spent, currency))}</p>
        </div>
        <div class="ring-foot-right">
          <p class="ring-foot-label">${escapeHtml(t('trip.tripBudgetLabel'))}</p>
          <p class="ring-foot-value tnum">${escapeHtml(money(budget, currency))}</p>
        </div>
      </div>
      ${plan > 0 ? `<p class="ring-meta">${escapeHtml(t('budgets.usedPercent', { percent: Math.round(isOver ? (spent / plan) * 100 : ratio * 100) }))}${isOver ? escapeHtml(t('budgets.overBySpan', { amount: money(spent - plan, currency) })) : ''}</p>` : ''}
    </section>

    <section class="card trip-budget-card">
      <div class="section-head"><h2 class="section-title">${escapeHtml(t('trip.tabBudget'))}</h2></div>
      <div class="trip-kpi-grid">
        <div><small>${escapeHtml(t('trip.totalBudget'))}</small><strong>${escapeHtml(money(summary.totalBudgetMinor, currency))}</strong></div>
        <div><small>${escapeHtml(t('trip.spentLabel'))}</small><strong>${escapeHtml(money(summary.totalExpenseMinor, currency))}</strong></div>
        <div><small>${escapeHtml(t('trip.remainingLabel'))}</small><strong>${escapeHtml(money(summary.budgetVarianceMinor, currency))}</strong></div>
        <div><small>${escapeHtml(t('trip.perHeadBudget'))}</small><strong>${escapeHtml(money(summary.perHeadBudgetMinor, currency))}</strong></div>
      </div>
    </section>
    <section class="card">
      <div class="section-head"><h2 class="section-title">${escapeHtml(t('trip.reportCategory'))}</h2></div>
      ${cats.length ? `<div class="trip-cat-list">${cats.map((cat, index) => {
        const ratio = cat.budgetMinor > 0 ? Math.min(cat.actualMinor / cat.budgetMinor, 1) : 0;
        const color = TRIP_CHART_COLORS[index % TRIP_CHART_COLORS.length];
        return `<div class="trip-cat-row">
          <div class="trip-cat-head"><strong>${escapeHtml(t(`trip.cat.${cat.key}`) || cat.label)}</strong><span>${escapeHtml(money(cat.actualMinor, currency))}${cat.budgetMinor > 0 ? ` / ${escapeHtml(money(cat.budgetMinor, currency))}` : ''}</span></div>
          ${cat.budgetMinor > 0 ? `<div class="trip-bar"><span style="width:${(ratio * 100).toFixed(1)}%;background:${color}"></span></div>` : ''}
        </div>`;
      }).join('')}</div>` : `<p class="field-hint">${escapeHtml(t('trip.noCategorySpend'))}</p>`}
    </section>`;
}

/* --------------------------------- ledger --------------------------------- */

function ledgerHtml({ trip, members, summary, manager, userId, currency }) {
  // Same look as the Home activity list: rows grouped by day.
  const list = [...(summary.income || []), ...(summary.expense || [])]
    .sort((a, b) => Number(b.tx_at || 0) - Number(a.tx_at || 0));
  const memberMap = new Map(tripMembers(trip.id, members).map((m) => [m.id, m]));
  if (!list.length) {
    return `<div class="empty"><div class="empty-icon">${icon('receipt', 24)}</div>
      <h3>${escapeHtml(t('trip.expenseEmptyTitle'))}</h3>
      <p>${escapeHtml(t('trip.expenseEmptyBody'))}</p></div>`;
  }
  const groups = new Map();
  for (const tx of list) {
    const key = new Date(Number(tx.tx_at || 0)).toDateString();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(tx);
  }
  return [...groups.values()].map((rows) => {
    const net = rows.reduce((sum, tx) => sum + (tx.type === 'income' ? 1 : -1) * Number(tx.total_amount_minor || 0), 0);
    return `<div>
      <div class="tx-group-label">
        <span>${escapeHtml(fmtDate(rows[0].tx_at, 'long'))}</span>
        ${net ? `<span>${net >= 0 ? '+' : '−'}${escapeHtml(money(Math.abs(net), currency))}</span>` : ''}
      </div>
      <div class="tx-list trip-tx-list">${rows.map((tx) => {
        const isIncome = tx.type === 'income';
        const member = memberMap.get(tx.member_id);
        const title = isIncome ? (tx.member_name_snapshot || member?.display_name || tx.title) : tx.title;
        const metaParts = [
          tx.payment_mode === 'card' ? t('trip.card') : t('trip.cash'),
          !isIncome && tx.category_label ? (t(`trip.cat.${tx.category_key}`) || tx.category_label) : '',
          !isIncome && tx.member_name_snapshot ? t('trip.paidBy', { name: tx.member_name_snapshot }) : '',
        ].filter(Boolean);
        return `<button class="tx-row pressable${tx._pending ? ' is-pending' : ''}" type="button" data-trip-tx="${escapeHtml(tx.id)}">
          <span class="tile tile-sm" style="background:${isIncome ? '#0f9d8f' : '#3b82f6'}">${icon(isIncome ? 'coin' : 'receipt', 20)}</span>
          <span class="tx-main">
            <span class="tx-title">${escapeHtml(title)}${tx._pending ? ` ${icon('clock', 12)}` : ''}</span>
            <span class="tx-meta">${escapeHtml(metaParts.join(' · '))}${tx.receipt_key ? `${metaParts.length ? ' · ' : ''}${icon('receipt', 12)}` : ''}</span>
          </span>
          <span class="tx-amount ${isIncome ? 'income' : 'expense'}">${isIncome ? '+' : '−'}${escapeHtml(money(tx.total_amount_minor, currency))}</span>
        </button>`;
      }).join('')}</div>
    </div>`;
  }).join('');
}

async function purgeTripTxQueueFor(txId) {
  if (!txId) return;
  const items = await getTripTxQueue();
  const seqs = items.filter((item) => (
    item.tx_id === txId || item.data?.id === txId || item.id === txId
  )).map((item) => item.seq);
  if (seqs.length) await removeTripTxQueueItems(seqs);
}

async function deleteTripTx(ctx, txId) {
  const target = (ctx.transactions || []).find((row) => row.id === txId);
  await purgeTripTxQueueFor(txId);
  await removeTripLocalRow('trip_transactions', txId);
  if (target?.receipt_key) {
    if (String(target.receipt_key).startsWith('loc_')) deleteLocalFile(target.receipt_key).catch(() => {});
    forgetReceiptObject(target.receipt_key);
  }
  let serverConfirmed = false;
  if (isOnline()) {
    try {
      await request(`/api/trips/${encodeURIComponent(ctx.trip.id)}/transactions/${encodeURIComponent(txId)}`, { method: 'DELETE', timeout: 25_000 });
      serverConfirmed = true;
    } catch (error) {
      if (Number(error?.status) === 404) serverConfirmed = true;
    }
  }
  if (!serverConfirmed) {
    await queueTripTx({ trip_id: ctx.trip.id, type: 'tx_delete', tx_id: txId, data: { id: txId } });
    if (isOnline()) syncNow().then(scheduleRepaint).catch(() => {});
  }
  toast(t('trip.entryDeleted'));
  scheduleRepaint();
}

function openTripTxDetail({ root, ctx, tx }) {
  const currency = ctx.trip.currency || 'BDT';
  const isIncome = tx.type === 'income';
  const member = tripMembers(ctx.trip.id, ctx.members).find((row) => row.id === tx.member_id);
  const myMember = ctx.members.find((row) => row.trip_id === ctx.trip.id && row.user_id === getActiveUserId());
  const mine = tx.created_by_user_id === getActiveUserId();
  const closed = tripIsClosed(ctx.trip);
  const canEdit = !closed && (canManageTrip(myMember) || mine);
  const canDelete = !closed && mine;
  const title = isIncome ? (tx.member_name_snapshot || member?.display_name || tx.title) : tx.title;
  const categoryLabel = tx.category_label ? (t(`trip.cat.${tx.category_key}`) || tx.category_label) : '';
  const paidByLabel = member?.display_name || tx.member_name_snapshot || t('trip.paidFromBalance');
  const quantity = Number(tx.quantity || 1);
  openSheet({
    title: t('entry.detailsTitle'),
    render: () => `
      <div class="sheet-head">
        <div>
          <p class="field-hint">${escapeHtml(fmtDate(tx.tx_at, 'long'))}</p>
          <h2 class="sheet-title sheet-title-lg">${escapeHtml(title)}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="amount-box">
          <div class="amount-type"><span>${escapeHtml(t(isIncome ? 'trip.income' : 'trip.expense'))}</span><span>${escapeHtml(fmtDate(tx.tx_at, 'short'))}</span></div>
          <div class="amount-value ${isIncome ? 'income' : 'expense'}">${isIncome ? '+' : '−'}${escapeHtml(money(tx.total_amount_minor, currency))}</div>
        </div>
        ${!isIncome && quantity !== 1 ? `<div class="field"><span class="label">${escapeHtml(t('trip.qty'))}</span><p>${escapeHtml(localizeDigits(String(quantity)))} × ${escapeHtml(money(tx.unit_amount_minor, currency))}</p></div>` : ''}
        ${!isIncome && categoryLabel ? `<div class="field"><span class="label">${escapeHtml(t('trip.reportCategory'))}</span><p>${escapeHtml(categoryLabel)}</p></div>` : ''}
        <div class="field"><span class="label">${escapeHtml(t('trip.paymentMode'))}</span><p>${escapeHtml(tx.payment_mode === 'card' ? t('trip.card') : t('trip.cash'))}</p></div>
        ${!isIncome ? `<div class="field"><span class="label">${escapeHtml(t('trip.paidByLabel'))}</span><p>${escapeHtml(paidByLabel)}</p></div>` : ''}
        ${tx.note ? `<div class="field"><span class="label">${escapeHtml(t('trip.note'))}</span><p>${escapeHtml(tx.note)}</p></div>` : ''}
        ${tx.receipt_key ? `<div class="trip-tx-detail-receipt" data-photo-key="${escapeHtml(tx.receipt_key)}">${icon('image', 24)}</div>` : ''}
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${escapeHtml(t('common.close'))}</button>
          ${canDelete ? `<button class="btn danger" type="button" data-trip-detail-delete>${icon('trash', 16)} ${escapeHtml(t('common.delete'))}</button>` : ''}
          ${canEdit ? `<button class="btn primary" type="button" data-trip-detail-edit>${icon('edit', 16)} ${escapeHtml(t('common.edit'))}</button>` : ''}
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      hydratePhotos(sheet);
      sheet.querySelector('[data-trip-detail-edit]')?.addEventListener('click', () => {
        close();
        openTxSheet({ root, ctx, type: tx.type, tx });
      });
      sheet.querySelector('[data-trip-detail-delete]')?.addEventListener('click', async () => {
        const ok = await confirmSheet({ title: t('common.deleteConfirmTitle'), message: t('common.deleteConfirmMessage'), confirmLabel: t('common.delete'), danger: true });
        if (!ok) return;
        close();
        await deleteTripTx(ctx, tx.id);
      });
    },
  });
}

function wireLedger(root, ctx) {
  root.querySelectorAll('[data-trip-tx]').forEach((button) => {
    button.addEventListener('click', () => {
      const tx = ctx.transactions.find((row) => row.id === button.dataset.tripTx);
      if (tx) openTripTxDetail({ root, ctx, tx });
    });
  });
}

function openTxSheet({ root, ctx, type = 'expense', tx = null, presetReceiptKey = null }) {
  const trip = ctx.trip;
  if (tripIsClosed(trip)) {
    toast(t('trip.closedReadOnly'));
    return;
  }
  const currency = trip.currency || 'BDT';
  const memberList = tripMembers(trip.id, ctx.members);
  const categories = TRIP_CATEGORY_DEFAULTS;
  const editing = Boolean(tx);
  const initialType = tx?.type || type;
  const defaultKey = tx?.category_key || (initialType === 'income' ? 'misc' : 'food');
  const originalReceiptKey = tx?.receipt_key || null;
  let receiptKey = tx?.receipt_key || presetReceiptKey || null;
  const decimals = currencyName ? 2 : 2;

  openSheet({
    title: editing ? t('trip.editEntry') : (initialType === 'income' ? t('trip.addIncome') : t('trip.addExpense')),
    className: 'trip-tx-sheet',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(editing ? t('trip.editEntry') : (initialType === 'income' ? t('trip.addIncome') : t('trip.addExpense')))}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <form class="family-form trip-tx-form" id="trip-tx-form" novalidate>
          <div class="field">
            <div class="chips" id="tx-type-chips">
              <button class="chip" type="button" data-tx-type="expense" aria-pressed="${initialType === 'expense'}">${escapeHtml(t('trip.expense'))}</button>
              <button class="chip" type="button" data-tx-type="income" aria-pressed="${initialType === 'income'}">${escapeHtml(t('trip.income'))}</button>
            </div>
          </div>
          <div class="field">
            <label class="label" for="tt-title" id="tt-title-label">${escapeHtml(initialType === 'income' ? t('trip.memberName') : t('trip.itemTitle'))}</label>
            <input class="input" id="tt-title" maxlength="120" autocomplete="off" value="${escapeHtml(tx?.title || '')}" placeholder="${escapeHtml(initialType === 'income' ? t('trip.memberNamePlaceholder') : t('trip.itemTitlePlaceholder'))}" />
          </div>
          <div class="form-row">
            <div class="field">
              <label class="label" for="tt-unit">${escapeHtml(t('trip.unitAmount'))}</label>
              <input class="input" id="tt-unit" inputmode="decimal" autocomplete="off" value="${tx ? (Number(tx.unit_amount_minor) / 10 ** decimals) : ''}" placeholder="0" />
            </div>
            <div class="field">
              <label class="label" for="tt-qty">${escapeHtml(t('trip.qty'))}</label>
              <input class="input" id="tt-qty" inputmode="decimal" autocomplete="off" value="${escapeHtml(String(tx?.quantity ?? 1))}" />
            </div>
          </div>
          <p class="trip-tx-total" id="tt-total-hint">${escapeHtml(t('trip.total'))}: ${escapeHtml(money(tx?.total_amount_minor || 0, currency))}</p>
          <details class="trip-tx-more" ${editing || receiptKey ? 'open' : ''}>
            <summary>${escapeHtml(t('trip.moreOptions'))}</summary>
            <div class="trip-tx-more-body">
              <div class="form-row">
                <div class="field">
                  <label class="label" for="tt-category">${escapeHtml(t('trip.reportCategory'))}</label>
                  <select class="select" id="tt-category">
                    ${categories.map((cat) => `<option value="${cat.key}" ${cat.key === defaultKey ? 'selected' : ''}>${escapeHtml(t(`trip.cat.${cat.key}`))}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label class="label" for="tt-mode">${escapeHtml(t('trip.paymentMode'))}</label>
                  <select class="select" id="tt-mode">
                    <option value="cash" ${(tx?.payment_mode || 'cash') === 'cash' ? 'selected' : ''}>${escapeHtml(t('trip.cash'))}</option>
                    <option value="card" ${tx?.payment_mode === 'card' ? 'selected' : ''}>${escapeHtml(t('trip.card'))}</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label class="label" for="tt-member">${escapeHtml(initialType === 'income' ? t('trip.paidByLabel') : t('trip.paidByOptional'))}</label>
                <select class="select" id="tt-member">
                  <option value="" id="tt-member-none">${escapeHtml(initialType === 'income' ? t('trip.noMember') : t('trip.paidFromBalance'))}</option>
                  ${memberList.map((member) => `<option value="${escapeHtml(member.id)}" ${tx?.member_id === member.id ? 'selected' : ''}>${escapeHtml(member.display_name)}${Number(member.is_guest) ? ` (${escapeHtml(t('trip.guest'))})` : ''}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label class="label" for="tt-note">${escapeHtml(t('trip.note'))} <span class="field-hint">${escapeHtml(t('dashboard.optional'))}</span></label>
                <input class="input" id="tt-note" maxlength="300" autocomplete="off" value="${escapeHtml(tx?.note || '')}" />
              </div>
              <div class="field">
                <span class="label">${escapeHtml(t('trip.receiptPhoto'))}</span>
                <input class="trip-receipt-input" id="tt-receipt" type="file" accept="image/png,image/jpeg,image/webp" tabindex="-1" aria-hidden="true" />
                <button class="trip-receipt-pick" id="tt-receipt-pick" type="button" ${receiptKey ? 'hidden' : ''}>
                  <span class="trip-receipt-pick-icon">${icon('image', 20)}</span>
                  <span class="trip-receipt-pick-text"><strong>${escapeHtml(t('trip.receiptPick'))}</strong><small>${escapeHtml(t('trip.receiptHint'))}</small></span>
                  <span class="trip-receipt-pick-add">${icon('plus', 16)}</span>
                </button>
                <div class="trip-receipt-preview" id="tt-receipt-preview" ${receiptKey ? '' : 'hidden'} data-photo-key="${escapeHtml(receiptKey || '')}">
                  <img id="tt-receipt-img" alt="${escapeHtml(t('trip.receiptPhoto'))}" />
                  <div class="trip-receipt-preview-actions">
                    <button class="trip-receipt-change" id="tt-receipt-change" type="button">${escapeHtml(t('trip.receiptChange'))}</button>
                    <button class="trip-receipt-remove" id="tt-receipt-remove" type="button" aria-label="${escapeHtml(t('trip.receiptRemove'))}">${icon('close', 16)}</button>
                  </div>
                </div>
              </div>
            </div>
          </details>
          <p class="field-error" id="tt-error" role="alert" hidden></p>
          <div class="trip-tx-footer">
            <button class="btn" type="button" data-act="close">${escapeHtml(t('common.cancel'))}</button>
            <button class="btn primary" id="tt-submit" type="submit">${icon('check', 18)} ${escapeHtml(editing ? t('common.save') : t('trip.saveEntry'))}</button>
          </div>
        </form>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      let entryType = initialType;
      const updateTypeUi = () => {
        sheet.querySelectorAll('[data-tx-type]').forEach((chip) => chip.setAttribute('aria-pressed', String(chip.dataset.txType === entryType)));
        sheet.querySelector('#tt-title-label').textContent = entryType === 'income' ? t('trip.memberName') : t('trip.itemTitle');
        sheet.querySelector('#tt-title').placeholder = entryType === 'income' ? t('trip.memberNamePlaceholder') : t('trip.itemTitlePlaceholder');
        sheet.querySelector('#tt-member').closest('.field').querySelector('label').textContent = entryType === 'income' ? t('trip.paidByLabel') : t('trip.paidByOptional');
        const noneOption = sheet.querySelector('#tt-member-none');
        if (noneOption) noneOption.textContent = entryType === 'income' ? t('trip.noMember') : t('trip.paidFromBalance');
      };
      sheet.querySelectorAll('[data-tx-type]').forEach((chip) => {
        chip.addEventListener('click', () => { entryType = chip.dataset.txType; updateTypeUi(); });
      });
      const unitInput = sheet.querySelector('#tt-unit');
      const qtyInput = sheet.querySelector('#tt-qty');
      const totalHint = sheet.querySelector('#tt-total-hint');
      const recalcTotal = () => {
        const unit = parseAmountToMinor(unitInput.value || '0', currency);
        const qty = Number(qtyInput.value) || 0;
        totalHint.textContent = `${t('trip.total')}: ${money(Math.round(unit * qty), currency)}`;
      };
      unitInput.addEventListener('input', recalcTotal);
      qtyInput.addEventListener('input', recalcTotal);
      const receiptInput = sheet.querySelector('#tt-receipt');
      const receiptPick = sheet.querySelector('#tt-receipt-pick');
      const preview = sheet.querySelector('#tt-receipt-preview');
      const previewImg = sheet.querySelector('#tt-receipt-img');
      const showReceiptPreview = (url) => {
        if (!url) return;
        previewImg.src = url;
        preview.hidden = false;
        preview.dataset.photoKey = receiptKey || '';
        receiptPick.hidden = true;
      };
      const clearReceiptPreview = () => {
        receiptKey = null;
        receiptInput.value = '';
        previewImg.removeAttribute('src');
        preview.hidden = true;
        preview.dataset.photoKey = '';
        receiptPick.hidden = false;
      };
      receiptPick.addEventListener('click', () => receiptInput.click());
      sheet.querySelector('#tt-receipt-change').addEventListener('click', () => receiptInput.click());
      sheet.querySelector('#tt-receipt-remove').addEventListener('click', clearReceiptPreview);
      if (receiptKey) {
        preview.hidden = false;
        receiptPick.hidden = true;
        (async () => {
          try {
            const url = receiptKey.startsWith('loc_')
              ? URL.createObjectURL((await getLocalFile(receiptKey))?.blob)
              : await fetchReceiptObjectUrl(receiptKey);
            if (url) showReceiptPreview(url);
          } catch { /* ignore */ }
        })();
      }
      receiptInput.addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        try {
          const localUrl = URL.createObjectURL(file);
          if (isOnline()) {
            receiptKey = await uploadReceipt(file, { tripId: trip.id, tripKind: 'receipts' });
          } else {
            receiptKey = await saveLocalFile(file);
          }
          if (receiptKey && receiptKey.startsWith('loc_')) {
            showReceiptPreview(localUrl);
          } else if (receiptKey) {
            const url = await fetchReceiptObjectUrl(receiptKey);
            showReceiptPreview(url || localUrl);
          }
          toast(t('trip.receiptAttached'));
        } catch (error) {
          toast(error.message || t('trip.receiptFailed'), 'error');
          receiptInput.value = '';
        }
      });

      const form = sheet.querySelector('#trip-tx-form');
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const errorBox = sheet.querySelector('#tt-error');
        errorBox.hidden = true;
        const showError = (message) => { errorBox.textContent = message; errorBox.hidden = false; };
        const title = sheet.querySelector('#tt-title').value.trim();
        const unit = parseAmountToMinor(unitInput.value || '0', currency);
        const quantity = Number(qtyInput.value || '1');
        const categoryKey = sheet.querySelector('#tt-category').value;
        const paymentMode = sheet.querySelector('#tt-mode').value;
        const memberId = sheet.querySelector('#tt-member').value || null;
        const member = memberList.find((row) => row.id === memberId);
        const note = sheet.querySelector('#tt-note').value.trim();
        if (!title) { showError(t('trip.titleRequired')); return; }
        if (!Number.isFinite(unit) || unit <= 0) { showError(t('trip.amountRequired')); return; }
        if (!Number.isFinite(quantity) || quantity <= 0) { showError(t('trip.qtyRequired')); return; }
        const total = Math.round(unit * quantity);
        const myMember = ctx.members.find((row) => row.trip_id === trip.id && row.user_id === getActiveUserId());
        const id = tx?.id || `ttx_${UUID().replace(/-/g, '').slice(0, 20)}`;
        const data = {
          id, trip_id: trip.id, type: entryType, title,
          unit_amount_minor: unit, quantity, total_amount_minor: total,
          category_key: categoryKey, category_label: categories.find((row) => row.key === categoryKey)?.label || categoryKey,
          payment_mode: paymentMode, member_id: memberId,
          member_name_snapshot: entryType === 'income' ? (member?.display_name || title) : (member?.display_name || null),
          note: note || null, receipt_key: receiptKey || null,
          tx_at: tx?.tx_at || Date.now(),
          created_by_user_id: tx?.created_by_user_id || getActiveUserId(),
          _pending: true,
        };
        await putTripLocalRow('trip_transactions', data);
        if (editing) {
          await queueTripTx({
            trip_id: trip.id, type: 'tx_update', tx_id: id,
            data: {
              type: data.type, title: data.title, unit_amount_minor: data.unit_amount_minor,
              quantity: data.quantity, category_key: data.category_key, category_label: data.category_label,
              payment_mode: data.payment_mode, member_id: data.member_id,
              member_name_snapshot: data.member_name_snapshot, note: data.note,
              receipt_key: data.receipt_key, tx_at: data.tx_at,
            },
          });
        } else {
          await queueTripTx({ trip_id: trip.id, type: 'tx_create', data });
        }
        if (originalReceiptKey && originalReceiptKey !== (receiptKey || null)) {
          try {
            if (originalReceiptKey.startsWith('loc_')) await deleteLocalFile(originalReceiptKey);
            else if (isOnline() && !originalReceiptKey.startsWith(`trips/${trip.id}/chat/`)) await deleteReceipt(originalReceiptKey);
          } catch { /* server also removes the old photo on update */ }
        }
        close();
        toast(editing ? t('trip.entryUpdated') : t('trip.entrySaved'));
        scheduleRepaint();
        if (isOnline()) {
          syncNow().then(async () => { await refreshTripDetail(trip.id); scheduleRepaint(); }).catch(() => {});
        }
      });
    },
  });
}

/* -------------------------------- insights -------------------------------- */

const TRIP_CHART_COLORS = ['#0f9d8f', '#3b82f6', '#f59e0b', '#8b5cf6', '#ec4899', '#10b981', '#ef4444'];

function parseTripDateMs(value, endOfDay = false) {
  const text = String(value || '').trim();
  if (!text) return NaN;
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const date = new Date(
      Number(match[1]), Number(match[2]) - 1, Number(match[3]),
      endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0,
    );
    return date.getTime();
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function tripTxAmountMinor(tx) {
  return Number(tx?.total_amount_minor
    ?? Math.round(Number(tx?.unit_amount_minor || 0) * Number(tx?.quantity || 1))) || 0;
}

/** Hourly cumulative in/out series for one pool across the trip dates. */
function poolLineSeries(trip, summary, mode) {
  const rows = [...(summary.income || []), ...(summary.expense || [])]
    .filter((tx) => tx && !tx.deleted_at);
  const times = rows.map((tx) => Number(tx.tx_at || 0)).filter((ts) => ts > 0);
  let start = parseTripDateMs(trip.start_date, false);
  let end = parseTripDateMs(trip.end_date, true);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    const minTs = times.length ? Math.min(...times) : Date.now();
    const maxTs = times.length ? Math.max(...times) : minTs;
    if (!Number.isFinite(start)) start = Math.floor(minTs / 3600000) * 3600000;
    if (!Number.isFinite(end) || end < start) end = Math.max(start + 3600000, Math.ceil(maxTs / 3600000) * 3600000);
  }
  if (times.length) {
    const minTs = Math.min(...times);
    const maxTs = Math.max(...times);
    if (minTs < start) start = minTs;
    if (maxTs > end) end = maxTs;
  }
  start = Math.floor(start / 3600000) * 3600000;
  end = Math.floor(end / 3600000) * 3600000;
  if (end <= start) end = start + 3600000;
  const totalHours = Math.max(1, Math.round((end - start) / 3600000));
  const step = Math.max(1, Math.ceil(totalHours / 96));
  const buckets = Math.ceil(totalHours / step) + 1;
  const inHour = new Array(buckets).fill(0);
  const outHour = new Array(buckets).fill(0);
  for (const tx of rows) {
    const txMode = tx.payment_mode === 'card' ? 'card' : 'cash';
    if (txMode !== mode) continue;
    // Each point is placed at the transaction's own timestamp, in hour slots.
    const at = Number(tx.tx_at || 0) || start;
    const amount = tripTxAmountMinor(tx);
    const idx = Math.min(buckets - 1, Math.max(0, Math.floor((((at - start) / 3600000) / step))));
    if (tx.type === 'income') inHour[idx] += amount;
    else if (tx.type === 'expense' && !tx.member_id) outHour[idx] += amount;
  }
  const pointsIn = [];
  const pointsOut = [];
  let accIn = 0;
  let accOut = 0;
  for (let i = 0; i < buckets; i += 1) {
    accIn += inHour[i];
    accOut += outHour[i];
    pointsIn.push(accIn);
    pointsOut.push(accOut);
  }
  return { start, end, buckets, pointsIn, pointsOut };
}

function poolHourLabel(ms, sameDay) {
  const date = new Date(ms);
  const hour = String(date.getHours()).padStart(2, '0');
  if (sameDay) return `${localizeDigits(hour)}:00`;
  return `${fmtDate(ms, 'short')} ${localizeDigits(hour)}:00`;
}

function poolGraphHtml({ trip, summary, mode, currency }) {
  const summaryPool = mode === 'card' ? summary.cardSummary : summary.cashSummary;
  const series = poolLineSeries(trip, summary, mode);
  const width = 340;
  const height = 132;
  const padX = 8;
  const padTop = 8;
  const padBottom = 8;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const lastIn = series.pointsIn[series.buckets - 1] || 0;
  const lastOut = series.pointsOut[series.buckets - 1] || 0;
  const yMax = Math.max(lastIn, lastOut, 1) * 1.08;
  const xFor = (index) => padX + (series.buckets <= 1 ? 0 : (index / (series.buckets - 1)) * plotW);
  const yFor = (value) => padTop + plotH - (value / yMax) * plotH;
  const linePath = (points) => points.map((value, index) => (
    `${index ? 'L' : 'M'}${xFor(index).toFixed(2)} ${yFor(value).toFixed(2)}`
  )).join(' ');
  const areaPath = (points) => `${linePath(points)} L ${xFor(series.buckets - 1).toFixed(2)} ${(padTop + plotH).toFixed(2)} L ${padX} ${(padTop + plotH).toFixed(2)} Z`;
  const dots = (points, cls) => points.map((value, index) => {
    const changed = index === 0 ? value > 0 : value !== points[index - 1];
    if (!changed) return '';
    const x = xFor(index).toFixed(2);
    const y = yFor(value).toFixed(2);
    return `<circle class="trip-line-dot ${cls}" cx="${x}" cy="${y}" r="2.5" />`;
  }).join('');
  const mid = Math.round((series.start + series.end) / 2);
  const sameDay = new Date(series.start).toDateString() === new Date(series.end).toDateString();
  const grid = [0, 0.5, 1].map((ratio) => {
    const y = (padTop + plotH * ratio).toFixed(2);
    return `<line class="trip-line-grid" x1="${padX}" y1="${y}" x2="${width - padX}" y2="${y}" />`;
  }).join('');
  const aria = `${t(mode === 'card' ? 'trip.cardPool' : 'trip.cashPool')}: ${t('trip.reportIn')} ${money(summaryPool?.in || 0, currency)} · ${t('trip.reportOut')} ${money(summaryPool?.out || 0, currency)}`;
  return `<div class="trip-pool-chart trip-pool-line" role="img" aria-label="${escapeHtml(aria)}">
    <div class="trip-line-head">
      <span class="trip-line-keys">
        <span class="trip-line-key is-in"><i></i>${escapeHtml(t('trip.reportIn'))}</span>
        <span class="trip-line-key is-out"><i></i>${escapeHtml(t('trip.reportOut'))}</span>
      </span>
      <span class="trip-line-max">${escapeHtml(fmtMoney(Math.max(lastIn, lastOut), { currency, compact: true }))}</span>
    </div>
    <svg class="trip-line-svg" viewBox="0 0 ${width} ${height}" aria-hidden="true" focusable="false">
      ${grid}
      <path class="trip-line-area is-out" d="${areaPath(series.pointsOut)}" />
      <path class="trip-line-area is-in" d="${areaPath(series.pointsIn)}" />
      <path class="trip-line-path is-out" d="${linePath(series.pointsOut)}" />
      <path class="trip-line-path is-in" d="${linePath(series.pointsIn)}" />
      ${dots(series.pointsOut, 'is-out')}
      ${dots(series.pointsIn, 'is-in')}
    </svg>
    <div class="trip-line-x">
      <span>${escapeHtml(poolHourLabel(series.start, sameDay))}</span>
      <span>${escapeHtml(poolHourLabel(mid, sameDay))}</span>
      <span>${escapeHtml(poolHourLabel(series.end, sameDay))}</span>
    </div>
  </div>`;
}

function insightsHtml({ trip, members, summary, myMember, userId, currency, manager }) {
  const personalCash = Number(myMember?.personal_cash_minor || 0);
  return `
    <section class="card trip-kpi-grid">
      <div><small>${escapeHtml(t('trip.reportTotalBudget'))}</small><strong>${escapeHtml(money(summary.totalBudgetMinor, currency))}</strong></div>
      <div><small>${escapeHtml(t('trip.reportTotalIncome'))}</small><strong>${escapeHtml(money(summary.totalIncomeMinor, currency))}</strong></div>
      <div><small>${escapeHtml(t('trip.reportTotalExpense'))}</small><strong>${escapeHtml(money(summary.totalExpenseMinor, currency))}</strong></div>
      <div><small>${escapeHtml(t('trip.reportVariance'))}</small><strong>${escapeHtml(money(summary.budgetVarianceMinor, currency))}</strong></div>
    </section>

    <div class="trip-pool-grid">
      <section class="card trip-pool-card">
        <div class="family-card-head"><span class="tile tile-teal">${icon('cash', 20)}</span><div><h2 class="card-title">${escapeHtml(t('trip.cashPool'))}</h2><p class="chart-sub">${escapeHtml(t('trip.cashIn'))} − ${escapeHtml(t('trip.cashOut'))}</p></div></div>
        ${poolGraphHtml({ trip, summary, mode: 'cash', currency })}
        <div class="trip-pool-rows">
          <span><small>${escapeHtml(t('trip.reportIn'))}</small><strong>${escapeHtml(money(summary.cashSummary.in, currency))}</strong></span>
          <span><small>${escapeHtml(t('trip.reportOut'))}</small><strong>${escapeHtml(money(summary.cashSummary.out, currency))}</strong></span>
          <span class="is-total"><small>${escapeHtml(t('trip.inHand'))}</small><strong>${escapeHtml(money(summary.cashSummary.remaining, currency))}</strong></span>
        </div>
      </section>
      <section class="card trip-pool-card">
        <div class="family-card-head"><span class="tile tile-blue">${icon('card', 20)}</span><div><h2 class="card-title">${escapeHtml(t('trip.cardPool'))}</h2><p class="chart-sub">${escapeHtml(t('trip.cardSub'))}</p></div></div>
        ${poolGraphHtml({ trip, summary, mode: 'card', currency })}
        <div class="trip-pool-rows">
          <span><small>${escapeHtml(t('trip.reportIn'))}</small><strong>${escapeHtml(money(summary.cardSummary.in, currency))}</strong></span>
          <span><small>${escapeHtml(t('trip.reportOut'))}</small><strong>${escapeHtml(money(summary.cardSummary.out, currency))}</strong></span>
          <span class="is-total"><small>${escapeHtml(t('trip.reportRemaining'))}</small><strong>${escapeHtml(money(summary.cardSummary.remaining, currency))}</strong></span>
        </div>
      </section>
    </div>

    <section class="card">
      <div class="section-head"><h2 class="section-title">${escapeHtml(t('trip.reportCategory'))}</h2></div>
      ${summary.categoryBreakdown.length ? `<div class="trip-cat-list">${summary.categoryBreakdown.map((cat, index) => {
        const ratio = cat.budgetMinor > 0 ? Math.min(cat.actualMinor / cat.budgetMinor, 1) : 0;
        const color = TRIP_CHART_COLORS[index % TRIP_CHART_COLORS.length];
        return `<div class="trip-cat-row">
          <div class="trip-cat-head"><strong>${escapeHtml(t(`trip.cat.${cat.key}`) || cat.label)}</strong><span>${escapeHtml(money(cat.actualMinor, currency))}${cat.budgetMinor > 0 ? ` / ${escapeHtml(money(cat.budgetMinor, currency))}` : ''}</span></div>
          <div class="trip-bar"><span style="width:${(ratio * 100).toFixed(1)}%;background:${color}"></span></div>
        </div>`;
      }).join('')}</div>` : `<p class="field-hint">${escapeHtml(t('trip.noCategorySpend'))}</p>`}
    </section>

    <section class="card">
      <div class="section-head">
        <div>
          <h2 class="section-title">${escapeHtml(t('trip.settlementTitle'))}</h2>
          <p class="chart-sub">${escapeHtml(t('trip.perPersonCost'))}: ${escapeHtml(money(summary.perPersonCostMinor, currency))} · ${escapeHtml(t('trip.standardFee'))}: ${escapeHtml(money(summary.standardFeeMinor, currency))}</p>
        </div>
      </div>
      <div class="trip-settlement-list">
        ${summary.settlements.map((row) => {
          const diff = row.balanceMinor;
          return `<div class="trip-settlement-row">
            <div class="trip-member-main">
              <strong>${escapeHtml(row.displayName)}</strong>
              <span class="field-hint">${escapeHtml(t('trip.paid'))}: ${escapeHtml(money(row.paidMinor, currency))} · ${escapeHtml(t(`trip.payment.${row.paymentStatus}`))}</span>
            </div>
            <span class="trip-settle-amount ${diff > 0 ? 'is-refund' : diff < 0 ? 'is-due' : ''}">${escapeHtml(diff > 0 ? `${t('trip.reportRefund')} ${money(diff, currency)}` : diff < 0 ? `${t('trip.reportDue')} ${money(-diff, currency)}` : t('trip.reportSettled'))}</span>
          </div>`;
        }).join('')}
      </div>
    </section>

    <section class="card trip-private-card">
      <div class="family-card-head">
        <span class="tile tile-teal">${icon('lock', 20)}</span>
        <div>
          <h2 class="card-title">${escapeHtml(t('trip.myPersonalCash'))}</h2>
          <p class="chart-sub">${escapeHtml(t('trip.privateCashHint'))}</p>
        </div>
      </div>
      <div class="trip-private-row">
        <strong>${escapeHtml(money(personalCash, currency))}</strong>
        <button class="btn sm" type="button" data-trip-edit-cash>${icon('edit', 15)} ${escapeHtml(t('common.edit'))}</button>
      </div>
    </section>`;
}

function wireInsights(root, ctx) {
  root.querySelector('[data-trip-edit-cash]')?.addEventListener('click', () => {
    const myMember = ctx.members.find((row) => row.trip_id === ctx.trip.id && row.user_id === getActiveUserId());
    if (!myMember) return;
    const currency = ctx.trip.currency || 'BDT';
    openSheet({
      title: t('trip.myPersonalCash'),
      render: () => `
        <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(t('trip.myPersonalCash'))}</h2>
          <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close')}</button>
        </div>
        <div class="sheet-body">
          <p class="sheet-hint">${escapeHtml(t('trip.privateCashHint'))}</p>
          <form class="family-form" id="trip-cash-form" novalidate>
            <div class="field"><label class="label" for="trip-cash-input">${escapeHtml(t('trip.personalCashAmount'))}</label>
              <input class="input" id="trip-cash-input" inputmode="decimal" value="${(Number(myMember.personal_cash_minor || 0) / 100).toFixed(2)}" /></div>
            <p class="field-error" id="trip-cash-error" role="alert" hidden></p>
            <button class="btn primary block" type="submit">${icon('check', 18)} ${escapeHtml(t('common.save'))}</button>
          </form>
        </div>`,
      mount: (sheet, close) => {
        sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
        sheet.querySelector('#trip-cash-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const errorBox = sheet.querySelector('#trip-cash-error');
          errorBox.hidden = true;
          const minor = parseAmountToMinor(sheet.querySelector('#trip-cash-input').value || '0', currency);
          if (!Number.isSafeInteger(minor) || minor < 0) { errorBox.textContent = t('trip.budgetInvalid'); errorBox.hidden = false; return; }
          if (!isOnline()) { errorBox.textContent = t('trip.needsOnline'); errorBox.hidden = false; return; }
          const button = sheet.querySelector('button[type="submit"]');
          setBusy(button, true);
          try {
            await request(`/api/trips/${encodeURIComponent(ctx.trip.id)}/me`, { method: 'PATCH', body: { personal_cash_minor: minor } });
            await putTripLocalRow('trip_members', { ...myMember, personal_cash_minor: minor });
            close();
            toast(t('trip.personalCashSaved'));
            scheduleRepaint();
          } catch (error) { errorBox.textContent = error.message; errorBox.hidden = false; setBusy(button, false); }
        });
      },
    });
  });
}

/* ---------------------------------- chat ---------------------------------- */

/** Chat is usable over the live socket or the REST polling fallback. */
function chatStatusState(wsStatus, readOnly) {
  if (readOnly) return { label: t('trip.chatReadOnly'), live: false };
  if (!isOnline()) return { label: t('trip.reconnecting'), live: false };
  if (wsStatus === 'open' || wsStatus === 'rest') return { label: t('trip.connected'), live: true };
  if (wsStatus === 'connecting') return { label: t('trip.connecting'), live: false };
  return { label: t('trip.reconnecting'), live: false };
}

function chatHtml({ trip, members, myMember, userId, expired }) {
  const memberList = tripMembers(trip.id, members);
  // Online members appear first in the strip at the top of the chat.
  const onlineList = memberList.slice().sort((a, b) => (
    Number(isPresenceOnline(b.user_id, b)) - Number(isPresenceOnline(a.user_id, a))
  ));
  const onlineCount = memberList.filter((member) => isPresenceOnline(member.user_id, member)).length;
  const wsStatus = tripSocketStatus();
  const readOnly = Boolean(expired);
  const statusState = chatStatusState(wsStatus, readOnly);
  const statusLabel = statusState.label;
  const statusLive = statusState.live;
  return `
    <section class="trip-chat-screen" role="dialog" aria-modal="true" aria-label="${escapeHtml(`${trip.name} · ${t('trip.tabChat')}`)}">
      <header class="trip-chat-top">
        <button class="icon-btn trip-chat-back" type="button" data-chat-back aria-label="${escapeHtml(t('settings.backAria'))}">${icon('arrowLeft', 20)}</button>
        <div class="trip-chat-title-wrap">
          <h2 class="trip-chat-title">${escapeHtml(trip.name)} · ${escapeHtml(t('trip.tabChat'))}</h2>
          <p class="trip-chat-sub">
            <span class="trip-live-dot ${statusLive ? 'is-live' : ''}"></span>
            <span data-chat-status>${escapeHtml(statusLabel)}</span>
            <span>·</span>
            <span data-chat-online-count>${escapeHtml(t('trip.onlineCount', { count: localizeDigits(String(onlineCount)) }))}</span>
          </p>
        </div>
        <button class="icon-btn trip-chat-close" type="button" data-chat-back aria-label="${escapeHtml(t('common.close'))}">${icon('close', 20)}</button>
      </header>
      <div class="trip-chat-members">
        ${onlineList.map((member) => {
          const isOnline = isPresenceOnline(member.user_id, member);
          const seen = presence.lastSeen[member.user_id] || member.last_seen_at;
          const avatarUrl = memberAvatarUrl(member, userId);
          return `<span class="trip-presence-chip${isOnline ? ' is-online' : ''}" data-presence-user="${escapeHtml(member.user_id || '')}" title="${escapeHtml(isOnline ? t('trip.online') : lastSeenLabel(seen))}">
            ${memberAvatarHtml(member.display_name, avatarUrl, 'is-xs')}
            <span class="presence-dot ${isOnline ? 'is-online' : ''}" aria-hidden="true"></span>
            <span>${escapeHtml(member.display_name)}</span>
            ${member.payment_status === 'pending' ? `<span class="trip-pending-dot" title="${escapeHtml(t('trip.payment.pending'))}"></span>` : ''}
          </span>`;
        }).join('')}
      </div>
      ${readOnly ? `<div class="card trip-chat-expired trip-chat-expired-full">${icon('clock', 20)} <p>${escapeHtml(t('trip.chatExpiredBanner'))}</p></div>` : ''}
      <div class="trip-chat-scroll" id="trip-chat-scroll"></div>
      ${readOnly ? '' : `
        <div class="trip-chat-reply" id="trip-chat-reply" ${replyToId ? '' : 'hidden'}>
          <span>${icon('repeat', 13)} ${escapeHtml(replyPreview)}</span>
          <button type="button" class="icon-btn" data-reply-cancel aria-label="${escapeHtml(t('common.close'))}">${icon('close', 14)}</button>
        </div>
        <form class="trip-chat-composer" id="trip-chat-form">
          <button class="icon-btn trip-chat-photo-btn" type="button" data-chat-photo-btn aria-label="${escapeHtml(t('trip.addPhoto'))}">${icon('image', 20)}</button>
          <input type="file" id="trip-chat-photo" accept="image/png,image/jpeg,image/webp" hidden />
          <textarea class="input trip-chat-input" id="trip-chat-input" rows="1" maxlength="4000" placeholder="${escapeHtml(t('trip.chatPlaceholder'))}">${escapeHtml(chatDraft)}</textarea>
          <button class="icon-btn trip-chat-send" type="submit" aria-label="${escapeHtml(t('trip.send'))}">${icon('send', 20)}</button>
        </form>`}
    </section>`;
}

function openChatImageViewer(url) {
  if (!url) return;
  document.querySelector('.chat-image-viewer')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'chat-image-viewer';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = `
    <div class="chat-image-viewer-top">
      <button class="chat-image-viewer-btn" type="button" data-viewer-close aria-label="${escapeHtml(t('common.close'))}">${icon('close', 18)} ${escapeHtml(t('common.close'))}</button>
      <button class="chat-image-viewer-btn" type="button" data-viewer-save>${icon('download', 18)} ${escapeHtml(t('trip.saveImage'))}</button>
    </div>
    <div class="chat-image-viewer-body"><img src="${escapeHtml(url)}" alt="${escapeHtml(t('trip.receiptPhoto'))}" /></div>`;
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (event) => { if (event.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  overlay.querySelector('[data-viewer-close]')?.addEventListener('click', close);
  overlay.querySelector('[data-viewer-save]')?.addEventListener('click', async () => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const ext = blob.type === 'image/png' ? 'png' : 'jpg';
      await downloadBlobFile(`walletplanner-chat-${Date.now()}.${ext}`, blob, blob.type || 'image/jpeg');
      toast(t('trip.imageSaved'));
    } catch (error) {
      console.error('Image save failed', error);
      toast(t('common.error'), 'error');
    }
  });
  document.body.appendChild(overlay);
}

async function purgeChatOutboxForMessage(msgId) {
  if (!msgId) return;
  const items = await getTripChatOutbox();
  const seqs = items.filter((item) => (
    (item.action === 'chat_delete' && item.message_id === msgId)
    || (item.action !== 'chat_delete' && item.message?.id === msgId)
  )).map((item) => item.seq);
  if (seqs.length) await removeTripChatOutboxItems(seqs);
}

function openDeleteMessageSheet({ ctx, msgId }) {
  openSheet({
    title: t('trip.deleteMessage'),
    className: 'is-confirm',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(t('trip.deleteMessage'))}</h2></div>
      <div class="sheet-body">
        <p class="sheet-message">${escapeHtml(t('trip.deleteMessageWarning'))}</p>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${escapeHtml(t('common.cancel'))}</button>
          <button class="btn danger" type="button" data-confirm-delete-msg>${icon('trash', 15)} ${escapeHtml(t('common.delete'))}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-confirm-delete-msg]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        const target = (ctx.messages || []).find((row) => row.id === msgId);
        const pendingMsg = Boolean(target && !Number(target.server_ts || 0));
        deletedChatIds.add(msgId);
        await purgeChatOutboxForMessage(msgId);
        await removeTripMessageLocal(msgId);
        if (target?.receipt_key) {
          if (String(target.receipt_key).startsWith('loc_')) deleteLocalFile(target.receipt_key).catch(() => {});
          forgetReceiptObject(target.receipt_key);
        }
        ctx.messages = (ctx.messages || []).filter((row) => row.id !== msgId);
        let serverConfirmed = false;
        if (isOnline()) {
          if (pendingMsg) sendTripFrame({ type: 'chat_delete', id: msgId });
          try {
            await request(`/api/trips/${encodeURIComponent(ctx.trip.id)}/messages/${encodeURIComponent(msgId)}`, { method: 'DELETE', timeout: 25_000 });
            serverConfirmed = true;
          } catch (error) {
            // 404 on a sent message means it is already gone; on a pending
            // send the row may not exist yet, so queue the delete for retry.
            if (Number(error?.status) === 404 && !pendingMsg) serverConfirmed = true;
          }
        }
        if (!serverConfirmed) {
          await queueTripChat({ trip_id: ctx.trip.id, action: 'chat_delete', message_id: msgId });
          if (isOnline()) flushTripChatOutbox(ctx.trip.id).catch(() => {});
        }
        close();
        toast(t('trip.messageDeleted'));
        scheduleRepaint();
      });
    },
  });
}

function wireChat(root, ctx) {
  const scroll = root.querySelector('#trip-chat-scroll');
  const { trip, members, userId } = ctx;
  const memberList = tripMembers(trip.id, members);
  const stored = ctx.messages.slice().sort((a, b) => {
    const ct = Number(a.client_ts || 0) - Number(b.client_ts || 0);
    if (ct) return ct;
    const st = Number(a.server_ts || 0) - Number(b.server_ts || 0);
    return st || String(a.id).localeCompare(String(b.id));
  });
  const readOnly = tripIsClosed(trip);
  if (scroll) {
    const visible = stored.filter((m) => !m.deleted_at);
    scroll.innerHTML = visible.length ? visible.map((msg) => chatMessageHtml(msg, memberList, userId, readOnly)).join('')
      : `<div class="empty trip-chat-empty"><div class="empty-icon">${icon('message', 24)}</div><h3>${escapeHtml(t('trip.chatEmptyTitle'))}</h3><p>${escapeHtml(t('trip.chatEmptyBody'))}</p></div>`;
    hydratePhotos(scroll);
    const memory = chatScrollMemory && chatScrollMemory.tripId === ctx.trip.id ? chatScrollMemory : null;
    chatScrollMemory = null;
    if (memory && !memory.stick) {
      // Restore the old position after the new DOM lays out.
      const restore = () => { scroll.scrollTop = memory.top; };
      restore();
      requestAnimationFrame(() => {
        restore();
        requestAnimationFrame(restore);
      });
    } else {
      scrollChatToBottom(scroll);
    }
  }

  const input = root.querySelector('#trip-chat-input');
  input?.addEventListener('input', () => {
    chatDraft = input.value;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 110)}px`;
  });
  // Enter sends the message; Shift+Enter adds a new line.
  input?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    root.querySelector('#trip-chat-form')?.requestSubmit();
  });

  root.querySelector('[data-reply-cancel]')?.addEventListener('click', () => {
    replyToId = null; replyPreview = '';
    updateReplyBar(root);
    input?.focus({ preventScroll: true });
  });
  // One delegated click handler also covers messages added live later.
  const stream = root.querySelector('#trip-chat-scroll');
  if (stream && !stream.dataset.actionsBound) {
    stream.dataset.actionsBound = '1';
    stream.addEventListener('click', async (event) => {
      const replyBtn = event.target.closest('[data-reply-to]');
      if (replyBtn) {
        const msg = (ctx.messages || []).find((m) => m.id === replyBtn.dataset.replyTo);
        if (!msg) return;
        replyToId = msg.id;
        replyPreview = msg.body ? `${msg.sender_name_snapshot}: ${msg.body.slice(0, 80)}` : `${msg.sender_name_snapshot}: ${t('trip.replyPhoto')}`;
        updateReplyBar(root);
        input?.focus({ preventScroll: true });
        return;
      }
      const deleteBtn = event.target.closest('[data-delete-msg]');
      if (deleteBtn) {
        openDeleteMessageSheet({ ctx, msgId: deleteBtn.dataset.deleteMsg });
        return;
      }
      const reactChip = event.target.closest('[data-react-open]');
      if (reactChip) {
        const msgEl = reactChip.closest('[data-msg-id]');
        const msg = (ctx.messages || []).find((m) => m.id === msgEl?.dataset.msgId);
        if (msg) {
          openReactionListSheet({
            trip,
            members,
            message: msg,
          });
        }
        return;
      }
      const photo = event.target.closest('.trip-msg-photo');
      if (photo) {
        const img = photo.querySelector('img');
        if (img?.src) openChatImageViewer(img.src);
        return;
      }
      const expenseBtn = event.target.closest('[data-log-expense]');
      if (expenseBtn) {
        openTxSheet({ root, ctx, type: 'expense', presetReceiptKey: expenseBtn.dataset.logExpense });
      }
    });
  }
  if (stream && !stream.dataset.chatReactBound) {
    stream.dataset.chatReactBound = '1';
    chatLongPressCleanup = bindChatLongPress(stream, {
      targetSelector: '.trip-msg-bubble, .trip-msg-photo',
      resolve(bubble) {
        const msgEl = bubble.closest('.trip-msg');
        if (!msgEl) return null;
        const id = msgEl.dataset.msgId || '';
        const message = (ctx.messages || []).find((row) => row.id === id);
        if (!message) return null;
        const myId = getActiveUserId();
        if (!myId) return null;
        if (message.status === 'pending' || message._pending) return null;
        if (tripIsClosed(ctx.trip)) return null;
        return { message, id };
      },
      onLongPress({ message, id, anchor }) {
        const summary = summarizeReactions(message.reactions, getActiveUserId());
        openReactionPopover({
          anchor,
          value: summary.mine,
          labels: tripReactionLabels(),
          onPick: (picked) => { reactToMessage(id, picked); },
        });
      },
    });
  }

  const photoInput = root.querySelector('#trip-chat-photo');
  root.querySelector('[data-chat-photo-btn]')?.addEventListener('click', () => photoInput?.click());
  photoInput?.addEventListener('change', async () => {
    const file = photoInput.files?.[0];
    if (!file) return;
    let key = null;
    try {
      if (isOnline()) key = await uploadReceipt(file, { tripId: trip.id, tripKind: 'chat' });
      else key = await saveLocalFile(file);
    } catch {
      key = await saveLocalFile(file);
    }
    if (!key) return;
    await sendChatMessage({ body: '', receipt_key: key });
    photoInput.value = '';
  });

  const form = root.querySelector('#trip-chat-form');
  // The send button must not steal focus from the text field. On a phone that
  // closes the keyboard, and on desktop it defocuses the field after each send.
  const sendButton = form?.querySelector('.trip-chat-send');
  if (sendButton) {
    sendButton.addEventListener('mousedown', (event) => event.preventDefault());
    sendButton.addEventListener('pointerdown', (event) => {
      if (event.pointerType && event.pointerType !== 'touch') event.preventDefault();
    });
  }
  const keepInputFocus = () => {
    if (!input) return;
    input.focus({ preventScroll: true });
  };
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = String(input?.value || '').trim();
    if (!body) { keepInputFocus(); return; }
    if (input) {
      input.value = '';
      input.style.height = 'auto';
    }
    chatDraft = '';
    keepInputFocus();
    await sendChatMessage({ body });
    keepInputFocus();
  });

  async function reactToMessage(msgId, picked) {
    const message = (ctx.messages || []).find((row) => row.id === msgId);
    if (!message) return;
    const myId = getActiveUserId();
    if (!myId) return;
    if (tripIsClosed(ctx.trip)) { toast(t('trip.closedReadOnly')); return; }
    if (!isOnline()) { toast(t('trip.needsOnline'), 'error'); return; }
    const previous = message.reactions ?? null;
    const next = toggleUserReaction(previous, myId, picked);
    if (next === previous) return;
    const nextMine = parseReactions(next)[myId] || null;
    message.reactions = next;
    await cacheTripMessage(message);
    applyReactionDom(root, ctx, message, true, nextMine);
    try {
      const response = await request(
        `/api/trips/${encodeURIComponent(ctx.trip.id)}/messages/${encodeURIComponent(msgId)}/reaction`,
        { method: 'PATCH', body: { reaction: nextMine }, timeout: 25_000 },
      );
      const saved = response?.data?.reactions;
      if (saved !== undefined && (saved ?? null) !== (message.reactions ?? null)) {
        message.reactions = saved;
        await cacheTripMessage(message);
        applyReactionDom(root, ctx, message, true, nextMine);
      }
    } catch (error) {
      message.reactions = previous;
      await cacheTripMessage(message);
      applyReactionDom(root, ctx, message, false);
      toast(error?.message || t('trip.needsOnline'), 'error');
    }
  }

  async function sendChatMessage({ body, receipt_key = null }) {
    if (tripIsClosed(trip)) {
      toast(t('trip.closedReadOnly'));
      return;
    }
    const myId = getActiveUserId();
    const me = memberList.find((m) => m.user_id === myId);
    const now = Date.now();
    const msgId = UUID();
    const message = {
      id: msgId, trip_id: trip.id, sender_user_id: myId,
      sender_name_snapshot: me?.display_name || t('trip.memberFallback'),
      body: body || null, reply_to_id: replyToId || null,
      reply_preview_snapshot: replyToId ? replyPreview : null,
      receipt_key: receipt_key || null,
      client_ts: now, server_ts: 0, created_at: now, deleted_at: null, status: 'pending',
    };
    ctx.messages = [...(ctx.messages || []), message];
    await cacheTripMessage(message);
    await queueTripChat({ trip_id: trip.id, message });
    replyToId = null;
    replyPreview = '';
    updateReplyBar(root);
    // Show the message without rebuilding the chat screen, so focus stays.
    appendChatMessage(root, ctx, message);
    if (isOnline()) {
      const onlineNow = sendTripFrame({ type: 'chat_send', ...message });
      if (!onlineNow) {
        flushTripChatOutbox(trip.id).then(() => { refreshTripMessages(trip.id).then(async (data) => {
          for (const m of data?.messages || []) await cacheTripMessage(m);
          scheduleRepaint();
        }).catch(() => {}); }).catch(() => {});
      } else {
        // Server WS frame will ack; also flush REST once in case socket is read-only.
        setTimeout(() => { if (!isOnline()) return; }, 100);
      }
    }
  }
}

/* --------------------------------- members -------------------------------- */

function membersHtml({ trip, members, myMember, manager, summary, currency, validUntil, archived = false, closed = false }) {
  const memberList = tripMembers(trip.id, members);
  const invite = (trip.invites || [])[0];
  const manager_ = manager;
  const canWrite = !closed;
  const canDelete = archived ? manager_ : (myMember?.role === 'head');
  const link = invite ? `${window.location.origin}/trip/join/${invite.invite_code}` : '';
  return `
    ${manager_ && canWrite ? `
    <section class="card">
      <div class="section-head"><h2 class="section-title">${escapeHtml(t('trip.inviteTitle'))}</h2></div>
      <p class="chart-sub">${escapeHtml(t('trip.inviteHint'))}</p>
      ${invite ? `
        <div class="trip-invite-box">
          <div class="family-code-display">${escapeHtml(invite.invite_code)}</div>
          <div class="trip-invite-actions">
            <button class="btn sm" type="button" data-trip-copy-code>${icon('copy', 15)} ${escapeHtml(t('trip.copyCode'))}</button>
            <button class="btn sm" type="button" data-trip-copy-link>${icon('copy', 15)} ${escapeHtml(t('trip.copyLink'))}</button>
          </div>
          <p class="field-hint">${escapeHtml(t('trip.expiresOn', { date: fmtDate(invite.expires_at, 'long') }))}</p>
        </div>` : ''}
      <div class="trip-invite-actions">
        <button class="btn sm primary" type="button" data-trip-new-invite>${icon('plus', 15)} ${escapeHtml(t('trip.newInvite'))}</button>
      </div>
      <form class="trip-email-invite-form" id="trip-email-invite-form" novalidate>
        <label class="label" for="trip-invite-email">${escapeHtml(t('trip.inviteEmailLabel'))}</label>
        <div class="trip-email-invite-row">
          <textarea class="input trip-invite-emails" id="trip-invite-email" inputmode="email" autocomplete="off"
            rows="2" maxlength="1200" placeholder="${escapeHtml(t('trip.inviteEmailPlaceholder'))}"></textarea>
          <button class="btn sm primary" type="submit">${icon('send', 15)} ${escapeHtml(t('trip.sendInvite'))}</button>
        </div>
        <p class="field-hint">${escapeHtml(t('trip.inviteEmailHint'))}</p>
        <p class="field-error" id="trip-email-invite-error" role="alert" hidden></p>
      </form>
    </section>

    <section class="card">
      <div class="section-head"><h2 class="section-title">${escapeHtml(t('trip.addGuestTitle'))}</h2></div>
      <p class="chart-sub">${escapeHtml(t('trip.addGuestHint'))}</p>
      <form class="trip-guest-form" id="trip-guest-form">
        <input class="input" id="trip-guest-name" maxlength="80" placeholder="${escapeHtml(t('trip.guestName'))}" autocomplete="off" />
        <button class="btn sm" type="submit">${icon('plus', 15)} ${escapeHtml(t('trip.addGuest'))}</button>
      </form>
    </section>` : ''}

    <section class="card">
      <div class="section-head"><h2 class="section-title">${escapeHtml(t('trip.membersTitle'))}</h2><span class="count">${localizeDigits(String(memberList.length))}</span></div>
      <div class="trip-member-list">
        ${memberList.map((member) => {
          const isMe = member.user_id === getActiveUserId();
          const canEditPayment = manager_ || member.payment_status !== 'done';
          return `<div class="trip-member-row">
            <div class="trip-member-main">
              <strong>${escapeHtml(member.display_name)}${isMe ? ` · ${escapeHtml(t('trip.you'))}` : ''}</strong>
              <span class="field-hint">${escapeHtml(member.role === 'head' ? t('trip.roleHead') : member.role === 'co_admin' ? t('trip.roleCoAdmin') : t('trip.roleMember'))} · ${escapeHtml(t(`trip.payment.${member.payment_status}`))}${member.is_guest ? ` · ${escapeHtml(t('trip.guest'))}` : ''}</span>
            </div>
            <div class="trip-member-actions">
              ${manager_ && canWrite && member.role !== 'head' ? `
                <button class="pill-action" type="button" data-trip-member-payment="${escapeHtml(member.id)}" data-next="${member.payment_status === 'done' ? 'pending' : member.payment_status === 'claimed' ? 'done' : 'done'}">${escapeHtml(member.payment_status === 'done' ? t('trip.markPending') : t('trip.markPaid'))}</button>
                <button class="pill-action" type="button" data-trip-member-role="${escapeHtml(member.id)}" data-next="${member.role === 'co_admin' ? 'member' : 'co_admin'}">${escapeHtml(member.role === 'co_admin' ? t('trip.makeMember') : t('trip.makeCoAdmin'))}</button>
                <button class="pill-action danger-text" type="button" data-trip-member-remove="${escapeHtml(member.id)}">${icon('trash', 13)}</button>
              ` : ''}
              ${isMe && canWrite && member.payment_status !== 'done' ? `<button class="pill-action" type="button" data-trip-claim>${escapeHtml(member.payment_status === 'claimed' ? t('trip.payment.claimed') : t('trip.claimPaid'))}</button>` : ''}
            </div>
          </div>`;
        }).join('')}
      </div>
    </section>

    <section class="card">
      <div class="section-head"><h2 class="section-title">${escapeHtml(t('trip.settingsTitle'))}</h2></div>
      <div class="trip-setting-rows">
        ${manager_ && canWrite ? `<div class="trip-setting-row">
          <div><strong>${escapeHtml(t('trip.extendValidity'))}</strong><span class="field-hint">${escapeHtml(t('trip.currentValidity', { date: fmtDate(validUntil, 'long') }))}</span></div>
          <button class="btn sm" type="button" data-trip-extend>${icon('calendar', 15)} ${escapeHtml(t('common.edit'))}</button>
        </div>` : `<div class="trip-setting-row"><div><strong>${escapeHtml(t('trip.validUntil'))}</strong><span class="field-hint">${escapeHtml(fmtDate(validUntil, 'long'))}</span></div></div>`}
        <div class="trip-setting-row trip-export-row">
          <div><strong>${escapeHtml(t('trip.exportTitle'))}</strong><span class="field-hint">${escapeHtml(t('trip.exportHint'))}</span></div>
          <div class="trip-export-actions">
            <button class="btn sm" type="button" data-trip-export="pdf">${icon('file', 15)} PDF</button>
            <button class="btn sm" type="button" data-trip-export="xls">${icon('download', 15)} Excel</button>
          </div>
        </div>
      </div>
    </section>

    ${canDelete ? `<section class="card trip-danger-card">
      <div class="section-head"><h2 class="section-title">${escapeHtml(t('trip.dangerTitle'))}</h2></div>
      <p class="chart-sub">${escapeHtml(archived ? t('trip.archivedDeleteHint') : t('trip.dangerHint'))}</p>
      <button class="btn danger block" type="button" data-trip-delete>${icon('trash', 16)} ${escapeHtml(t('trip.deleteTrip'))}</button>
    </section>` : ''}`;
}

function wireMembers(root, ctx) {
  const { trip, members, currency } = ctx;
  const myMember = members.find((row) => row.trip_id === trip.id && row.user_id === getActiveUserId());
  const manager = canManageTrip(myMember);
  const invite = (trip.invites || [])[0];
  const copy = async (text, successKey) => {
    try { await navigator.clipboard.writeText(text); toast(t(successKey)); } catch { toast(text); }
  };
  root.querySelector('[data-trip-copy-code]')?.addEventListener('click', () => copy(invite?.invite_code || '', 'trip.codeCopied'));
  root.querySelector('[data-trip-copy-link]')?.addEventListener('click', () => copy(invite ? `${window.location.origin}/trip/join/${invite.invite_code}` : '', 'trip.linkCopied'));
  root.querySelector('[data-trip-new-invite]')?.addEventListener('click', async () => {
    if (!isOnline()) { toast(t('trip.needsOnline'), 'error'); return; }
    try {
      await request(`/api/trips/${encodeURIComponent(trip.id)}/invites`, { method: 'POST', body: {} });
      toast(t('trip.inviteCreated'));
      await refreshTripDetail(trip.id);
      scheduleRepaint();
    } catch (error) { toast(error.message, 'error'); }
  });
  const emailInviteForm = root.querySelector('#trip-email-invite-form');
  const emailInput = root.querySelector('#trip-invite-email');
  const resizeEmailInput = () => {
    if (!emailInput) return;
    emailInput.style.height = 'auto';
    emailInput.style.height = `${Math.min(emailInput.scrollHeight, 132)}px`;
  };
  emailInput?.addEventListener('input', resizeEmailInput);
  resizeEmailInput();
  emailInviteForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = root.querySelector('#trip-email-invite-error');
    const button = emailInviteForm.querySelector('button[type="submit"]');
    const emails = [];
    for (const raw of emailInput.value.split(/[\s,;]+/)) {
      const value = raw.trim().toLowerCase();
      if (!value) continue;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        errorBox.textContent = t('trip.inviteEmailInvalid');
        errorBox.hidden = false;
        return;
      }
      if (!emails.includes(value)) emails.push(value);
    }
    errorBox.hidden = true;
    if (!emails.length) {
      errorBox.textContent = t('trip.inviteEmailInvalid');
      errorBox.hidden = false;
      return;
    }
    if (!isOnline()) { toast(t('trip.needsOnline'), 'error'); return; }
    setBusy(button, true, t('trip.sendingInvite'));
    try {
      const response = await request(`/api/trips/${encodeURIComponent(trip.id)}/invites`, {
        method: 'POST', body: { emails }, timeout: 25_000,
      });
      const result = response?.data || {};
      const results = Array.isArray(result.results) ? result.results : [];
      const sent = Number(result.sent_count || (result.email_sent ? 1 : 0));
      const skipped = Number(result.skipped_count || results.filter((row) => row.status === 'already_member').length);
      const failed = Number(result.failed_count || results.filter((row) => row.status === 'failed').length);
      emailInput.value = '';
      resizeEmailInput();
      setBusy(button, false);
      if (emails.length === 1) {
        if (sent) toast(t('trip.inviteEmailSent', { email: emails[0] }));
        else toast(t('trip.inviteEmailFailed'), 'error');
      } else if (sent && !skipped && !failed) {
        toast(t('trip.inviteEmailsSent', { count: sent }));
      } else if (sent) {
        toast(t('trip.inviteEmailsPartial', { sent, skipped, failed }));
      } else {
        errorBox.textContent = t('trip.inviteEmailsNone', { skipped, failed });
        errorBox.hidden = false;
      }
      await refreshTripDetail(trip.id);
      scheduleRepaint();
    } catch (error) {
      setBusy(button, false);
      if (error?.code === 'already_member') {
        errorBox.textContent = t('trip.alreadyMember');
        errorBox.hidden = false;
      } else if (error?.code === 'invalid_email') {
        errorBox.textContent = t('trip.inviteEmailInvalid');
        errorBox.hidden = false;
      } else {
        errorBox.textContent = error.message || t('trip.inviteEmailFailed');
        errorBox.hidden = false;
      }
    }
  });
  root.querySelector('#trip-guest-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = root.querySelector('#trip-guest-name');
    const name = input.value.trim();
    if (!name) return;
    if (!isOnline()) { toast(t('trip.needsOnline'), 'error'); return; }
    try {
      await request(`/api/trips/${encodeURIComponent(trip.id)}/members`, { method: 'POST', body: { display_name: name } });
      input.value = '';
      toast(t('trip.guestAdded'));
      await refreshTripDetail(trip.id);
      scheduleRepaint();
    } catch (error) { toast(error.message, 'error'); }
  });
  root.querySelectorAll('[data-trip-member-payment]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!isOnline()) { toast(t('trip.needsOnline'), 'error'); return; }
      try {
        await request(`/api/trips/${encodeURIComponent(trip.id)}/members/${encodeURIComponent(button.dataset.tripMemberPayment)}`, {
          method: 'PATCH', body: { payment_status: button.dataset.next },
        });
        await refreshTripDetail(trip.id);
        scheduleRepaint();
      } catch (error) { toast(error.message, 'error'); }
    });
  });
  root.querySelectorAll('[data-trip-member-role]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!isOnline()) { toast(t('trip.needsOnline'), 'error'); return; }
      try {
        await request(`/api/trips/${encodeURIComponent(trip.id)}/members/${encodeURIComponent(button.dataset.tripMemberRole)}`, {
          method: 'PATCH', body: { role: button.dataset.next },
        });
        await refreshTripDetail(trip.id);
        scheduleRepaint();
      } catch (error) { toast(error.message, 'error'); }
    });
  });
  root.querySelectorAll('[data-trip-member-remove]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!isOnline()) { toast(t('trip.needsOnline'), 'error'); return; }
      const ok = await confirmSheet({ title: t('common.deleteConfirmTitle'), message: t('common.deleteConfirmMessage'), confirmLabel: t('common.remove'), danger: true });
      if (!ok) return;
      try {
        await request(`/api/trips/${encodeURIComponent(trip.id)}/members/${encodeURIComponent(button.dataset.tripMemberRemove)}`, { method: 'DELETE' });
        toast(t('trip.memberRemoved'));
        await refreshTripDetail(trip.id);
        scheduleRepaint();
      } catch (error) { toast(error.message, 'error'); }
    });
  });
  root.querySelector('[data-trip-claim]')?.addEventListener('click', async () => {
    if (!myMember) return;
    if (!isOnline()) { toast(t('trip.needsOnline'), 'error'); return; }
    try {
      const next = myMember.payment_status === 'claimed' ? 'pending' : 'claimed';
      await request(`/api/trips/${encodeURIComponent(trip.id)}/me`, { method: 'PATCH', body: { payment_status: next } });
      toast(t(next === 'claimed' ? 'trip.claimSent' : 'trip.claimCancelled'));
      await refreshTripDetail(trip.id);
      scheduleRepaint();
    } catch (error) { toast(error.message, 'error'); }
  });
  root.querySelector('[data-trip-extend]')?.addEventListener('click', () => {
    if (!manager) return;
    const current = new Date(Number(trip.valid_until || Date.now())).toISOString().slice(0, 10);
    openSheet({
      title: t('trip.extendValidity'),
      render: () => `
        <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(t('trip.extendValidity'))}</h2>
          <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close')}</button>
        </div>
        <div class="sheet-body">
          <p class="sheet-hint">${escapeHtml(t('trip.extendHint'))}</p>
          <form class="family-form" id="trip-extend-form">
            <div class="field"><label class="label" for="trip-extend-date">${escapeHtml(t('trip.validUntil'))}</label>
              <input class="input" id="trip-extend-date" type="date" value="${current}" /></div>
            <p class="field-error" id="trip-extend-error" role="alert" hidden></p>
            <button class="btn primary block" type="submit">${icon('check', 18)} ${escapeHtml(t('common.save'))}</button>
          </form>
        </div>`,
      mount: (sheet, close) => {
        sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
        sheet.querySelector('#trip-extend-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const errorBox = sheet.querySelector('#trip-extend-error');
          errorBox.hidden = true;
          const value = sheet.querySelector('#trip-extend-date').value;
          if (!value) { errorBox.textContent = t('trip.validRequired'); errorBox.hidden = false; return; }
          if (!isOnline()) { errorBox.textContent = t('trip.needsOnline'); errorBox.hidden = false; return; }
          const validUntil = inputValueToMs(value) + 24 * 60 * 60 * 1000 - 1;
          const button = sheet.querySelector('button[type="submit"]');
          setBusy(button, true);
          try {
            await request(`/api/trips/${encodeURIComponent(trip.id)}`, { method: 'PATCH', body: { valid_until: validUntil } });
            close();
            toast(t('trip.validityUpdated'));
            await refreshTripDetail(trip.id);
            scheduleRepaint();
          } catch (error) { errorBox.textContent = error.message; errorBox.hidden = false; setBusy(button, false); }
        });
      },
    });
  });
  root.querySelectorAll('[data-trip-export]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        if (button.dataset.tripExport === 'pdf') {
          setBusy(button, true);
          const mode = await exportTripPdf(trip, ctx.members, ctx.categoryBudgets, ctx.transactions);
          setBusy(button, false);
          if (mode === 'blocked') toast(t('settings.pdfBlocked'), 'error');
          else if (mode === 'downloaded') toast(t('trip.pdfDownloaded'));
          else toast(t('trip.pdfReady'));
        } else {
          setBusy(button, true);
          await exportTripExcel(trip, ctx.members, ctx.categoryBudgets, ctx.transactions);
          setBusy(button, false);
          toast(t('trip.excelDownloaded'));
        }
      } catch (error) {
        setBusy(button, false);
        console.error('Trip export failed', error);
        toast(t('trip.exportFailed'), 'error');
      }
    });
  });
  root.querySelector('[data-trip-delete]')?.addEventListener('click', () => openDeleteTripSheet({ root, ctx }));
}

/* ------------------------------ onboarding + delete ------------------------ */

function openTripTourSheet({ trip, onDone }) {
  const userId = getActiveUserId() || 'local';
  const key = `wp_trip_tour_${userId}_${trip.id}`;
  const slides = [
    { icon: 'receipt', title: 'trip.tourLedgerTitle', body: 'trip.tourLedgerBody' },
    { icon: 'budget', title: 'trip.tourBudgetTitle', body: 'trip.tourBudgetBody' },
    { icon: 'chart', title: 'trip.tourInsightsTitle', body: 'trip.tourInsightsBody' },
    { icon: 'users', title: 'trip.tourMembersTitle', body: 'trip.tourMembersBody' },
  ];
  let index = 0;
  openSheet({
    title: t('trip.tourTitle'),
    className: 'trip-tour-sheet',
    dismissible: false,
    render: () => `
      <div class="sheet-head"><div><p class="field-hint">${escapeHtml(trip.name)}</p><h2 class="sheet-title">${escapeHtml(t('trip.tourTitle'))}</h2></div>
        <button class="icon-btn" type="button" data-tour-skip aria-label="${escapeHtml(t('common.skip'))}">${icon('close', 18)}</button>
      </div>
      <div class="sheet-body trip-tour-body">
        <div class="trip-tour-dots">${slides.map((_, i) => `<span class="trip-tour-dot${i === 0 ? ' is-active' : ''}" data-tour-dot="${i}"></span>`).join('')}</div>
        <div class="trip-tour-slide" data-tour-slide>
          <span class="trip-tour-icon tile tile-teal">${icon(slides[0].icon, 28)}</span>
          <p class="trip-tour-step">${escapeHtml(t('trip.tourStep', { step: localizeDigits('1'), total: localizeDigits(String(slides.length)) }))}</p>
          <h3 class="trip-tour-title">${escapeHtml(t(slides[0].title))}</h3>
          <p class="trip-tour-text">${escapeHtml(t(slides[0].body))}</p>
        </div>
        <div class="trip-tour-actions">
          <button class="btn ghost" type="button" data-tour-prev hidden>${escapeHtml(t('common.back'))}</button>
          <button class="btn ghost" type="button" data-tour-skip>${escapeHtml(t('common.skip'))}</button>
          <button class="btn primary" type="button" data-tour-next>${escapeHtml(t('common.continue'))} ${icon('arrowRight', 16)}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      const done = () => {
        try { localStorage.setItem(key, '1'); } catch { /* ignore */ }
        close();
        onDone?.();
      };
      const paint = () => {
        const slide = slides[index];
        const host = sheet.querySelector('[data-tour-slide]');
        if (host) {
          host.innerHTML = `
            <span class="trip-tour-icon tile tile-teal">${icon(slide.icon, 28)}</span>
            <p class="trip-tour-step">${escapeHtml(t('trip.tourStep', { step: localizeDigits(String(index + 1)), total: localizeDigits(String(slides.length)) }))}</p>
            <h3 class="trip-tour-title">${escapeHtml(t(slide.title))}</h3>
            <p class="trip-tour-text">${escapeHtml(t(slide.body))}</p>`;
        }
        sheet.querySelectorAll('[data-tour-dot]').forEach((dot, i) => dot.classList.toggle('is-active', i === index));
        const prev = sheet.querySelector('[data-tour-prev]');
        if (prev) prev.hidden = index === 0;
        const next = sheet.querySelector('[data-tour-next]');
        if (next) {
          const last = index === slides.length - 1;
          next.innerHTML = `${escapeHtml(last ? t('trip.tourDone') : t('common.continue'))} ${last ? icon('check', 16) : icon('arrowRight', 16)}`;
        }
      };
      sheet.querySelectorAll('[data-tour-skip]').forEach((button) => button.addEventListener('click', done));
      sheet.querySelector('[data-tour-prev]')?.addEventListener('click', () => { if (index > 0) { index -= 1; paint(); } });
      sheet.querySelector('[data-tour-next]')?.addEventListener('click', () => {
        if (index < slides.length - 1) { index += 1; paint(); return; }
        done();
      });
    },
  });
}

function openOnboardingSheet({ root, trip, member, onDone }) {
  const currency = trip.currency || 'BDT';
  const paymentOptions = [['pending', t('trip.payment.pending')], ['claimed', t('trip.payment.claimed')]];
  openSheet({
    title: t('trip.onboardingTitle'),
    dismissible: false,
    render: () => `
      <div class="sheet-head"><div><p class="field-hint">${escapeHtml(trip.name)}</p><h2 class="sheet-title">${escapeHtml(t('trip.onboardingTitle'))}</h2></div></div>
      <div class="sheet-body">
        <p class="sheet-hint">${escapeHtml(t('trip.onboardingHint'))}</p>
        <form class="family-form" id="trip-onboard-form" novalidate>
          <div class="field">
            <label class="label" for="trip-onboard-name">${escapeHtml(t('trip.displayName'))}</label>
            <input class="input" id="trip-onboard-name" maxlength="80" value="${escapeHtml(member.display_name || '')}" autocomplete="off" />
          </div>
          <div class="field">
            <span class="label">${escapeHtml(t('trip.paymentStatus'))}</span>
            <div class="chips" id="trip-onboard-payment">
              ${paymentOptions.map(([value, label]) => `<button class="chip" type="button" data-pay="${value}" aria-pressed="${value === (member.payment_status === 'claimed' ? 'claimed' : 'pending')}">${escapeHtml(label)}</button>`).join('')}
            </div>
            <p class="field-hint">${escapeHtml(t('trip.paymentClaimHint'))}</p>
          </div>
          <div class="field">
            <label class="label" for="trip-onboard-cash">${icon('lock', 13)} ${escapeHtml(t('trip.personalCashAmount'))} <span class="field-hint">${escapeHtml(t('dashboard.optional'))}</span></label>
            <input class="input" id="trip-onboard-cash" inputmode="decimal" value="${(Number(member.personal_cash_minor || 0) / 100).toFixed(2)}" />
            <p class="field-hint">${escapeHtml(t('trip.privateCashHint'))}</p>
          </div>
          <p class="field-error" id="trip-onboard-error" role="alert" hidden></p>
          <button class="btn primary block" type="submit">${icon('check', 18)} ${escapeHtml(t('trip.confirmJoin'))}</button>
        </form>
      </div>`,
    mount: (sheet, close) => {
      let paymentStatus = member.payment_status === 'claimed' ? 'claimed' : 'pending';
      sheet.querySelectorAll('[data-pay]').forEach((chip) => {
        chip.addEventListener('click', () => {
          paymentStatus = chip.dataset.pay;
          sheet.querySelectorAll('[data-pay]').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.pay === paymentStatus)));
        });
      });
      sheet.querySelector('#trip-onboard-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const errorBox = sheet.querySelector('#trip-onboard-error');
        errorBox.hidden = true;
        const displayName = sheet.querySelector('#trip-onboard-name').value.trim();
        const cashMinor = parseAmountToMinor(sheet.querySelector('#trip-onboard-cash').value || '0', currency);
        if (!displayName) { errorBox.textContent = t('trip.displayNameRequired'); errorBox.hidden = false; return; }
        if (!Number.isSafeInteger(cashMinor) || cashMinor < 0) { errorBox.textContent = t('trip.budgetInvalid'); errorBox.hidden = false; return; }
        if (!isOnline()) { errorBox.textContent = t('trip.needsOnline'); errorBox.hidden = false; return; }
        const button = sheet.querySelector('button[type="submit"]');
        setBusy(button, true);
        try {
          await request(`/api/trips/${encodeURIComponent(trip.id)}/me`, {
            method: 'PATCH', body: { display_name: displayName, payment_status: paymentStatus, personal_cash_minor: cashMinor },
          });
          await putTripLocalRow('trip_members', { ...member, display_name: displayName, payment_status: paymentStatus, personal_cash_minor: cashMinor, confirmed_at: Date.now() });
          close();
          toast(t('trip.welcomeTrip'));
          if (onDone) onDone();
        } catch (error) {
          errorBox.textContent = error.message || t('trip.onboardFailed');
          errorBox.hidden = false;
          setBusy(button, false);
        }
      });
    },
  });
}

function openDeleteTripSheet({ root, ctx }) {
  const { trip } = ctx;
  openSheet({
    title: t('trip.deleteTitle'),
    className: 'is-confirm',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(t('trip.deleteTitle'))}</h2></div>
      <div class="sheet-body">
        <p class="sheet-message">${escapeHtml(t('trip.deleteWarning', { name: trip.name }))}</p>
        <form class="family-form" id="trip-delete-form" novalidate>
          <div class="field">
            <label class="label" for="trip-delete-confirm">${escapeHtml(t('trip.deleteTypeName', { name: trip.name }))}</label>
            <input class="input" id="trip-delete-confirm" autocomplete="off" placeholder="${escapeHtml(trip.name)}" />
          </div>
          <p class="field-error" id="trip-delete-error" role="alert" hidden></p>
          <div class="sheet-actions">
            <button class="btn" type="button" data-act="close">${escapeHtml(t('common.cancel'))}</button>
            <button class="btn danger" type="submit" id="trip-delete-submit">${escapeHtml(t('trip.deleteForever'))}</button>
          </div>
        </form>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      sheet.querySelector('#trip-delete-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const errorBox = sheet.querySelector('#trip-delete-error');
        errorBox.hidden = true;
        const typed = sheet.querySelector('#trip-delete-confirm').value.trim();
        if (typed !== trip.name) { errorBox.textContent = t('trip.deleteNameMismatch'); errorBox.hidden = false; return; }
        if (!isOnline()) { errorBox.textContent = t('trip.needsOnline'); errorBox.hidden = false; return; }
        const button = sheet.querySelector('#trip-delete-submit');
        setBusy(button, true, t('trip.deleting'));
        try {
          await request(`/api/trips/${encodeURIComponent(trip.id)}`, { method: 'DELETE', body: { confirmName: typed }, timeout: 30_000 });
          close();
          toast(t('trip.deleted'));
          await refreshTrips();
          navigate('/trips');
        } catch (error) {
          errorBox.textContent = error.message || t('trip.deleteFailed');
          errorBox.hidden = false;
          setBusy(button, false);
        }
      });
    },
  });
}
