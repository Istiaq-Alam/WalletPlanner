/**
 * Metro card link.
 *
 * An expense in the "MRT Recharge" category takes money from the wallet you
 * paid with, and the same value goes onto the Metro Card wallet. The card uses
 * the base currency (BDT), but totalBalance() skips it, so the card stays
 * separate from the main balance.
 *
 * One function handles add, edit and delete: it compares the row before and
 * after the change and moves only the difference onto the card.
 */

import { getAll, getRow, getSettings, putRow, softDeleteRow } from './db-offline.js';
import { currencyInfo, walletCurrency } from './ui.js';
import { t } from './i18n.js';
import { calculateMrtFare, getMrtStation } from './mrt-fare.js';

// Currency code used by older builds; those rows are migrated on load.
const LEGACY_MRT_CURRENCY = 'MRT';
export const MRT_RECHARGE_CATEGORY = 'cat_mrt_recharge';
export const MRT_TRANSPORT_CATEGORY = 'cat_transport';

/** MRT wallets use the transit card look in the dashboard widget. */
export const MRT_CARD_COLOR = '#0f766e';

/** User-facing card types. Old rows map on read (see mrtCardType). */
export const MRT_CARD_TYPES = ['MRT Card', 'Rapid Pass Card'];
export const MRT_DEFAULT_CARD_TYPE = MRT_CARD_TYPES[0];
export const MRT_DEFAULT_CARD_NAME = 'Metro Card';

/** Stored wallet details are one JSON string; never let bad data break a card. */
function parseCardDetails(details) {
  try {
    const value = JSON.parse(details || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/** Parsed JSON details of a wallet; safe for old or broken rows. */
export function mrtCardDetails(wallet) {
  return parseCardDetails(wallet?.details);
}

/** Printed card number saved on a wallet, or '' when none was entered. */
export function mrtCardNumber(wallet) {
  return String(parseCardDetails(wallet?.details).cardNumber || '').trim();
}

/** FeliCa chip ID read by NFC, or '' for a manual card. */
export function mrtChipId(wallet) {
  return String(wallet?.card_idm || '').trim().toUpperCase();
}

/** Last four characters of a card number or chip ID, with a mask prefix. */
export function maskMrtIdentifier(value) {
  const clean = String(value || '').replace(/[^0-9A-Za-z]/g, '');
  return clean.length >= 4 ? `•••• ${clean.slice(-4).toUpperCase()}` : '';
}

/**
 * Canonical card type for a wallet. Legacy 'MRT Pass' and 'Rapid Pass'
 * details, and cards made before the type existed, still map to one of the
 * two current names.
 */
export function mrtCardType(wallet) {
  const details = parseCardDetails(wallet?.details);
  const raw = String(details.cardType || details.cardHolder || '').trim().toLowerCase();
  if (raw.includes('rapid')) return MRT_CARD_TYPES[1];
  if (raw.includes('mrt')) return MRT_CARD_TYPES[0];
  // No stored type yet: the wallet name decides for scanned legacy cards.
  return String(wallet?.name || '').toLowerCase().includes('rapid') ? MRT_CARD_TYPES[1] : MRT_DEFAULT_CARD_TYPE;
}

function cleanCardType(value) {
  const text = String(value || '').trim();
  return MRT_CARD_TYPES.includes(text) ? text : MRT_DEFAULT_CARD_TYPE;
}

function liveRows(rows) {
  return (rows || []).filter((row) => row && !row.deleted_at);
}

/** True for a Metro Card wallet. The home total must skip these wallets. */
export function isMetroWallet(wallet) {
  if (!wallet) return false;
  const details = parseCardDetails(wallet.details);
  if (details.metroCard || details.cardType) return true;
  return String(wallet.currency || '').toUpperCase() === LEGACY_MRT_CURRENCY;
}

/** Category icon for a category row; MRT Recharge always uses the train icon. */
export function categoryIconKey(category) {
  if (category?.id === MRT_RECHARGE_CATEGORY) return 'train';
  return category?.icon_key || 'tag';
}

/** Transaction icon: all Metro card rows and MRT Recharge use the train icon. */
export function transactionIconKey(tx, wallet = null, category = null) {
  if (tx?.category_id === MRT_RECHARGE_CATEGORY || isMetroWallet(wallet)) return 'train';
  return categoryIconKey(category);
}

/**
 * Reading mode stored on a Metro Card wallet: 'nfc' or 'manual'. Returns ''
 * when the user has not chosen one yet.
 */
export function mrtCardMode(wallet) {
  const mode = parseCardDetails(wallet?.details).mrtMode;
  return mode === 'manual' || mode === 'nfc' ? mode : '';
}

/** Save the reading mode ('nfc' or 'manual') on one Metro Card wallet. */
export async function setMrtCardMode(wallet, mode) {
  const next = mode === 'manual' ? 'manual' : 'nfc';
  const details = parseCardDetails(wallet?.details);
  details.mrtMode = next;
  return putRow('wallets', { ...wallet, details: JSON.stringify(details) });
}

/**
 * Open journey stored on a Metro Card wallet after a scan: an entry tap with
 * no exit yet. Returns `{ fromStationId, txSeq }` or null.
 */
export function mrtInTransit(wallet) {
  const state = parseCardDetails(wallet?.details).metroInTransit;
  if (!state || typeof state !== 'object') return null;
  const fromStationId = state.fromStationId && getMrtStation(state.fromStationId) ? state.fromStationId : null;
  return { fromStationId, txSeq: Number(state.txSeq) || 0 };
}

/** 10^decimals of the base currency, to turn whole taka into minor units. */
function baseFactor() {
  return 10 ** currencyInfo(getSettings().currency).decimals;
}

/** Balance of one wallet in its own currency, same rule as walletBalances(). */
function walletBalance(wallet, transactions) {
  let balance = Number(wallet.opening_balance_minor) || 0;
  for (const tx of transactions) {
    if (tx.wallet_id !== wallet.id || tx.deleted_at) continue;
    const amount = Number(tx.amount_minor) || 0;
    balance += tx.type === 'income' ? amount : -amount;
  }
  return balance;
}

/** Minor units -> whole units for a currency. */
function units(minor, currency) {
  return (Number(minor) || 0) / 10 ** currencyInfo(currency).decimals;
}

/** The first live Metro Card wallet, if the user made one. */
export async function mrtCardWallet() {
  const wallets = await getAll('wallets');
  return wallets.find((wallet) => !wallet.deleted_at && isMetroWallet(wallet)) || null;
}

/** Value a transaction puts on the card, in whole units. */
async function rechargeValue(row, card) {
  if (!row || row.deleted_at) return 0;
  if (row.type !== 'expense' || row.category_id !== MRT_RECHARGE_CATEGORY) return 0;
  if (row.wallet_id === card.id) return 0; // paid from the card itself
  const wallet = row.wallet_id ? await getRow('wallets', row.wallet_id) : null;
  const currency = wallet ? walletCurrency(wallet) : getSettings().currency;
  return units(row.amount_minor, currency);
}

/**
 * Move the difference between `before` and `after` onto the MRT card.
 * Pass null for a new row or for a deleted row.
 */
export async function syncMrtCard(before = null, after = null, cardOverride = null) {
  const card = cardOverride || await mrtCardWallet();
  if (!card) return null;
  const delta = (await rechargeValue(after, card)) - (await rechargeValue(before, card));
  if (!delta) return null;
  const cardMinor = Math.round(delta * (10 ** currencyInfo(walletCurrency(card)).decimals));
  if (!cardMinor) return null;
  return putRow('wallets', {
    ...card,
    opening_balance_minor: (Number(card.opening_balance_minor) || 0) + cardMinor,
  });
}

/* ------------------------------ Metro Card ------------------------------ */

/** All live Metro Card wallets in the loaded data. */
export function mrtCardWallets(data) {
  return liveRows(data?.wallets).filter(isMetroWallet);
}

/**
 * Older builds stored the Metro Card in a separate MRT currency with whole
 * taka. Move those wallets and their rows to base-currency minor units.
 */
export async function migrateLegacyMrtWallets() {
  const wallets = await getAll('wallets');
  const legacy = (wallets || []).filter((wallet) => wallet && !wallet.deleted_at
    && String(wallet.currency || '').toUpperCase() === LEGACY_MRT_CURRENCY);
  if (!legacy.length) return;
  const base = getSettings().currency;
  const factor = 10 ** currencyInfo(base).decimals;
  const transactions = await getAll('transactions');
  for (const wallet of legacy) {
    const details = parseCardDetails(wallet.details);
    await putRow('wallets', {
      ...wallet,
      type: 'card',
      currency: base,
      opening_balance_minor: Math.round((Number(wallet.opening_balance_minor) || 0) * factor),
      details: JSON.stringify({ ...details, metroCard: true }),
    });
    for (const tx of transactions) {
      if (!tx || tx.wallet_id !== wallet.id) continue;
      await putRow('transactions', {
        ...tx,
        amount_minor: Math.round((Number(tx.amount_minor) || 0) * factor),
      });
    }
  }
}

/**
 * Approach A: create a separated Metro Card wallet without NFC.
 * The wallet uses the base currency (BDT), and isMetroWallet() keeps it out
 * of the home total balance.
 */
export async function createManualMrtWallet({ name = '', cardType = '', balanceMinor = 0, cardSerial = '', currency = '' } = {}) {
  const type = cleanCardType(cardType);
  const cardCurrency = String(currency || getSettings().currency).trim().toUpperCase();
  return putRow('wallets', {
    name: String(name || '').trim() || MRT_DEFAULT_CARD_NAME,
    type: 'card',
    currency: cardCurrency,
    opening_balance_minor: Math.max(0, Math.round(Number(balanceMinor) || 0)),
    details: JSON.stringify({ cardNumber: String(cardSerial || '').trim(), cardHolder: type, cardType: type, metroCard: true, mrtMode: 'manual' }),
    color_hex: MRT_CARD_COLOR,
    is_default: 0,
  });
}

/**
 * Approach B: import one FeliCa scan.
 * Trips land as normal ledger rows keyed by external_ref, so scanning the same
 * card again skips what is already here and the balance is corrected exactly.
 */
export async function applyMrtScanResult(scanPayload, data = null, { cardType = '', currency = '' } = {}) {
  const idm = String(scanPayload?.idm || '').trim().toUpperCase();
  if (!idm) {
    throw Object.assign(new Error('Scan result has no card id'), { code: 'invalid_scan' });
  }
  // A scan may include the printed card number when a reader can supply it.
  // Empty means unknown: keep the number already saved instead of erasing it.
  const scannedSerial = String(scanPayload?.serial || '').trim();
  const rawWallets = data?.wallets || await getAll('wallets');
  const mrtWallets = liveRows(rawWallets).filter(isMetroWallet);
  let wallet = mrtWallets.find((item) => item.card_idm === idm)
    || mrtWallets.find((item) => !item.card_idm)
    || null;
  const created = !wallet;
  const requestedType = String(cardType || '').trim() ? cleanCardType(cardType) : '';
  if (!wallet) {
    const type = requestedType || MRT_DEFAULT_CARD_TYPE;
    const cardCurrency = String(currency || getSettings().currency).trim().toUpperCase();
    wallet = await putRow('wallets', {
      name: scannedSerial ? `${MRT_DEFAULT_CARD_NAME} ${scannedSerial}` : MRT_DEFAULT_CARD_NAME,
      type: 'card',
      currency: cardCurrency,
      opening_balance_minor: 0,
      details: JSON.stringify({ cardNumber: scannedSerial, cardHolder: type, cardType: type, metroCard: true, mrtMode: 'nfc' }),
      card_idm: idm,
      color_hex: MRT_CARD_COLOR,
      is_default: 0,
    });
  } else {
    const patch = {};
    const details = parseCardDetails(wallet.details);
    let detailsDirty = false;
    if (wallet.card_idm !== idm) {
      // A manual card without a chip link gets linked on its first tap.
      patch.card_idm = idm;
    }
    // The card type chosen in the scan sheet replaces a legacy type label.
    if (requestedType && requestedType !== mrtCardType(wallet)) {
      details.cardHolder = requestedType;
      details.cardType = requestedType;
      detailsDirty = true;
    }
    if (scannedSerial && scannedSerial !== String(details.cardNumber || '').trim()) {
      details.cardNumber = scannedSerial;
      detailsDirty = true;
    }
    if (detailsDirty) patch.details = JSON.stringify(details);
    if (Object.keys(patch).length) wallet = await putRow('wallets', { ...wallet, ...patch });
  }

  // The card history is the source of truth. Replace every entry on the card
  // from the last known day to now, so a manual entry and a scanned tap for
  // the same journey can never both stay in the ledger.
  const allTransactions = await getAll('transactions');
  const cutoff = lastCardDayStart(allTransactions, wallet.id);
  let replaced = 0;
  if (cutoff != null) {
    for (const tx of allTransactions) {
      if (!tx || tx.deleted_at || tx.wallet_id !== wallet.id) continue;
      if ((Number(tx.transaction_at) || 0) < cutoff) continue;
      await softDeleteRow('transactions', tx.id);
      replaced += 1;
    }
  }
  // Only live rows own a reference now; removed rows are deleted on sync
  // before the fresh scanned rows are inserted.
  const liveTransactions = liveRows(await getAll('transactions'));
  const knownRefs = new Set(liveTransactions.map((tx) => tx.external_ref).filter(Boolean));
  let imported = 0;
  let skipped = 0;
  for (const trip of scanPayload.trips || []) {
    // An entry with no exit yet has no fare and is not a ledger row.
    if (trip.midJourney) continue;
    const tripTime = Number(trip.timestamp) || Date.now();
    // Older history stays as it is; the scan replaces from the last day on.
    if (cutoff != null && tripTime < cutoff) { skipped += 1; continue; }
    // IDm + card sequence is unique: a repeat scan never duplicates a row.
    const ref = `mrt:${idm}:${trip.uid || trip.txSeq}`;
    if (knownRefs.has(ref)) { skipped += 1; continue; }
    knownRefs.add(ref);
    const isTopup = trip.type === 'topup';
    const from = getMrtStation(trip.fromStationId);
    const to = getMrtStation(trip.toStationId);
    const route = !isTopup && from && to ? `${from.en} → ${to.en}` : '';
    await putRow('transactions', {
      type: isTopup ? 'income' : 'expense',
      category_id: isTopup ? MRT_RECHARGE_CATEGORY : MRT_TRANSPORT_CATEGORY,
      wallet_id: wallet.id,
      amount_minor: Math.round(Math.max(0, Number(trip.amountBdt) || 0) * baseFactor()),
      note: isTopup ? 'Metro top-up' : (route || 'Metro ride'),
      transaction_at: tripTime,
      is_pending: 0,
      external_ref: ref,
    });
    imported += 1;
  }

  // The card is the source of truth for its balance; shift the opening balance
  // by the difference so walletBalances() shows exactly the card value. When
  // the reader cannot see the balance (Web NFC), keep the current balance.
  const freshTransactions = liveRows(await getAll('transactions'));
  const computed = walletBalance(wallet, freshTransactions);
  const balanceKnown = scanPayload?.balanceBdt != null && Number.isFinite(Number(scanPayload.balanceBdt));
  const target = balanceKnown ? Math.round(Math.max(0, Number(scanPayload.balanceBdt)) * baseFactor()) : computed;
  const delta = target - computed;
  // Block 0 tells whether the card is mid-journey; keep that on the wallet.
  const inTransit = scanPayload?.inTransit && typeof scanPayload.inTransit === 'object'
    ? {
      fromStationId: getMrtStation(scanPayload.inTransit.fromStationId) ? scanPayload.inTransit.fromStationId : null,
      txSeq: Number(scanPayload.inTransit.txSeq) || 0,
    }
    : null;
  const details = parseCardDetails(wallet.details);
  const detailsChanged = JSON.stringify(details.metroInTransit || null) !== JSON.stringify(inTransit);
  if (detailsChanged) {
    if (inTransit) details.metroInTransit = inTransit;
    else delete details.metroInTransit;
  }
  wallet = await putRow('wallets', {
    ...wallet,
    opening_balance_minor: (Number(wallet.opening_balance_minor) || 0) + delta,
    last_nfc_sync_at: Date.now(),
    ...(detailsChanged ? { details: JSON.stringify(details) } : {}),
  });
  return { wallet, imported, skipped, replaced, created, balance: target, balanceKnown, inTransit };
}

/** Start of the local day of the newest live entry for one Metro card. */
function lastCardDayStart(transactions, walletId) {
  let latest = 0;
  for (const tx of transactions || []) {
    if (!tx || tx.deleted_at || tx.wallet_id !== walletId) continue;
    const time = Number(tx.transaction_at) || 0;
    if (time > latest) latest = time;
  }
  if (!latest) return null;
  const date = new Date(latest);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Approach A: deduct one Line-6 ride from a Metro Card wallet at the real fare.
 * `passDiscount` applies the 10% card discount.
 */
export async function logMrtRide({ walletId, fromId, toId, passDiscount = true, note = '' }) {
  const wallet = await getRow('wallets', walletId);
  if (!wallet || wallet.deleted_at || !isMetroWallet(wallet)) {
    throw Object.assign(new Error(t('mrt.errors.noCard')), { code: 'no_card' });
  }
  const fare = calculateMrtFare(fromId, toId, { passDiscount });
  const fareMinor = Math.round(fare.finalBdt * baseFactor());
  const transactions = liveRows(await getAll('transactions'));
  const balance = walletBalance(wallet, transactions);
  if (fareMinor > balance) {
    throw Object.assign(new Error(t('mrt.errors.notEnoughBalance')), {
      code: 'insufficient_balance', fare, balance,
    });
  }
  const routeNote = String(note || '').trim() || `${fare.fromStation.en} → ${fare.toStation.en}`;
  const transaction = await putRow('transactions', {
    type: 'expense',
    category_id: MRT_TRANSPORT_CATEGORY,
    wallet_id: wallet.id,
    amount_minor: fareMinor,
    note: routeNote,
    transaction_at: Date.now(),
    is_pending: 0,
  });
  return { transaction, fare, balanceAfter: balance - fareMinor };
}

/**
 * Approach A: match the ledger to the balance shown at the station gate.
 * A lower real balance books a transport adjustment expense; a higher one
 * raises the opening balance (an untracked top-up or refund).
 */
export async function reconcileMrtBalance(wallet, actualBalanceMinor, data = null) {
  const row = await getRow('wallets', wallet.id);
  const current = row && !row.deleted_at ? row : wallet;
  const source = data?.transactions || await getAll('transactions');
  const transactions = liveRows(source).filter((tx) => tx.wallet_id === current.id);
  const balance = walletBalance(current, transactions);
  const target = Math.max(0, Math.round(Number(actualBalanceMinor) || 0));
  const diff = target - balance;
  if (!diff) return { wallet: current, diff: 0, transaction: null, balance };
  if (diff > 0) {
    const updated = await putRow('wallets', {
      ...current,
      opening_balance_minor: (Number(current.opening_balance_minor) || 0) + diff,
    });
    return { wallet: updated, diff, transaction: null, balance: target };
  }
  const transaction = await putRow('transactions', {
    type: 'expense',
    category_id: MRT_TRANSPORT_CATEGORY,
    wallet_id: current.id,
    amount_minor: -diff,
    note: 'Metro balance adjustment',
    transaction_at: Date.now(),
    is_pending: 0,
  });
  return { wallet: current, diff, transaction, balance: target };
}
