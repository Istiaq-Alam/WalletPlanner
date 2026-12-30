/**
 * Clipboard transaction coordinator.
 *
 * Runs exactly once per app open (cold start and each background -> foreground
 * resume), never on a timer or route loop. Raw clipboard text lives only in
 * memory during parsing; only SHA-256 clip hashes are stored locally.
 */

import { getActiveUserId, getRow } from './db-offline.js';
import { loadAll } from './store.js';
import {
  parseTransactionSms, computeClipHash,
} from './sms-tx-parser.js';
import { openSheet, closeSheet, escapeHtml, icon, toast } from './ui.js';
import { t } from './i18n.js';

let sessionChecked = false;
let checkInFlight = false;
let initialized = false;

function storageGet(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : raw;
  } catch {
    return fallback;
  }
}

function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* storage blocked */ }
}

function storageRemove(key) {
  try { localStorage.removeItem(key); } catch { /* storage blocked */ }
}

function userKey(base, userId = getActiveUserId()) {
  return `${base}_${userId || 'guest'}`;
}

export function clipboardBridge() {
  return (typeof window !== 'undefined' && window.WalletPlannerClipboard) || null;
}

export function isClipboardBridgeAvailable() {
  const bridge = clipboardBridge();
  return Boolean(bridge && typeof bridge.checkClipMeta === 'function');
}

async function callBridge(method, params) {
  const bridge = clipboardBridge();
  if (!bridge || typeof bridge[method] !== 'function') return null;
  try {
    return await Promise.resolve(bridge[method](params || {}));
  } catch {
    return null;
  }
}

export function isClipboardTxEnabled(userId = getActiveUserId()) {
  const raw = storageGet(userKey('wp_clip_tx_enabled', userId));
  if (raw == null) return isClipboardBridgeAvailable();
  return raw !== '0';
}

export function setClipboardTxEnabled(enabled, userId = getActiveUserId()) {
  storageSet(userKey('wp_clip_tx_enabled', userId), enabled ? '1' : '0');
}

export function isClipboardAutoReadEnabled(userId = getActiveUserId()) {
  return storageGet(userKey('wp_clip_tx_auto_read', userId), '0') === '1';
}

export function setClipboardAutoReadEnabled(enabled, userId = getActiveUserId()) {
  storageSet(userKey('wp_clip_tx_auto_read', userId), enabled ? '1' : '0');
}

export function isClipboardClearAfterSave(userId = getActiveUserId()) {
  return storageGet(userKey('wp_clip_tx_clear_after_save', userId), '0') === '1';
}

export function setClipboardClearAfterSave(enabled, userId = getActiveUserId()) {
  storageSet(userKey('wp_clip_tx_clear_after_save', userId), enabled ? '1' : '0');
}

function seenHashes(userId = getActiveUserId()) {
  try {
    const raw = storageGet(userKey('wp_clip_tx_seen_hashes', userId), '[]');
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function clearSeenClipHashes(userId = getActiveUserId()) {
  storageRemove(userKey('wp_clip_tx_seen_hashes', userId));
}

export function rememberClipHash(hash, userId = getActiveUserId()) {
  if (!hash) return;
  const list = seenHashes(userId);
  if (list.includes(hash)) return;
  list.push(hash);
  // Ring buffer of the newest 40 hashes. Raw text is never stored.
  storageSet(userKey('wp_clip_tx_seen_hashes', userId), JSON.stringify(list.slice(-40)));
}

export async function clearClipboardIfEnabled() {
  if (!isClipboardClearAfterSave()) return;
  await callBridge('clearClipboard', {});
}

function isAuthOrOnboarding() {
  if (typeof window === 'undefined') return true;
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/auth' || path === '/onboarding' || path === '/admin') return true;
  if (document.body?.classList.contains('is-onboarding')) return true;
  return Boolean(document.querySelector('.view-auth, .view-onboarding'));
}

function isUiBlocking() {
  return Boolean(document.querySelector('.entry-sheet, .sheet-backdrop, .modal-backdrop'));
}

function isAppReady() {
  return Boolean(getActiveUserId()) && !isAuthOrOnboarding();
}

async function parseAndDedupe(rawText) {
  const userId = getActiveUserId();
  const hash = await computeClipHash(rawText);
  if (seenHashes(userId).includes(hash)) return { handled: true, reason: 'seen' };
  let data;
  try {
    data = await loadAll();
  } catch {
    data = { wallets: [], categories: [], transactions: [] };
  }
  let parsed;
  try {
    parsed = parseTransactionSms(rawText, {
      wallets: data.wallets || [],
      categories: data.categories || [],
      pastTransactions: data.transactions || [],
    });
  } catch {
    parsed = { isTransaction: false, reason: 'parse_error' };
  }
  if (!parsed || !parsed.isTransaction) {
    rememberClipHash(hash, userId);
    return { handled: true, reason: 'rejected' };
  }
  const duplicate = (data.transactions || []).some((tx) => (
    tx && !tx.deleted_at && tx.external_ref && tx.external_ref === parsed.externalRef
  ));
  if (duplicate) {
    rememberClipHash(hash, userId);
    return { handled: true, reason: 'duplicate' };
  }
  return { handled: false, parsed, hash };
}

/** Parse one candidate text. In manual mode a clear message is shown on reject. */
async function processCandidateText(rawText, { manual = false, sheetError = null } = {}) {
  let raw = String(rawText ?? '');
  if (!raw.trim()) {
    if (manual && sheetError) sheetError(t('clipboardTx.manualEmpty'));
    return { isTransaction: false };
  }
  const result = await parseAndDedupe(raw);
  raw = null;
  if (result.handled) {
    if (manual && sheetError) {
      sheetError(result.reason === 'duplicate'
        ? t('clipboardTx.manualDuplicate')
        : t('clipboardTx.manualNoTx'));
    }
    return { isTransaction: false, reason: result.reason };
  }
  if (manual) closeSheet();
  const { openClipboardTxModal } = await import('./views/clipboard-tx-modal.js');
  await openClipboardTxModal(result.parsed, { clipHash: result.hash });
  return result.parsed;
}

/**
 * Run the one-time clipboard check for this foreground session. It reads
 * clipboard metadata first and raw text at most once. Rejections are silent.
 */
export async function runOneTimeClipboardCheck(reason = 'launch') {
  if (sessionChecked || checkInFlight) return { ran: false, reason: 'already_checked' };
  if (!isClipboardTxEnabled() || !isAppReady() || isUiBlocking()) {
    return { ran: false, reason: 'guarded' };
  }
  if (!isClipboardBridgeAvailable()) return { ran: false, reason: 'no_bridge' };

  sessionChecked = true;
  checkInFlight = true;
  try {
    const meta = await callBridge('checkClipMeta');
    if (!meta || typeof meta !== 'object' || meta.supported === false) {
      return { ran: true, reason: 'unsupported' };
    }
    if (!meta.hasPlainText || meta.isSensitive) {
      return { ran: true, reason: 'skipped_meta' };
    }
    const userId = getActiveUserId();
    const platform = String(meta.platform || '').toLowerCase();
    if (platform === 'ios' && meta.requiresPasteControl && !isClipboardAutoReadEnabled()) {
      const changeKey = userKey('wp_clip_tx_ios_last_change', userId);
      const last = Number(storageGet(changeKey, '0')) || 0;
      const current = Number(meta.changeCount) || 0;
      if (current === last) return { ran: true, reason: 'unchanged' };
      storageSet(changeKey, String(current));
      await callBridge('showPastePill', { label: t('clipboardTx.pastePill') });
      return { ran: true, reason: 'pill' };
    }
    const read = await callBridge('readClipText');
    const text = typeof read === 'string' ? read : String(read?.text || '');
    if (!text || (read && read.ok === false)) return { ran: true, reason: 'empty_clip' };
    await processCandidateText(text);
    return { ran: true, reason: 'checked', trigger: reason };
  } catch {
    return { ran: false, reason: 'error' };
  } finally {
    checkInFlight = false;
  }
}

/** Manual paste fallback for web browsers and users who tap "Paste SMS". */
export function openManualPasteSms() {
  if (!isAppReady()) {
    toast(t('clipboardTx.signInFirst'));
    return Promise.resolve();
  }
  return openSheet({
    title: t('clipboardTx.manualTitle'),
    className: 'clipboard-manual-sheet',
    render: (close) => `
      <div class="sheet-head">
        <div>
          <h2 class="sheet-title">${escapeHtml(t('clipboardTx.manualTitle'))}</h2>
          <p class="field-hint">${escapeHtml(t('clipboardTx.manualHint'))}</p>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="clip-manual-text">${escapeHtml(t('clipboardTx.manualLabel'))}</label>
          <textarea class="input clip-manual-input" id="clip-manual-text" rows="5" maxlength="1200"
            placeholder="${escapeHtml(t('clipboardTx.manualPlaceholder'))}"></textarea>
        </div>
        <p class="field-error" id="clip-manual-error" role="alert" hidden></p>
        <p class="field-hint clip-privacy-note">${escapeHtml(t('clipboardTx.privacyNote'))}</p>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="paste">${icon('copy', 17)} ${escapeHtml(t('clipboardTx.pasteClipboard'))}</button>
          <button class="btn primary" type="button" data-act="scan">${escapeHtml(t('clipboardTx.scan'))}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      const area = sheet.querySelector('#clip-manual-text');
      const error = sheet.querySelector('#clip-manual-error');
      const showError = (message) => {
        error.textContent = message;
        error.hidden = !message;
      };
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelector('[data-act="paste"]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        showError('');
        try {
          const text = await navigator.clipboard.readText();
          if (!text) {
            showError(t('clipboardTx.manualEmpty'));
            return;
          }
          area.value = String(text).slice(0, 1200);
        } catch {
          showError(t('clipboardTx.pasteBlocked'));
        } finally {
          button.disabled = false;
        }
      });
      sheet.querySelector('[data-act="scan"]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        showError('');
        button.disabled = true;
        try {
          await processCandidateText(area.value, { manual: true, sheetError: showError });
        } finally {
          if (button.isConnected) button.disabled = false;
        }
      });
    },
  });
}

/** Wire lifecycle listeners once. */
export function initClipboardTx() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('wp:app-opened', () => {
    // Background -> foreground reset: allow exactly one fresh check.
    sessionChecked = false;
    runOneTimeClipboardCheck('resume').catch(() => {});
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      sessionChecked = false;
      return;
    }
    runOneTimeClipboardCheck('visible').catch(() => {});
  });

  window.addEventListener('wp:ios-paste-sms', async (event) => {
    await callBridge('hidePastePill', {});
    const text = event?.detail?.text ?? event?.detail ?? '';
    if (typeof text === 'string' && text) await processCandidateText(text);
  });

  window.addEventListener('wp:auth-changed', () => {
    sessionChecked = false;
    runOneTimeClipboardCheck('auth').catch(() => {});
  });

  window.addEventListener('wp:route-rendered', (event) => {
    if (sessionChecked) return;
    const path = event?.detail?.path || '';
    if (path === '/auth' || path === '/onboarding') return;
    runOneTimeClipboardCheck('route').catch(() => {});
  });
}
