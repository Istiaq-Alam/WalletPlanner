/**
 * Messenger-style chat reactions: long-press a message bubble to open a
 * small reaction popup, pick like/dislike, and the reaction sticks to the
 * bubble. Trip reactions store a JSON map of user ids; local AI reactions
 * store one value per message.
 */

export const REACTION_LIKE = 'like';
export const REACTION_DISLIKE = 'dislike';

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
    if (reaction === REACTION_LIKE || reaction === REACTION_DISLIKE) out[userId] = reaction;
  }
  return out;
}

export function encodeReactions(map) {
  const clean = {};
  for (const [userId, reaction] of Object.entries(map || {})) {
    if (userId && (reaction === REACTION_LIKE || reaction === REACTION_DISLIKE)) {
      clean[userId] = reaction;
    }
  }
  return Object.keys(clean).length ? JSON.stringify(clean) : null;
}

export function summarizeReactions(raw, userId) {
  const map = parseReactions(raw);
  let like = 0;
  let dislike = 0;
  for (const reaction of Object.values(map)) {
    if (reaction === REACTION_LIKE) like += 1;
    else if (reaction === REACTION_DISLIKE) dislike += 1;
  }
  return {
    like,
    dislike,
    mine: (userId && map[userId]) || null,
    map,
  };
}

/** Toggle one member's reaction. Same choice removes it. */
export function toggleUserReaction(raw, userId, picked) {
  const map = parseReactions(raw);
  if (!userId || (picked !== REACTION_LIKE && picked !== REACTION_DISLIKE)) {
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
    if (reaction === REACTION_LIKE || reaction === REACTION_DISLIKE) map[userId] = reaction;
    else delete map[userId];
  }
  return encodeReactions(map);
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
 * a message bubble. `onPick` receives "like" or "dislike".
 */
export function openReactionPopover({ anchor, value = null, labels = {}, onPick } = {}) {
  if (!anchor || !anchor.isConnected || typeof document === 'undefined') return;
  closeReactionPopover();
  const pop = document.createElement('div');
  pop.className = 'chat-react-pop';
  pop.setAttribute('role', 'menu');
  if (labels.menu) pop.setAttribute('aria-label', escapeAttr(labels.menu));
  const options = [
    { id: REACTION_LIKE, emoji: '👍', label: labels.like || 'Like' },
    { id: REACTION_DISLIKE, emoji: '👎', label: labels.dislike || 'Dislike' },
  ];
  pop.innerHTML = options.map((option, index) => `
    <button class="chat-react-option${value === option.id ? ' is-active' : ''}" type="button"
      data-react-value="${option.id}" role="menuitemradio" aria-checked="${value === option.id}"
      aria-label="${escapeAttr(option.label)}" style="--i:${index}">
      <span class="chat-react-emoji" aria-hidden="true">${option.emoji}</span>
    </button>`).join('');
  document.body.appendChild(pop);

  const place = () => {
    const rect = anchor.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const gap = 10;
    let placement = 'top';
    let top = rect.top - popRect.height - gap;
    if (top < 8) {
      placement = 'bottom';
      top = rect.bottom + gap;
    }
    const maxLeft = Math.max(8, window.innerWidth - popRect.width - 8);
    const left = Math.min(Math.max(8, rect.left + (rect.width - popRect.width) / 2), maxLeft);
    const originX = Math.min(Math.max(rect.left + rect.width / 2 - left, 12), popRect.width - 12);
    pop.dataset.placement = placement;
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.transformOrigin = `${Math.round(originX)}px ${placement === 'top' ? popRect.height : 0}px`;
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
