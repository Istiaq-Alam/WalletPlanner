/**
 * Touch feel: short haptics and a press state that starts with the finger,
 * not after it lifts. Both are light and optional; the page works without them.
 */

let lastHaptic = 0;

/** A short buzz. Android runs it; iOS and desktop ignore it. */
export function haptic(pattern = 8) {
  if (!navigator.vibrate) return;
  const now = Date.now();
  if (now - lastHaptic < 40) return;
  lastHaptic = now;
  try { navigator.vibrate(pattern); } catch (error) { /* blocked by the browser */ }
}

const PRESSABLE = [
  '.pressable',
  '.btn',
  '.pill-btn',
  '.icon-btn',
  '.chip',
  '.key',
  '.card',
  '.cat-card',
  '.goal-card',
  '.tile',
  '.row-btn',
  '.setting-row',
  '.tab',
  '.pill-action',
  '.pill-mint',
  '.split-pill',
  '.export-option',
  '.month-pill button',
  '.fab',
  '.tx-row',
].join(',');

/**
 * Mark the pressed control as soon as the finger lands and buzz once, so a
 * tap answers at once even when the finger moves a little before lifting.
 */
export function startMotion() {
  let pressed = null;

  const clear = () => {
    pressed?.classList.remove('is-pressed');
    pressed = null;
  };

  document.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target instanceof Element ? event.target.closest(PRESSABLE) : null;
    if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true') return;
    clear();
    pressed = target;
    target.classList.add('is-pressed');
    if (event.pointerType !== 'mouse') haptic(8);
  }, { passive: true });

  document.addEventListener('pointerup', clear, { passive: true });
  document.addEventListener('pointercancel', clear, { passive: true });
  window.addEventListener('blur', clear);
  window.addEventListener('scroll', clear, { passive: true });

  // Sheets, toasts and tab changes can buzz from any module.
  window.addEventListener('wp:haptic', (event) => haptic(Number(event.detail) || 8));
}
