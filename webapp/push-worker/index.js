/**
 * Scheduled notification Worker for WalletPlanner.
 *
 * Cloudflare Pages does not run cron triggers. Deploy this small Worker next
 * to the Pages project. It shares the same D1 database and runs every minute.
 */
import { runScheduledPush } from '../src/notifications.js';

export default {
  async scheduled(controller, env, ctx) {
    const now = Number(controller?.scheduledTime) || Date.now();
    ctx.waitUntil(
      runScheduledPush(env, now).catch((error) => {
        console.error('Scheduled notification job failed:', error?.stack || error);
      }),
    );
  },

  async fetch() {
    return new Response(JSON.stringify({ status: 'ok', service: 'wallet-planner-push' }), {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  },
};
