/**
 * Scheduled notification Worker for WalletPlanner.
 *
 * Cloudflare Pages does not run cron triggers. Deploy this small Worker next
 * to the Pages project. It shares the same D1 database and runs every minute.
 */
import { runScheduledPush, runChatPushQueue, runReleaseUpdatePush } from '../src/notifications.js';

export default {
  async scheduled(controller, env, ctx) {
    const now = Number(controller?.scheduledTime) || Date.now();
    ctx.waitUntil(
      Promise.all([
        runScheduledPush(env, now).catch((error) => {
          console.error('Scheduled notification job failed:', error?.stack || error);
        }),
        runChatPushQueue(env, now).catch((error) => {
          console.error('Chat push queue job failed:', error?.stack || error);
        }),
        runReleaseUpdatePush(env, now).catch((error) => {
          console.error('Release update notification job failed:', error?.stack || error);
        }),
      ]),
    );
  },

  async fetch() {
    return new Response(JSON.stringify({ status: 'ok', service: 'wallet-planner-push' }), {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  },
};
