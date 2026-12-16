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
  felica_unsupported: 'mrt.errors.nfcFelicaUnsupported',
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

/** Raw 16-byte block as a byte array (accepts a hex string or a byte list). */
function hexBytes(value) {
  if (Array.isArray(value)) return value.map((byte) => Number(byte) & 0xFF);
  const hex = String(value || '').replace(/[^0-9a-fA-F]/g, '');
  const bytes = [];
  for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return bytes;
}

/** Little-endian integer from `length` bytes at `offset`. */
function leInt(bytes, offset, length) {
  let value = 0;
  for (let i = length - 1; i >= 0; i -= 1) value = value * 256 + (bytes[offset + i] || 0);
  return value;
}

/**
 * Packed date in bytes 4-5: big-endian 16-bit field with 7 bits of year
 * since 2000, 4 bits month and 5 bits day. Time of day is not in the field.
 */
function decodePackedDate(hi, lo, order) {
  const packed = ((hi & 0xFF) << 8) | (lo & 0xFF);
  const year = 2000 + ((packed >> 9) & 0x7F);
  const month = (packed >> 5) & 0x0F;
  const day = packed & 0x1F;
  if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
    return new Date(year, month - 1, day).getTime();
  }
  return Date.now() - order * 60000;
}

/**
 * Decode raw 16-byte FeliCa history blocks (Block 0 = newest tap):
 * bytes 0-1 event type, 2-3 subtype, 4-5 date, 6 entry station, 7 exit
 * station (0 = mid-journey), 10-12 balance Taka (LE), 13-15 sequence (LE).
 * The fare or top-up amount is the balance difference to the older block.
 */
export function decodeFelicaBlocks(rawBlocks) {
  const taps = [];
  (Array.isArray(rawBlocks) ? rawBlocks : []).forEach((value) => {
    const bytes = hexBytes(value);
    if (bytes.length < 16) return;
    const txSeq = leInt(bytes, 13, 3);
    if (!txSeq) return;
    taps.push({
      txSeq,
      entry: bytes[6],
      exit: bytes[7],
      balance: leInt(bytes, 10, 3),
      timestamp: decodePackedDate(bytes[4], bytes[5], taps.length),
    });
  });
  if (!taps.length) return { balanceBdt: null, trips: [], inTransit: null };
  const trips = taps.map((tap, index) => {
    const older = taps[index + 1];
    const delta = older ? tap.balance - older.balance : 0;
    const isTopup = delta > 0;
    const midJourney = !isTopup && tap.exit === 0 && tap.entry !== 0;
    return {
      txSeq: tap.txSeq,
      type: isTopup ? 'topup' : 'ride',
      fromStationId: isTopup ? null : stationFromTrip(null, tap.entry),
      fromStationCode: isTopup ? null : tap.entry,
      toStationId: isTopup || midJourney ? null : stationFromTrip(null, tap.exit),
      toStationCode: isTopup || midJourney ? null : tap.exit,
      amountBdt: Math.abs(delta),
      balanceAfterBdt: tap.balance,
      timestamp: tap.timestamp,
      midJourney,
    };
  });
  const latest = taps[0];
  const latestDelta = taps.length > 1 ? taps[0].balance - taps[1].balance : 0;
  const inTransit = latestDelta <= 0 && latest.exit === 0 && latest.entry !== 0
    ? { fromStationId: stationFromTrip(null, latest.entry), fromStationCode: latest.entry, txSeq: latest.txSeq }
    : null;
  return { balanceBdt: latest.balance, trips, inTransit };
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
  let trips = Array.isArray(data.trips) ? data.trips : [];
  let rawBalance = data.balanceBdt;
  let rawInTransit = data.inTransit;
  // A bridge that sends raw FeliCa blocks instead of parsed trips still works.
  if (!trips.length && Array.isArray(data.blocks) && data.blocks.length) {
    const decoded = decodeFelicaBlocks(data.blocks);
    trips = decoded.trips;
    if (rawBalance == null) rawBalance = decoded.balanceBdt;
    if (!rawInTransit) rawInTransit = decoded.inTransit;
  }
  // A null balance means "not known" (Web NFC, or a failed block read).
  const hasBalance = rawBalance != null && rawBalance !== '' && Number.isFinite(Number(rawBalance));
  const normalizedTrips = trips
    .map((trip) => {
      const txSeq = Number(trip?.txSeq);
      if (!Number.isFinite(txSeq)) return null;
      const isTopup = String(trip.type || '').toLowerCase() === 'topup';
      const rawFrom = trip.fromStationCode ?? trip.fromCode;
      const rawTo = trip.toStationCode ?? trip.toCode;
      const fromStationId = isTopup ? null : stationFromTrip(trip.fromStationId, rawFrom);
      const toStationId = isTopup ? null : stationFromTrip(trip.toStationId, rawTo);
      const midJourney = !isTopup && (Boolean(trip.midJourney) || (trip.toStationId == null && Number(rawTo) === 0));
      return {
        txSeq,
        type: isTopup ? 'topup' : 'ride',
        fromStationId,
        toStationId: midJourney ? null : toStationId,
        amountBdt: Math.max(0, Math.round(Number(trip.amountBdt ?? trip.amount) || 0)),
        balanceAfterBdt: Math.max(0, Math.round(Number(trip.balanceAfterBdt ?? trip.balance) || 0)),
        timestamp: Number(trip.timestamp) || Date.now(),
        midJourney,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.txSeq - b.txSeq);
  // The newest tap is an entry with no exit yet: the rider is in transit.
  const latest = normalizedTrips[normalizedTrips.length - 1] || null;
  let inTransit = null;
  if (latest?.midJourney) {
    inTransit = { fromStationId: latest.fromStationId || null, txSeq: latest.txSeq };
  } else if (rawInTransit && typeof rawInTransit === 'object') {
    inTransit = {
      fromStationId: stationFromTrip(rawInTransit.fromStationId, rawInTransit.fromStationCode),
      txSeq: Number(rawInTransit.txSeq) || 0,
    };
  }
  return {
    idm,
    serial: String(data.serial || '').trim(),
    balanceBdt: hasBalance ? Math.max(0, Math.round(Number(rawBalance))) : null,
    trips: normalizedTrips,
    inTransit,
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
      // Web NFC is NDEF-only. Rapid Pass and MRT Pass are FeliCa cards with
      // no NDEF, so Chrome reports a reading error for every tap. Say that
      // plainly instead of asking the user to try again forever.
      reader.onreadingerror = () => finish(reject, nfcError('mrt.errors.nfcFelicaUnsupported', 'felica_unsupported'));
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
