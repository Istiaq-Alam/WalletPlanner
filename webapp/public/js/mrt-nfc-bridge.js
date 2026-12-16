/**
 * Bridge to the optional Android FeliCa reader (`window.WalletPlannerNFC`).
 *
 * Browsers without the native wrapper keep working through manual setup; this
 * module only turns the raw native JSON into the shape the MRT engine expects
 * and reports every failure with a localized error code the UI can show.
 */

import { t } from './i18n.js';
import { getMrtStation, getMrtStationByFelicaCode } from './mrt-fare.js';

const DEFAULT_TIMEOUT_MS = 15000;

/** Capability of the current shell: native FeliCa or manual only. */
export function getMrtNfcStatus() {
  const api = typeof window !== 'undefined' ? window.WalletPlannerNFC : null;
  const supported = Boolean(api && (typeof api.scanCard === 'function' || typeof api.scanCardAsync === 'function'));
  let enabled = false;
  if (supported) {
    try {
      enabled = typeof api.isEnabled === 'function' ? Boolean(api.isEnabled()) : true;
    } catch {
      enabled = false;
    }
  }
  return { supported, enabled, mode: supported ? 'native_felica' : 'manual_only' };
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
  return {
    idm,
    serial: String(data.serial || '').trim(),
    balanceBdt: Math.max(0, Math.round(Number(data.balanceBdt) || 0)),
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
  const api = typeof window !== 'undefined' ? window.WalletPlannerNFC : null;
  if (!api || typeof api.cancelScan !== 'function') return;
  try {
    api.cancelScan();
  } catch { /* bridge already gone */ }
}

/**
 * Ask the native shell to read one card. Rejects with a localized Error that
 * carries `code` and `key` (timeout, removed, cancelled, disabled, unsupported).
 */
export async function scanMrtCard({ timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const status = getMrtNfcStatus();
  if (!status.supported) throw nfcError('mrt.errors.nfcUnsupported', 'unsupported');
  if (!status.enabled) throw nfcError('mrt.errors.nfcDisabled', 'disabled');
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
