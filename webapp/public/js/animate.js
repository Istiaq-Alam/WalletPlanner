/**
 * Motion helpers. Vanilla JS only. Every helper falls back to an instant
 * update when the user asks for reduced motion.
 */

const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

export function reducedMotion() {
  return reduceQuery.matches;
}

const easeOut = (t) => 1 - (1 - t) ** 3;

/**
 * Count a money value up (or down) to `targetMinor`, then write the text with
 * `formatter(minor)`. The element keeps the last value so the next change
 * animates from where it stopped.
 */
export function animateNumber(el, targetMinor, formatter, duration = 650) {
  if (!el) return;
  const target = Number(targetMinor) || 0;
  const from = Number(el.dataset.value ?? target);
  el.dataset.value = String(target);
  if (reducedMotion() || from === target || duration <= 0) {
    el.textContent = formatter(target);
    return;
  }
  const start = performance.now();
  cancelAnimationFrame(el._countRaf || 0);
  const step = (now) => {
    const t = Math.min((now - start) / duration, 1);
    const value = Math.round(from + (target - from) * easeOut(t));
    el.textContent = formatter(value);
    if (t < 1) el._countRaf = requestAnimationFrame(step);
  };
  el._countRaf = requestAnimationFrame(step);
}

/** Give each direct child an index so CSS can stagger its entrance. */
export function staggerIn(root, selector = ':scope > *', step = 60) {
  if (!root) return;
  root.querySelectorAll(selector).forEach((node, index) => {
    node.style.setProperty('--stagger-index', String(index));
    node.style.setProperty('--stagger-delay', `${index * step}ms`);
    node.classList.add('stagger-item');
  });
}

/** Grow bars from zero. Elements need `data-fill="0.42"` (0 to 1). */
export function animateBars(root) {
  if (!root) return;
  root.querySelectorAll('[data-fill]').forEach((bar, index) => {
    const fill = Math.max(0, Math.min(Number(bar.dataset.fill) || 0, 1));
    bar.style.setProperty('--fill', String(fill));
    bar.style.setProperty('--bar-delay', `${index * 40}ms`);
    if (reducedMotion()) {
      bar.classList.add('is-drawn');
      return;
    }
    // Two frames: the bar must paint at scaleX(0) before it can transition.
    requestAnimationFrame(() => requestAnimationFrame(() => bar.classList.add('is-drawn')));
  });
}

/**
 * Draw SVG rings. Circles need `data-ring-length` (their circumference) and
 * `data-ring-fill` (0 to 1).
 */
export function animateRings(root) {
  if (!root) return;
  root.querySelectorAll('[data-ring-length]').forEach((circle) => {
    const length = Number(circle.dataset.ringLength) || 0;
    const fill = Math.max(0, Math.min(Number(circle.dataset.ringFill) || 0, 1));
    circle.style.strokeDasharray = `${length}`;
    circle.style.strokeDashoffset = `${length}`;
    if (reducedMotion()) {
      circle.style.strokeDashoffset = `${length * (1 - fill)}`;
      return;
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      circle.style.strokeDashoffset = `${length * (1 - fill)}`;
    }));
  });
}

/** Plays `animateNumber` on every element that has `data-money-minor`. */
export function animateMoneyIn(root, formatter) {
  if (!root) return;
  root.querySelectorAll('[data-money-minor]').forEach((el) => {
    el.dataset.value = el.dataset.value ?? '0';
    animateNumber(el, Number(el.dataset.moneyMinor) || 0, formatter);
  });
}
