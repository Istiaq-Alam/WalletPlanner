/**
 * Pages Function bridge.
 *
 * Cloudflare Pages serves the static app from public/. It does not run the
 * Worker by itself, so this function forwards every /api/* request to the
 * existing API in src/worker.js. The app then keeps one origin on pages.dev.
 *
 * Bindings (set on the Pages project): DB = the D1 database wallet-planner-db.
 */
import worker from '../../src/worker.js';

export const onRequest = ({ request, env, next }) => {
  if (!new URL(request.url).pathname.startsWith('/api/')) return next();
  return worker.fetch(request, env, {});
};
 