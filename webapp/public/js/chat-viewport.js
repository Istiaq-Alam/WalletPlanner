/**
 * Keep a full-screen chat pinned to the visible screen while the mobile
 * keyboard opens. The page behind never scrolls, the screen stays fixed,
 * the thread jumps to its newest message, and it keeps following the bottom
 * until the reader scrolls away.
 */

import { closeReactionPopover } from './chat-reactions.js';

const LOCK_CLASS = 'chat-viewport-lock';

export function bindChatViewport({
  screen,
  scroller = null,
  routePath = '',
  followBottom = true,
} = {}) {
  if (!screen || typeof window === 'undefined') return () => {};
  const vv = window.visualViewport;
  const docEl = document.documentElement;
  let active = true;
  let frame = 0;
  let settleTimer = 0;
  let resizeObserver = null;
  let baseHeight = Math.round(Math.max(vv?.height || 0, window.innerHeight || 0));
  let lastHeight = 0;
  let lastTop = -1;
  let wasKeyboard = false;
  let follow = followBottom !== false;

  const pinBottom = () => {
    if (!scroller) return;
    const target = scroller.scrollHeight;
    if (Math.abs(scroller.scrollTop - target) > 1) scroller.scrollTop = target;
  };
  const nearBottom = () => {
    if (!scroller) return true;
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 64;
  };
  const isFocusedField = () => {
    const el = document.activeElement;
    if (!el || !screen.contains(el)) return false;
    const tag = el.tagName;
    return tag === 'TEXTAREA' || tag === 'INPUT' || el.isContentEditable;
  };
  const readViewport = () => {
    const vvHeight = vv ? vv.height : window.innerHeight;
    const layoutHeight = window.innerHeight || vvHeight;
    const height = Math.max(1, Math.round(Math.min(vvHeight, layoutHeight)));
    const top = Math.max(0, Math.round(vv?.offsetTop || 0));
    return { height, top, layoutHeight: Math.round(layoutHeight) };
  };

  const teardown = () => {
    if (!active) return;
    active = false;
    if (frame) cancelAnimationFrame(frame);
    clearTimeout(settleTimer);
    vv?.removeEventListener('resize', schedule);
    vv?.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
    window.removeEventListener('orientationchange', schedule);
    window.removeEventListener('wp:route-rendered', onRoute);
    screen.removeEventListener('focusin', onFocusChange);
    screen.removeEventListener('focusout', onFocusChange);
    scroller?.removeEventListener('scroll', onScroll);
    resizeObserver?.disconnect();
    closeReactionPopover();
    docEl.classList.remove(LOCK_CLASS);
  };

  const apply = () => {
    frame = 0;
    if (!active) return;
    if (!screen.isConnected) { teardown(); return; }
    const { height, top, layoutHeight } = readViewport();
    if (height !== lastHeight) {
      screen.style.setProperty('--chat-vv-height', `${height}px`);
      lastHeight = height;
    }
    if (top !== lastTop) {
      screen.style.setProperty('--chat-vv-top', `${top}px`);
      lastTop = top;
    }
    const focused = isFocusedField();
    if (!focused) {
      baseHeight = Math.max(baseHeight, layoutHeight, height);
    }
    const drop = baseHeight - height;
    const vvGap = layoutHeight - height;
    const keyboard = focused && (drop > 120 || vvGap > 120);
    if (keyboard !== wasKeyboard) {
      screen.classList.toggle('is-keyboard-open', keyboard);
      if (keyboard) {
        follow = true;
        pinBottom();
        if (scroller) {
          requestAnimationFrame(() => {
            if (!active) return;
            pinBottom();
            requestAnimationFrame(() => { if (active) pinBottom(); });
          });
        }
      }
    }
    wasKeyboard = keyboard;
  };

  const schedule = () => {
    if (!active || frame) return;
    frame = requestAnimationFrame(apply);
  };
  const onFocusChange = () => {
    schedule();
    clearTimeout(settleTimer);
    settleTimer = setTimeout(schedule, 320);
  };
  const onScroll = () => {
    follow = nearBottom();
  };
  const onRoute = (event) => {
    const path = event?.detail?.path || '';
    if (routePath && path && path !== routePath) teardown();
  };

  docEl.classList.add(LOCK_CLASS);
  vv?.addEventListener('resize', schedule);
  vv?.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  if (routePath) window.addEventListener('wp:route-rendered', onRoute);
  screen.addEventListener('focusin', onFocusChange);
  screen.addEventListener('focusout', onFocusChange);
  if (scroller) {
    scroller.addEventListener('scroll', onScroll, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (!active || !follow) return;
        pinBottom();
      });
      resizeObserver.observe(scroller);
    }
  }
  apply();
  if (follow && scroller) {
    pinBottom();
    requestAnimationFrame(() => { if (active && follow) pinBottom(); });
  }
  return teardown;
}
