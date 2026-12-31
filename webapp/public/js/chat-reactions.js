/**
 * Messenger-style chat reactions: long-press a message bubble to open a
 * small reaction popup, pick one of six reactions, and the reaction sticks
 * to the bubble with an animated badge. Trip reactions store a JSON map of
 * user ids; local AI reactions store one value per message.
 */

export const CHAT_REACTIONS = [
  { id: 'love', emoji: '❤️', labelKey: 'reactLove', label: 'Love' },
  { id: 'haha', emoji: '😂', labelKey: 'reactHaha', label: 'Haha' },
  { id: 'like', emoji: '👍', labelKey: 'reactLike', label: 'Like' },
  { id: 'dislike', emoji: '👎', labelKey: 'reactDislike', label: 'Dislike' },
  { id: 'sad', emoji: '😢', labelKey: 'reactSad', label: 'Sad' },
  { id: 'angry', emoji: '😡', labelKey: 'reactAngry', label: 'Angry' },
];
export const REACTION_LIKE = 'like';
export const REACTION_DISLIKE = 'dislike';

const REACTION_BY_ID = new Map(CHAT_REACTIONS.map((item) => [item.id, item]));

export function getReactionMeta(value) {
  return typeof value === 'string' ? REACTION_BY_ID.get(value) || null : null;
}

export function isReaction(value) {
  return REACTION_BY_ID.has(value);
}

export function parseReactions(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return {};
    try { value = JSON.parse(text); } catch { return {}; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [userId, reaction] of Object.entries(value)) {
    if (userId && isReaction(reaction)) out[userId] = reaction;
  }
  return out;
}

export function encodeReactions(map) {
  const clean = {};
  for (const [userId, reaction] of Object.entries(map || {})) {
    if (userId && isReaction(reaction)) {
      clean[userId] = reaction;
    }
  }
  return Object.keys(clean).length ? JSON.stringify(clean) : null;
}

export function summarizeReactions(raw, userId) {
  const map = parseReactions(raw);
  const counts = {};
  for (const reaction of Object.values(map)) {
    if (isReaction(reaction)) counts[reaction] = (counts[reaction] || 0) + 1;
  }
  return {
    counts,
    mine: (userId && map[userId]) || null,
    map,
  };
}

/** Toggle one member's reaction. Same choice removes it. */
export function toggleUserReaction(raw, userId, picked) {
  const map = parseReactions(raw);
  if (!userId || !isReaction(picked)) {
    return encodeReactions(map);
  }
  if (map[userId] === picked) delete map[userId];
  else map[userId] = picked;
  return encodeReactions(map);
}

/** Set one member's reaction to an exact value (null removes it). */
export function setUserReaction(raw, userId, reaction) {
  const map = parseReactions(raw);
  if (userId) {
    if (isReaction(reaction)) map[userId] = reaction;
    else delete map[userId];
  }
  return encodeReactions(map);
}

/** Float a picked reaction emoji up from a bubble as a short burst. */
export function playReactionBurst(anchor, reactionId) {
  if (!anchor || !anchor.isConnected || typeof document === 'undefined') return;
  const meta = getReactionMeta(reactionId);
  if (!meta) return;
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  } catch { /* ignore */ }
  const rect = anchor.getBoundingClientRect();
  const vv = window.visualViewport;
  const viewTop = vv ? vv.offsetTop : 0;
  const startX = rect.left + rect.width / 2;
  const startY = rect.top + rect.height / 2;
  // Travel from the tapped bubble up to the top of the visible chat screen.
  const rise = Math.max(48, startY - (viewTop + 12));
  const burst = document.createElement('span');
  burst.className = 'chat-react-burst';
  burst.setAttribute('aria-hidden', 'true');
  burst.textContent = meta.emoji;
  burst.style.left = `${Math.round(startX)}px`;
  burst.style.top = `${Math.round(startY)}px`;
  burst.style.setProperty('--burst-mid', `${Math.round(rise * 0.55)}px`);
  burst.style.setProperty('--burst-rise', `${Math.round(rise)}px`);
  document.body.appendChild(burst);
  const remove = () => burst.remove();
  burst.addEventListener('animationend', remove, { once: true });
  setTimeout(remove, 2200);
}

function escapeAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let activePopover = null;

/** Close any open reaction popup immediately (route change, repaint, etc.). */
export function closeReactionPopover() {
  if (typeof activePopover === 'function') activePopover();
}

/**
 * Open the small Messenger-style reaction popup anchored above (or below)
 * a message bubble. `onPick` receives one reaction id from CHAT_REACTIONS.
 */
export function openReactionPopover({ anchor, value = null, labels = {}, onPick } = {}) {
  if (!anchor || !anchor.isConnected || typeof document === 'undefined') return;
  closeReactionPopover();
  const pop = document.createElement('div');
  pop.className = 'chat-react-pop';
  pop.setAttribute('role', 'menu');
  if (labels.menu) pop.setAttribute('aria-label', escapeAttr(labels.menu));
  const options = CHAT_REACTIONS.map((meta) => ({
    id: meta.id,
    emoji: meta.emoji,
    label: labels[meta.id] || meta.label,
  }));
  pop.innerHTML = options.map((option, index) => `
    <button class="chat-react-option${value === option.id ? ' is-active' : ''}" type="button"
      data-react-value="${option.id}" role="menuitemradio" aria-checked="${value === option.id}"
      aria-label="${escapeAttr(option.label)}" style="--i:${index}">
      <span class="chat-react-emoji" aria-hidden="true">${option.emoji}</span>
    </button>`).join('');
  document.body.appendChild(pop);

  const place = () => {
    const rect = anchor.getBoundingClientRect();
    // Use the real layout box. getBoundingClientRect() includes the pop-in
    // scale animation, which makes the popup think it is smaller than it is
    // and lets the right side go off screen.
    const popW = pop.offsetWidth;
    const popH = pop.offsetHeight;
    const vv = window.visualViewport;
    const viewLeft = vv ? vv.offsetLeft : 0;
    const viewTop = vv ? vv.offsetTop : 0;
    const viewW = vv ? vv.width : window.innerWidth;
    const viewH = vv ? vv.height : window.innerHeight;
    const edge = 8;
    const gap = 10;
    const topAbove = rect.top - popH - gap;
    const topBelow = rect.bottom + gap;
    let placement = 'top';
    let top = topAbove;
    if (topAbove < viewTop + edge) {
      placement = 'bottom';
      top = topBelow;
    }
    if (top + popH > viewTop + viewH - edge && topAbove >= viewTop + edge) {
      placement = 'top';
      top = topAbove;
    }
    const minTop = viewTop + edge;
    const maxTop = Math.max(minTop, viewTop + viewH - popH - edge);
    top = Math.min(Math.max(top, minTop), maxTop);
    const minLeft = viewLeft + edge;
    const maxLeft = Math.max(minLeft, viewLeft + viewW - popW - edge);
    const desiredLeft = rect.left + (rect.width - popW) / 2;
    const left = Math.min(Math.max(minLeft, desiredLeft), maxLeft);
    const originX = Math.min(Math.max(rect.left + rect.width / 2 - left, 12), Math.max(12, popW - 12));
    pop.dataset.placement = placement;
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.transformOrigin = `${Math.round(originX)}px ${placement === 'top' ? popH : 0}px`;
  };
  place();

  let removed = false;
  let closing = false;
  let closeTimer = 0;
  const removePop = () => {
    if (removed) return;
    removed = true;
    clearTimeout(closeTimer);
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onDismiss, true);
    window.removeEventListener('resize', onDismiss);
    window.visualViewport?.removeEventListener('resize', onDismiss);
    pop.remove();
    if (activePopover === closeAnimated) activePopover = null;
  };
  const closeAnimated = () => {
    if (removed || closing) return;
    closing = true;
    pop.classList.add('is-closing');
    closeTimer = setTimeout(removePop, 160);
  };
  const onDismiss = () => closeAnimated();
  const onOutside = (event) => {
    if (pop.contains(event.target)) return;
    closeAnimated();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeAnimated();
    }
  };
  pop.addEventListener('click', (event) => {
    const option = event.target.closest('[data-react-value]');
    if (!option || removed || closing) return;
    const picked = option.dataset.reactValue;
    closing = true;
    for (const node of pop.querySelectorAll('.chat-react-option')) {
      node.classList.toggle('is-picked', node === option);
    }
    closeTimer = setTimeout(removePop, 150);
    try {
      navigator.vibrate?.(6);
    } catch { /* ignore */ }
    try {
      onPick?.(picked);
    } catch (error) {
      console.error('Reaction failed', error);
    }
  });
  activePopover = closeAnimated;
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onDismiss, true);
  window.addEventListener('resize', onDismiss);
  window.visualViewport?.addEventListener('resize', onDismiss);
}

/**
 * Long-press (or right-click on desktop) a message bubble to react.
 * `resolve(el)` returns data for that bubble or null when it cannot react.
 */
export function bindChatLongPress(container, {
  targetSelector,
  resolve,
  onLongPress,
  holdMs = 460,
} = {}) {
  if (!container || !targetSelector || typeof resolve !== 'function' || typeof onLongPress !== 'function') {
    return () => {};
  }
  let timer = 0;
  let press = null;
  let suppressedUntil = 0;
  let lastOpenAt = 0;

  const clearPress = () => {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    if (press?.el) press.el.classList.remove('is-longpressing');
    press = null;
  };
  const fire = (el, info) => {
    lastOpenAt = Date.now();
    suppressedUntil = Date.now() + 450;
    try { navigator.vibrate?.(8); } catch { /* ignore */ }
    onLongPress({ ...info, anchor: el });
  };
  const onPointerDown = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.isPrimary === false) return;
    const target = event.target;
    if (target?.closest?.('a, button, input, textarea, select, [data-no-longpress]')) return;
    const el = target?.closest?.(targetSelector);
    if (!el || !container.contains(el)) return;
    const info = resolve(el);
    if (!info) return;
    clearPress();
    press = { el, x: event.clientX, y: event.clientY, pointerId: event.pointerId, info };
    el.classList.add('is-longpressing');
    timer = setTimeout(() => {
      timer = 0;
      const current = press;
      if (!current || !current.el.isConnected) {
        clearPress();
        return;
      }
      current.el.classList.remove('is-longpressing');
      press = null;
      fire(current.el, current.info);
    }, holdMs);
  };
  const onPointerMove = (event) => {
    if (!press || event.pointerId !== press.pointerId) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) clearPress();
  };
  const onPointerEnd = (event) => {
    if (press && event.pointerId === press.pointerId) clearPress();
  };
  const onContextMenu = (event) => {
    if (Date.now() - lastOpenAt < 700) {
      event.preventDefault();
      return;
    }
    const el = event.target?.closest?.(targetSelector);
    if (!el || !container.contains(el)) return;
    const info = resolve(el);
    if (!info) return;
    event.preventDefault();
    clearPress();
    fire(el, info);
  };
  const onScroll = () => clearPress();
  const onClickCapture = (event) => {
    if (Date.now() < suppressedUntil) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  container.addEventListener('pointerdown', onPointerDown, { passive: true });
  container.addEventListener('pointermove', onPointerMove, { passive: true });
  container.addEventListener('pointerup', onPointerEnd, { passive: true });
  container.addEventListener('pointercancel', onPointerEnd, { passive: true });
  container.addEventListener('pointerleave', onPointerEnd);
  container.addEventListener('scroll', onScroll, { passive: true, capture: true });
  container.addEventListener('contextmenu', onContextMenu);
  container.addEventListener('click', onClickCapture, true);
  return () => {
    clearPress();
    container.removeEventListener('pointerdown', onPointerDown);
    container.removeEventListener('pointermove', onPointerMove);
    container.removeEventListener('pointerup', onPointerEnd);
    container.removeEventListener('pointercancel', onPointerEnd);
    container.removeEventListener('pointerleave', onPointerEnd);
    container.removeEventListener('scroll', onScroll, true);
    container.removeEventListener('contextmenu', onContextMenu);
    container.removeEventListener('click', onClickCapture, true);
  };
}
