/**
 * Device performance tier.
 *
 * "low" mode turns off blur, background photos and motion on weak phones so
 * the app stays responsive. Fast devices stay on "high" with the full design.
 * The user can override the automatic choice in Settings.
 */

export const PERF_KEY = 'wp_perf_mode';
export const PERF_OPTIONS = ['auto', 'high', 'low'];

export function getPerformanceMode() {
  try {
    const saved = localStorage.getItem(PERF_KEY);
    if (PERF_OPTIONS.includes(saved)) return saved;
  } catch { /* storage blocked */ }
  return 'auto';
}

export function detectDeviceTier() {
  const mode = getPerformanceMode();
  if (mode === 'low' || mode === 'high') return mode;
  try {
    const nav = navigator;
    const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
    if (conn?.saveData) return 'low';
    if (/^(slow-2g|2g)$/.test(String(conn?.effectiveType || ''))) return 'low';
    const memory = Number(nav.deviceMemory || 0);
    const cores = Number(nav.hardwareConcurrency || 0);
    if (memory && memory <= 2) return 'low';
    if (cores && cores <= 2) return 'low';
    // 4 GB / 4 core phones are common budget devices. Touch phones only, so a
    // desktop with the same numbers keeps the full experience.
    const coarse = window.matchMedia?.('(pointer: coarse)').matches;
    if (coarse && memory && cores && memory <= 4 && cores <= 4) return 'low';
  } catch { /* unknown device: keep the full experience */ }
  return 'high';
}

export function isLowEnd() {
  return document.documentElement.dataset.perf === 'low' || detectDeviceTier() === 'low';
}

export function applyPerformanceMode() {
  const tier = detectDeviceTier();
  const root = document.documentElement;
  const changed = root.dataset.perf !== tier;
  root.dataset.perf = tier;
  root.classList.toggle('perf-lite', tier === 'low');
  if (changed) window.dispatchEvent(new CustomEvent('wp:perf-changed', { detail: { tier } }));
  return tier;
}

export function setPerformanceMode(mode) {
  try {
    if (mode === 'auto') localStorage.removeItem(PERF_KEY);
    else localStorage.setItem(PERF_KEY, mode);
  } catch { /* storage blocked: apply for this session only */ }
  return applyPerformanceMode();
}
