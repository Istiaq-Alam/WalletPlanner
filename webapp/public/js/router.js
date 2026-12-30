/**
 * Tiny History API router. Every view module exports `render(root)`.
 * Unknown paths render the not-found view with a real 404 title.
 */

import { closeSheet } from './ui.js';
import { getActiveUserId } from './db-offline.js';
import { t } from './i18n.js';

const ROUTES = {
  '/auth': { view: () => import('./views/auth.js'), title: 'titles.signIn' },
  '/': { view: () => import('./views/dashboard.js'), title: 'titles.home' },
  '/transactions': { view: () => import('./views/transactions.js'), title: 'titles.activity' },
  '/budgets': { view: () => import('./views/budgets.js'), title: 'titles.budgets' },
  '/analytics': { view: () => import('./views/analytics.js'), title: 'titles.insights' },
  '/family': { view: () => import('./views/family.js'), title: 'titles.family' },
  '/trips': { view: () => import('./views/trips.js'), title: 'titles.trips' },
  '/walletner': { view: () => import('./views/walletner.js'), title: 'titles.walletner' },
  '/settings': { view: () => import('./views/settings.js'), title: 'titles.settings' },
};

/** Match static routes plus the dynamic trip detail and join-link routes. */
function matchRoute(path) {
  if (ROUTES[path]) return ROUTES[path];
  if (/^\/trip\/[^/]+$/.test(path)) {
    return { view: () => import('./views/trip-detail.js'), title: 'titles.trip' };
  }
  if (/^\/trip\/join\/[^/]+$/.test(path)) {
    return { view: () => import('./views/trips.js'), title: 'titles.trip' };
  }
  return null;
}

let current = null;
let renderToken = 0;
let lastPath = null;
const SCROLL_MEMORY = new Map();

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Mobile Glass uses the lighter CSS route-in instead of View Transitions.
 * Snapshots of a full page with frosted panels are costly to rasterise on a
 * phone, so the new view animates on its own after Glass drops its blur.
 */
const prefersLightweightRouteMotion = () =>
  document.documentElement.dataset.skin === 'liquidglass' &&
  window.matchMedia('(max-width: 991.98px), (hover: none) and (pointer: coarse)').matches;

/**
 * Route change: the browser animates it where View Transitions exist (Chrome,
 * Edge, Android). Safari and Firefox have no View Transitions yet, so the new
 * view runs the same rise-and-fade as a CSS animation instead. Both paths end
 * in the same picture, so the app never looks flat on one device only.
 */
function withTransition(paint) {
  if (prefersReducedMotion()) return paint();
  if (!document.startViewTransition || prefersLightweightRouteMotion()) return paintFallback(paint);
  const root = document.documentElement;
  const settle = () => root.classList.remove('is-routing');
  root.classList.add('is-routing');
  // A safety timer in case `finished` never resolves.
  const timer = setTimeout(settle, 700);
  try {
    const transition = document.startViewTransition(paint);
    transition.finished.then(
      () => { clearTimeout(timer); settle(); },
      () => { clearTimeout(timer); settle(); },
    );
    return transition.finished;
  } catch (error) {
    clearTimeout(timer);
    settle();
    return paint();
  }
}

/** Same motion without View Transitions: replay the class on the new view. */
async function paintFallback(paint) {
  await paint();
  if (prefersReducedMotion()) return;
  const view = document.getElementById('view');
  if (!view) return;
  view.classList.remove('route-in');
  // Force a reflow so the animation restarts when the class goes back on.
  void view.offsetWidth;
  view.classList.add('route-in');
  setTimeout(() => view.classList.remove('route-in'), 420);
}

export function navigate(path, { replace = false } = {}) {
  const url = new URL(path, window.location.origin);
  const target = url.pathname.replace(/\/+$/, '') || '/';
  if (target === current && !replace) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  if (replace) history.replaceState({}, '', target);
  else history.pushState({}, '', target);
  current = target;
  renderRoute(target);
}

export function startRouter() {
  current = window.location.pathname.replace(/\/+$/, '') || '/';
  if (window.location.pathname !== current) history.replaceState({}, '', current);

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target.closest('a[href]');
    if (!anchor) return;
    if (anchor.target && anchor.target !== '_self') return;
    if (anchor.hasAttribute('download')) return;
    // Admin pages are real documents served only to admins: leave them alone.
    if (anchor.closest('[data-full-reload]')) return;
    const href = anchor.getAttribute('href');
    if (!href || !href.startsWith('/') || href.startsWith('//')) return;
    const url = new URL(href, window.location.origin);
    if (url.origin !== window.location.origin) return;
    // Only the six app routes belong to this router. Everything else (/info,
    // /help, the admin console) is a real document: let the browser load it.
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (!matchRoute(path)) return;
    event.preventDefault();
    navigate(url.pathname + url.search);
  });

  window.addEventListener('popstate', () => {
    // An open trip chat owns one history entry: back returns to the trip home
    // screen instead of leaving the trip.
    if (typeof window.__wpTripBackHandler === 'function' && window.__wpTripBackHandler()) return;
    current = window.location.pathname.replace(/\/+$/, '') || '/';
    renderRoute(current);
  });

  renderRoute(current);
}

export async function refresh() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  const route = matchRoute(path);
  if (!route) return;
  if (!signedIn()) {
    if (path === '/auth') return;
    const next = `${window.location.pathname}${window.location.search}`;
    if (next && next !== '/auth') history.replaceState({}, '', `/auth?next=${encodeURIComponent(next)}`);
    const { render } = await import('./views/auth.js');
    await render(document.getElementById('view'));
    return;
  }
  if (!onboarded()) {
    const { render } = await import('./views/onboarding.js');
    await render(document.getElementById('view'));
    return;
  }
  const main = document.getElementById('view');
  const { render } = await route.view();
  await render(main);
}

async function paintRoute(path) {
  const main = document.getElementById('view');
  if (!main) return;
  closeSheet();
  document.body.classList.remove('is-onboarding');
  main.setAttribute('aria-busy', 'true');
  const token = ++renderToken;
  window.scrollTo({ top: 0 });

  if (!signedIn()) {
    document.body.classList.remove('is-onboarding');
    if (path !== '/auth') {
      const next = `${window.location.pathname}${window.location.search}`;
      const target = next && next !== '/auth' ? `/auth?next=${encodeURIComponent(next)}` : '/auth';
      history.replaceState({}, '', target);
    }
    current = '/auth';
    document.title = t('titles.signIn');
    const { render } = await import('./views/auth.js');
    if (token !== renderToken) return;
    await render(main);
    main.removeAttribute('aria-busy');
    return;
  }

  if (!onboarded()) {
    document.title = t('titles.welcome');
    const { render } = await import('./views/onboarding.js');
    if (token !== renderToken) return;
    await render(main);
    main.removeAttribute('aria-busy');
    return;
  }

  const route = matchRoute(path);
  document.body.classList.toggle('is-walletner-open', path === '/walletner' && Boolean(route));
  if (!route) {
    document.title = t('titles.notFound');
    const { render } = await import('./views/not-found.js');
    if (token !== renderToken) return;
    await render(main);
    main.removeAttribute('aria-busy');
    return;
  }

  document.title = t(route.title);
  try {
    const { render } = await route.view();
    if (token !== renderToken) return;
    await render(main);
    main.removeAttribute('aria-busy');
    syncTabbar(path);
    window.dispatchEvent(new CustomEvent('wp:route-rendered', { detail: { path } }));
  } catch (error) {
    console.error('View failed to render', error);
    main.innerHTML = `
      <div class="empty">
        <h1>${t('common.error')}</h1>
        <p>${t('common.errorBody')}</p>
        <button class="btn primary" type="button" data-reload>${t('common.retry')}</button>
      </div>`;
    main.querySelector('[data-reload]')?.addEventListener('click', () => window.location.reload());
    main.removeAttribute('aria-busy');
  }
}

function onboarded() {
  return localStorage.getItem('wp_onboarded') === '1';
}

function signedIn() {
  return Boolean(getActiveUserId());
}

/** Redraw whatever route is showing after a session or account change. */
/**
 * Each tab keeps its own scroll position, the way a set of native tabs does.
 * The first render of the session starts at the top.
 */
async function renderRoute(path) {
  if (lastPath && lastPath !== path) SCROLL_MEMORY.set(lastPath, window.scrollY);
  const restore = lastPath && lastPath !== path ? SCROLL_MEMORY.get(path) : null;

  await withTransition(() => paintRoute(path));

  if (restore) {
    requestAnimationFrame(() => window.scrollTo({ top: restore }));
  }
  if (!lastPath) window.dispatchEvent(new Event('wp:ready'));
  lastPath = path;
}

export function reloadRoute() {
  if (!signedIn() && window.location.pathname !== '/auth') {
    window.location.replace('/auth');
    return;
  }
  renderRoute(window.location.pathname.replace(/\/+$/, '') || '/');
}

function syncTabbar(path) {
  document.querySelectorAll('[data-tab]').forEach((link) => {
    const tabPath = link.dataset.route || '/';
    const active = tabPath === '/' ? path === '/' : path.startsWith(tabPath);
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}
