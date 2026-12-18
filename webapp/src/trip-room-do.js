/**
 * TripRoomDO: one Durable Object per WalletTrip.
 *
 * It holds live WebSockets with the Hibernation API, tracks multi-tab
 * presence, and broadcasts chat and ledger invalidation frames. D1 remains
 * the source of truth for messages, members and transactions.
 */

import { sendChatPush } from './notifications.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function replyJson(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export class TripRoomDO {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/ws') {
      return this.handleWebSocket(request);
    }
    if (path === '/broadcast' && request.method === 'POST') {
      const payload = await readBody(request);
      this.broadcast(payload);
      return replyJson({ ok: true });
    }
    if (path === '/destroy' && request.method === 'POST') {
      return this.destroyRoom();
    }
    if (path === '/expire-chat' && request.method === 'POST') {
      return this.expireChat();
    }
    if (path === '/presence' && request.method === 'GET') {
      return replyJson({ online: this.onlineUserIds() });
    }
    return replyJson({ error: 'Not found' }, 404);
  }

  sockets() {
    if (typeof this.ctx.getWebSockets !== 'function') return [];
    return this.ctx.getWebSockets();
  }

  attachment(ws) {
    if (typeof ws.deserializeAttachment !== 'function') return null;
    try {
      return ws.deserializeAttachment();
    } catch {
      return null;
    }
  }

  onlineUserIds() {
    const ids = new Set();
    for (const ws of this.sockets()) {
      const att = this.attachment(ws);
      if (att?.userId) ids.add(att.userId);
    }
    return [...ids];
  }

  broadcast(payload, exclude = null) {
    const text = JSON.stringify(payload);
    for (const ws of this.sockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(text);
      } catch { /* socket is already closing */ }
    }
  }

  async presenceSnapshot() {
    const userIds = this.onlineUserIds();
    const { results = [] } = await this.env.DB.prepare(
      'SELECT user_id, last_seen_at FROM trip_members WHERE trip_id = ? AND user_id IS NOT NULL'
    ).bind(this.tripId || '').all();
    const lastSeen = {};
    for (const row of results) {
      if (row.user_id) lastSeen[row.user_id] = row.last_seen_at ? Number(row.last_seen_at) : null;
    }
    return { type: 'presence_snapshot', online: userIds, last_seen: lastSeen };
  }

  async handleWebSocket(request) {
    if (request.headers.get('upgrade') !== 'websocket') {
      return replyJson({ error: 'Expected WebSocket upgrade' }, 426);
    }
    const userId = request.headers.get('x-trip-user-id') || '';
    const displayName = request.headers.get('x-trip-user-name') || 'Member';
    this.tripId = request.headers.get('x-trip-id') || '';
    if (!userId || !this.tripId) return replyJson({ error: 'Missing user' }, 401);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const meta = { userId, displayName, tripId: this.tripId, joinedAt: Date.now() };
    this.ctx.acceptWebSocket(server, [userId]);
    if (typeof server.serializeAttachment === 'function') server.serializeAttachment(meta);

    const snapshot = await this.presenceSnapshot();
    try { server.send(JSON.stringify(snapshot)); } catch { /* ignore */ }
    const update = { type: 'presence_update', online: snapshot.online, user_id: userId, display_name: displayName, last_seen: snapshot.last_seen };
    this.broadcast(update, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    let frame;
    try {
      frame = JSON.parse(typeof message === 'string' ? message : decoder.decode(message));
    } catch {
      try { ws.send(JSON.stringify({ type: 'error', message: 'Invalid frame' })); } catch { /* ignore */ }
      return;
    }
    const att = this.attachment(ws) || {};
    const tripId = att.tripId || this.tripId;
    const userId = att.userId;
    if (!tripId || !userId) return;

    if (frame.type === 'ping') {
      try { ws.send(JSON.stringify({ type: 'pong', ts: Date.now() })); } catch { /* ignore */ }
      return;
    }
    if (frame.type === 'chat_send') {
      await this.persistChatMessage(ws, att, tripId, frame);
      return;
    }
    if (frame.type === 'chat_delete') {
      await this.deleteChatMessage(att, tripId, frame);
      return;
    }
  }

  async persistChatMessage(ws, att, tripId, frame) {
    const id = String(frame.id || crypto.randomUUID());
    const trip = await this.env.DB.prepare('SELECT * FROM trips WHERE id = ?').bind(tripId).first();
    if (!trip) {
      try { ws.send(JSON.stringify({ type: 'error', code: 'not_found', message: 'Trip not found' })); } catch { /* ignore */ }
      return;
    }
    if (trip.status === 'chat_expired') {
      try { ws.send(JSON.stringify({ type: 'chat_expired', trip_id: tripId })); } catch { /* ignore */ }
      return;
    }
    const existing = await this.env.DB.prepare('SELECT * FROM trip_messages WHERE id = ?').bind(id).first();
    if (existing) {
      try { ws.send(JSON.stringify({ type: 'chat_ack', id, message: existing })); } catch { /* ignore */ }
      return;
    }
    const body = String(frame.body || '').trim().slice(0, 4000);
    const receiptKey = frame.receipt_key ? String(frame.receipt_key).slice(0, 300) : null;
    if (!body && !receiptKey) return;
    const now = Date.now();
    const clientTs = clamp(Number(frame.client_ts) || now, Number(trip.created_at) - 60_000, now + 300_000);
    let replyPreview = null;
    const replyTo = frame.reply_to_id ? String(frame.reply_to_id) : null;
    if (replyTo) {
      const parent = await this.env.DB.prepare(
        'SELECT body, receipt_key, sender_name_snapshot FROM trip_messages WHERE id = ? AND trip_id = ?'
      ).bind(replyTo, tripId).first();
      if (parent) {
        replyPreview = parent.body
          ? `${parent.sender_name_snapshot}: ${String(parent.body).slice(0, 120)}`
          : `${parent.sender_name_snapshot}: photo`;
      }
    }
    const row = {
      id, trip_id: tripId, sender_user_id: att.userId,
      sender_name_snapshot: att.displayName || 'Member',
      body: body || null, reply_to_id: replyTo, reply_preview_snapshot: replyPreview,
      receipt_key: receiptKey, client_ts: clientTs, server_ts: now, created_at: now, deleted_at: null,
    };
    await this.env.DB.prepare(
      `INSERT OR IGNORE INTO trip_messages
        (id, trip_id, sender_user_id, sender_name_snapshot, body, reply_to_id, reply_preview_snapshot,
         receipt_key, client_ts, server_ts, created_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ).bind(
      row.id, row.trip_id, row.sender_user_id, row.sender_name_snapshot, row.body,
      row.reply_to_id, row.reply_preview_snapshot, row.receipt_key, row.client_ts, row.server_ts, row.created_at,
    ).run();
    try { ws.send(JSON.stringify({ type: 'chat_ack', id, message: row })); } catch { /* ignore */ }
    try {
      const { results = [] } = await this.env.DB.prepare(
        'SELECT user_id FROM trip_members WHERE trip_id = ? AND user_id IS NOT NULL AND is_guest = 0 AND user_id != ?'
      ).bind(tripId, att.userId).all();
      if (results.length) {
        const preview = String(row.body || '').trim().slice(0, 140) || (row.receipt_key ? '[Photo]' : '');
        const title = `${trip.name} · New message`;
        const bodyText = `${row.sender_name_snapshot}: ${preview}`;
        const idPrefix = `tnotif_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const entries = results.map((member, index) => ({ id: `${idPrefix}_${index}`, user_id: member.user_id }));
        await this.env.DB.batch(entries.map((entry) => this.env.DB.prepare(
          `INSERT INTO trip_notifications (id, user_id, trip_id, kind, title, body, read_at, created_at)
           VALUES (?, ?, ?, 'chat_message', ?, ?, NULL, ?)`
        ).bind(entry.id, entry.user_id, tripId, title, bodyText, now)));
        // Immediate push to every joined group member (sender excluded above).
        await Promise.all(entries.map((entry) => sendChatPush(this.env, {
          notificationId: entry.id,
          userId: entry.user_id,
          title: `${trip.name} · ${row.sender_name_snapshot}`,
          body: preview,
          url: `/trip/${tripId}`,
          tag: `wp-trip-chat-${tripId}`,
        }).catch((error) => {
          console.warn('Trip chat push failed:', error?.message || error);
        })));
      }
    } catch (error) {
      console.warn('Trip chat notification failed:', error?.message || error);
    }
    this.broadcast({ type: 'chat_new', message: row });
  }

  async deleteChatMessage(att, tripId, frame) {
    const msgId = String(frame.id || '');
    if (!msgId) return;
    const msg = await this.env.DB.prepare('SELECT * FROM trip_messages WHERE id = ? AND trip_id = ?').bind(msgId, tripId).first();
    if (!msg) return;
    const member = await this.env.DB.prepare('SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?').bind(tripId, att.userId).first();
    const canDelete = msg.sender_user_id === att.userId || member?.role === 'head' || member?.role === 'co_admin';
    if (!canDelete) return;
    const now = Date.now();
    // Hard delete: remove the message row from D1 and its photo from R2.
    await this.env.DB.prepare('DELETE FROM trip_messages WHERE id = ? AND trip_id = ?').bind(msgId, tripId).run();
    if (msg.receipt_key) {
      const bucket = this.env.BUCKET || this.env.FILES;
      if (bucket) {
        try { await bucket.delete(msg.receipt_key); } catch { /* ignore */ }
      }
    }
    this.broadcast({ type: 'chat_deleted', id: msgId, deleted: true, deleted_at: now });
  }

  async webSocketClose(ws) {
    const att = this.attachment(ws) || {};
    try { ws.close(); } catch { /* ignore */ }
    await this.noteDisconnect(att, ws);
  }

  async webSocketError(ws) {
    const att = this.attachment(ws) || {};
    try { ws.close(); } catch { /* ignore */ }
    await this.noteDisconnect(att, ws);
  }

  async noteDisconnect(att, closingWs = null) {
    const userId = att.userId;
    const tripId = att.tripId || this.tripId;
    if (!userId || !tripId) return;
    // Multi-tab presence: only mark offline when no other tab holds a socket.
    // Ignore the socket that is closing itself; it can still be in getWebSockets().
    const stillOnline = this.sockets().some((other) => other !== closingWs && this.attachment(other)?.userId === userId);
    if (stillOnline) return;
    const now = Date.now();
    try {
      await this.env.DB.prepare(
        'UPDATE trip_members SET last_seen_at = ?, updated_at = ? WHERE trip_id = ? AND user_id = ?'
      ).bind(now, now, tripId, userId).run();
    } catch { /* ignore */ }
    this.broadcast({
      type: 'presence_update', online: this.onlineUserIds(), user_id: userId,
      offline: true, last_seen_at: now,
    });
  }

  async destroyRoom() {
    this.broadcast({ type: 'trip_deleted' });
    for (const ws of this.sockets()) {
      try { ws.close(4000, 'Trip deleted'); } catch { /* ignore */ }
    }
    if (typeof this.ctx.storage?.deleteAll === 'function') {
      await this.ctx.storage.deleteAll();
    }
    return replyJson({ ok: true });
  }

  async expireChat() {
    this.broadcast({ type: 'chat_expired' });
    if (typeof this.ctx.storage?.deleteAll === 'function') {
      // Keep sockets alive; hibernation storage is only used for metadata.
      try { await this.ctx.storage.deleteAll(); } catch { /* ignore */ }
    }
    return replyJson({ ok: true });
  }
}
