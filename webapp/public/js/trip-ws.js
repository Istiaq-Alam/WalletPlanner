/**
 * Thin WalletTrip WebSocket client.
 *
 * The browser WebSocket API cannot send an Authorization header, so the
 * client first asks for a 60-second ticket, then opens the socket with it.
 * REST stays the fallback for offline/blocked WebSocket environments.
 */

import { apiBase, request, authToken } from './api.js';

let socket = null;
let currentTripId = null;
let attempt = 0;
let reconnectTimer = null;
let heartbeatTimer = null;
let status = 'closed';
let generation = 0;
const listeners = new Set();

function emitStatus(next) {
  status = next;
  window.dispatchEvent(new CustomEvent('wp:trip-ws-status', {
    detail: { tripId: currentTripId, status: next },
  }));
}

function emitFrame(tripId, frame) {
  window.dispatchEvent(new CustomEvent('wp:trip-event', {
    detail: { tripId, frame },
  }));
}

function wsUrlFor(path) {
  let base = apiBase();
  if (!base) base = window.location.origin;
  const url = new URL(path, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

function scheduleReconnect(tripId) {
  clearTimeout(reconnectTimer);
  if (!currentTripId || currentTripId !== tripId) return;
  attempt += 1;
  const delay = Math.min(1000 * 2 ** Math.min(attempt, 5), 30_000);
  reconnectTimer = setTimeout(() => {
    if (currentTripId === tripId && navigator.onLine !== false) connect(tripId);
  }, delay);
}

async function connect(tripId) {
  if (!tripId || !authToken()) return;
  if (currentTripId !== tripId) {
    disconnect();
    currentTripId = tripId;
  }
  clearTimeout(reconnectTimer);
  // Reuse a live socket. Do not bump the generation here, or the existing
  // socket listeners would start ignoring frames.
  if (socket && socket.readyState === WebSocket.OPEN) {
    if (status !== 'open') emitStatus('open');
    return;
  }
  if (socket && socket.readyState === WebSocket.CONNECTING) return;
  const gen = ++generation;
  // A background socket retry must not replace the Connected state while
  // REST polling is already working.
  if (status !== 'rest') emitStatus('connecting');
  let ticket;
  try {
    const response = await request(`/api/trips/${encodeURIComponent(tripId)}/ws-ticket`, { method: 'POST', timeout: 10_000 });
    ticket = response?.data?.ticket;
  } catch {
    if (gen !== generation) return;
    emitStatus('rest');
    scheduleReconnect(tripId);
    return;
  }
  if (gen !== generation || currentTripId !== tripId) return;
  if (!ticket) {
    emitStatus('rest');
    scheduleReconnect(tripId);
    return;
  }
  try {
    socket = new WebSocket(wsUrlFor(`/api/trips/${encodeURIComponent(tripId)}/ws?ticket=${encodeURIComponent(ticket)}`));
  } catch {
    emitStatus('rest');
    scheduleReconnect(tripId);
    return;
  }
  const localSocket = socket;
  localSocket.addEventListener('open', () => {
    if (gen !== generation) return;
    attempt = 0;
    emitStatus('open');
    // Push anything that waited offline, preserving original client_ts.
    import('./api.js').then((api) => api.flushTripChatOutbox?.()).catch(() => {});
    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      try { if (localSocket.readyState === WebSocket.OPEN) localSocket.send(JSON.stringify({ type: 'ping' })); } catch { /* ignore */ }
    }, 25_000);
  });
  localSocket.addEventListener('message', (event) => {
    if (gen !== generation) return;
    let frame;
    try { frame = JSON.parse(event.data); } catch { return; }
    if (frame?.type === 'pong') return;
    emitFrame(tripId, frame);
  });
  localSocket.addEventListener('close', (event) => {
    if (gen !== generation) return;
    clearInterval(heartbeatTimer);
    socket = null;
    if (event.code === 4000) {
      emitStatus('closed');
      return;
    }
    emitStatus('rest');
    scheduleReconnect(tripId);
  });
  localSocket.addEventListener('error', () => {
    if (gen !== generation) return;
    if (status !== 'open') emitStatus('rest');
  });
}

export function connectTripChat(tripId) {
  if (!tripId) return;
  connect(tripId);
}

function disconnect() {
  generation += 1;
  clearTimeout(reconnectTimer);
  clearInterval(heartbeatTimer);
  if (socket) {
    const old = socket;
    socket = null;
    try { old.close(); } catch { /* ignore */ }
  }
}

export function disconnectTripChat() {
  currentTripId = null;
  disconnect();
  emitStatus('closed');
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (currentTripId && navigator.onLine !== false) connect(currentTripId);
  });
  window.addEventListener('offline', () => {
    if (currentTripId) emitStatus('rest');
  });
}

export function sendTripFrame(frame) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  try {
    socket.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}

export function tripSocketStatus() {
  return status;
}

export function onTripFrame(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}
