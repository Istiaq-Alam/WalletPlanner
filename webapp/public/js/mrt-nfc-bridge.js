/**
 * Metro card reader bridge.
 *
 * Two readers are supported:
 * - The Android wrapper (`window.WalletPlannerNFC`) reads the FeliCa purse and
 *   trip history through the native reader.
 * - Chrome on Android can use Web NFC (`NDEFReader`). It reads the card ID and
 *   any NDEF payload, but it cannot read the FeliCa purse, so the balance is
 *   set by hand after the card is added.
 *
 * Browsers without either reader keep working through manual setup; this
 * module turns raw reader output into the shape the MRT engine expects and
 * reports every failure with a localized error code the UI can show.
 */

import { t } from './i18n.js';
import { getMrtStation, getMrtStationByFelicaCode } from './mrt-fare.js';

const DEFAULT_TIMEOUT_MS = 15000;

/** Abort controller for the Web NFC read in progress, if any. */
let webScanAbort = null;

function hasWebNfc() {
  return typeof window !== 'undefined' && typeof window.NDEFReader === 'function';
}

/** Capability of the current shell: native FeliCa, Web NFC or manual only. */
export function getMrtNfcStatus() {
  const api = typeof window !== 'undefined' ? window.WalletPlannerNFC : null;
  const native = Boolean(api && (typeof api.scanCard === 'function' || typeof api.scanCardAsync === 'function'));
  if (native) {
    let enabled = false;
    try {
      enabled = typeof api.isEnabled === 'function' ? Boolean(api.isEnabled()) : true;
    } catch {
      enabled = false;
    }
    return { supported: true, enabled, mode: 'native_felica' };
  }
  if (hasWebNfc()) return { supported: true, enabled: true, mode: 'web_nfc' };
  return { supported: false, enabled: false, mode: 'manual_only' };
}

function nfcError(key, code) {
  const error = new Error(t(key));
  error.key = key;
  error.code = code;
  return error;
}

const ERROR_KEYS = {
  timeout: 'mrt.errors.nfcTimeout',
  removed: 'mrt.errors.nfcRemoved',
  card_removed: 'mrt.errors.nfcRemoved',
  cancelled: 'mrt.errors.nfcCancelled',
  canceled: 'mrt.errors.nfcCancelled',
  disabled: 'mrt.errors.nfcDisabled',
  nfc_disabled: 'mrt.errors.nfcDisabled',
  unsupported: 'mrt.errors.nfcUnsupported',
  read_failed: 'mrt.errors.nfcReadFailed',
  no_card: 'mrt.errors.nfcRemoved',
  permission: 'mrt.errors.nfcPermission',
};

/** Turn any native rejection (string code, Error or `{ code }`) into our error. */
function toLocalizedError(error) {
  if (error && error.key) return error;
  const raw = String(error?.code || error?.message || error || '').toLowerCase();
  const code = Object.keys(ERROR_KEYS).find((name) => raw.includes(name));
  return nfcError(ERROR_KEYS[code || 'read_failed'], code || 'read_failed');
}

function stationFromTrip(rawStationId, rawStationCode) {
  if (rawStationId && getMrtStation(rawStationId)) return rawStationId;
  const station = rawStationCode != null ? getMrtStationByFelicaCode(rawStationCode) : null;
  return station ? station.id : null;
}

/** Normalize raw native output into the documented scan payload. */
export function normalizeMrtScan(raw) {
  let data = raw;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      throw nfcError('mrt.errors.nfcReadFailed', 'read_failed');
    }
  }
  if (!data || typeof data !== 'object') throw nfcError('mrt.errors.nfcReadFailed', 'read_failed');
  if (data.error) throw toLocalizedError(data.error || { code: data.error, message: data.message });
  const idm = String(data.idm || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (!idm) throw nfcError('mrt.errors.nfcReadFailed', 'read_failed');
  const trips = Array.isArray(data.trips) ? data.trips : [];
  // Web NFC cannot read the FeliCa purse; a null balance means "not known".
  const rawBalance = data.balanceBdt;
  const hasBalance = rawBalance != null && rawBalance !== '' && Number.isFinite(Number(rawBalance));
  return {
    idm,
    serial: String(data.serial || '').trim(),
    balanceBdt: hasBalance ? Math.max(0, Math.round(Number(rawBalance))) : null,
    trips: trips
      .map((trip) => {
        const txSeq = Number(trip?.txSeq);
        if (!Number.isFinite(txSeq)) return null;
        const isTopup = String(trip.type || '').toLowerCase() === 'topup';
        return {
          txSeq,
          type: isTopup ? 'topup' : 'ride',
          fromStationId: isTopup ? null : stationFromTrip(trip.fromStationId, trip.fromStationCode ?? trip.fromCode),
          toStationId: isTopup ? null : stationFromTrip(trip.toStationId, trip.toStationCode ?? trip.toCode),
          amountBdt: Math.max(0, Math.round(Number(trip.amountBdt ?? trip.amount) || 0)),
          balanceAfterBdt: Math.max(0, Math.round(Number(trip.balanceAfterBdt ?? trip.balance) || 0)),
          timestamp: Number(trip.timestamp) || Date.now(),
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.txSeq - b.txSeq),
  };
}

/** Stop a pending read. The home screen calls this when the Metro card closes. */
export function cancelMrtScan() {
  if (webScanAbort) {
    const controller = webScanAbort;
    webScanAbort = null;
    try {
      controller.abort();
    } catch { /* already stopped */ }
  }
  const api = typeof window !== 'undefined' ? window.WalletPlannerNFC : null;
  if (!api || typeof api.cancelScan !== 'function') return;
  try {
    api.cancelScan();
  } catch { /* bridge already gone */ }
}

/** Decode one NDEF record as text, or return an empty string. */
function ndefRecordText(record) {
  if (!record || !record.data) return '';
  try {
    return new TextDecoder(record.encoding || 'utf-8').decode(record.data);
  } catch {
    return '';
  }
}

/**
 * Read balance and trips from an NDEF JSON record, when the tag has one:
 * `{ "balanceBdt": 425, "trips": [ ... ] }`. Most transit cards have no NDEF
 * data, so this usually returns an unknown balance.
 */
function readNdefPayload(message) {
  const records = Array.isArray(message?.records) ? message.records : [];
  for (const record of records) {
    const type = String(record?.recordType || '').toLowerCase();
    if (type !== 'text' && type !== 'mime' && type !== 'url' && type !== 'absolute-url') continue;
    const text = ndefRecordText(record).trim();
    if (!text) continue;
    try {
      const data = JSON.parse(text);
      if (data && typeof data === 'object' && (data.balanceBdt != null || Array.isArray(data.trips))) {
        return { balanceBdt: data.balanceBdt ?? null, trips: data.trips || [] };
      }
    } catch { /* not JSON */ }
  }
  return { balanceBdt: null, trips: [] };
}

/** Read one card with Web NFC (Chrome on Android, HTTPS only). */
async function scanWithWebNfc({ timeoutMs }) {
  if (!hasWebNfc()) throw nfcError('mrt.errors.nfcUnsupported', 'unsupported');
  const reader = new window.NDEFReader();
  const controller = new AbortController();
  webScanAbort = controller;
  let timer = null;
  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (webScanAbort === controller) webScanAbort = null;
        try {
          controller.abort();
        } catch { /* already stopped */ }
        fn(value);
      };
      timer = setTimeout(() => finish(reject, nfcError('mrt.errors.nfcTimeout', 'timeout')), timeoutMs);
      controller.signal.addEventListener('abort', () => {
        finish(reject, nfcError('mrt.errors.nfcCancelled', 'cancelled'));
      }, { once: true });
      reader.onreading = (event) => {
        const idm = String(event?.serialNumber || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
        if (!idm) {
          finish(reject, nfcError('mrt.errors.nfcReadFailed', 'read_failed'));
          return;
        }
        const payload = readNdefPayload(event?.message);
        finish(resolve, { idm, serial: '', balanceBdt: payload.balanceBdt, trips: payload.trips });
      };
      reader.onreadingerror = () => finish(reject, nfcError('mrt.errors.nfcReadFailed', 'read_failed'));
      Promise.resolve()
        .then(() => reader.scan({ signal: controller.signal }))
        .catch((error) => {
          const name = String(error?.name || '');
          if (name === 'NotAllowedError') finish(reject, nfcError('mrt.errors.nfcPermission', 'permission'));
          else if (name === 'NotSupportedError') finish(reject, nfcError('mrt.errors.nfcUnsupported', 'unsupported'));
          else if (name === 'NotReadableError') finish(reject, nfcError('mrt.errors.nfcDisabled', 'disabled'));
          else if (name === 'AbortError') finish(reject, nfcError('mrt.errors.nfcCancelled', 'cancelled'));
          else finish(reject, nfcError('mrt.errors.nfcReadFailed', 'read_failed'));
        });
    });
  } finally {
    if (webScanAbort === controller) webScanAbort = null;
  }
}

/**
 * Ask the reader to read one card. Rejects with a localized Error that
 * carries `code` and `key` (timeout, removed, cancelled, disabled, unsupported).
 */
export async function scanMrtCard({ timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const status = getMrtNfcStatus();
  if (!status.supported) throw nfcError('mrt.errors.nfcUnsupported', 'unsupported');
  if (!status.enabled) throw nfcError('mrt.errors.nfcDisabled', 'disabled');
  if (status.mode === 'web_nfc') {
    try {
      return normalizeMrtScan(await scanWithWebNfc({ timeoutMs }));
    } catch (error) {
      throw toLocalizedError(error);
    }
  }
  const api = window.WalletPlannerNFC;
  let timer = null;
  try {
    let raw;
    if (typeof api.scanCardAsync === 'function' && typeof api.takeScanResult === 'function') {
      // Non-blocking bridge: start the read and poll for its result, so the
      // page keeps drawing and stays responsive while the reader waits.
      raw = await new Promise((resolve, reject) => {
        const started = Date.now();
        const poll = () => {
          let value = null;
          try {
            value = api.takeScanResult();
          } catch {
            value = null;
          }
          if (value != null) {
            resolve(value);
            return;
          }
          if (Date.now() - started >= timeoutMs) {
            try {
              if (typeof api.cancelScan === 'function') api.cancelScan();
            } catch { /* bridge already gone */ }
            reject(nfcError('mrt.errors.nfcTimeout', 'timeout'));
            return;
          }
          timer = setTimeout(poll, 60);
        };
        try {
          api.scanCardAsync();
        } catch (error) {
          reject(error);
          return;
        }
        poll();
      });
    } else {
      // Older wrapper: scanCard() blocks until a card answers or it times out.
      const nativeCall = Promise.resolve().then(() => api.scanCard());
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          // Stop the native reader so the radio is not left polling.
          try {
            if (typeof api.cancelScan === 'function') api.cancelScan();
          } catch { /* bridge already gone */ }
          reject(nfcError('mrt.errors.nfcTimeout', 'timeout'));
        }, timeoutMs);
      });
      raw = await Promise.race([nativeCall, timeout]);
    }
    return normalizeMrtScan(raw);
  } catch (error) {
    throw toLocalizedError(error);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
