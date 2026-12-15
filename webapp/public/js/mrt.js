/**
 * Metro card link.
 *
 * An expense in the "MRT Recharge" category takes money from the wallet you
 * paid with, and the same value goes onto the MRT card wallet. The card keeps
 * its own currency, so the value is converted between the two minor units.
 *
 * One function handles add, edit and delete: it compares the row before and
 * after the change and moves only the difference onto the card.
 */

import { getAll, getRow, getSettings, putRow } from './db-offline.js';
import { currencyInfo, walletCurrency } from './ui.js';
import { t } from './i18n.js';
import { calculateMrtFare, getMrtStation } from './mrt-fare.js';

export const MRT_CURRENCY = 'MRT';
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

/** The wallet that holds the MRT currency, if the user made one. */
export async function mrtCardWallet() {
  const wallets = await getAll('wallets');
  return wallets.find((wallet) => !wallet.deleted_at && walletCurrency(wallet) === MRT_CURRENCY) || null;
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
  const cardMinor = Math.round(delta * 10 ** currencyInfo(MRT_CURRENCY).decimals);
  if (!cardMinor) return null;
  return putRow('wallets', {
    ...card,
    opening_balance_minor: (Number(card.opening_balance_minor) || 0) + cardMinor,
  });
}

/* ------------------------------ Metro Card ------------------------------ */

/** All live Metro Card wallets (currency MRT) in the loaded data. */
export function mrtCardWallets(data) {
  return liveRows(data?.wallets).filter((wallet) => walletCurrency(wallet) === MRT_CURRENCY);
}

/**
 * Approach A: create a separated MRT card wallet without NFC.
 * The value sits in the wallet's own MRT currency, so totalBalance() ignores it.
 */
export async function createManualMrtWallet({ name = '', cardType = '', balanceBdt = 0, cardSerial = '' } = {}) {
  const type = cleanCardType(cardType);
  return putRow('wallets', {
    name: String(name || '').trim() || MRT_DEFAULT_CARD_NAME,
    type: 'card',
    currency: MRT_CURRENCY,
    opening_balance_minor: Math.max(0, Math.round(Number(balanceBdt) || 0)),
    details: JSON.stringify({ cardNumber: String(cardSerial || '').trim(), cardHolder: type, cardType: type }),
    color_hex: MRT_CARD_COLOR,
    is_default: 0,
  });
}

/**
 * Approach B: import one FeliCa scan.
 * Trips land as normal ledger rows keyed by external_ref, so scanning the same
 * card again skips what is already here and the balance is corrected exactly.
 */
export async function applyMrtScanResult(scanPayload, data = null, { cardType = '' } = {}) {
  const idm = String(scanPayload?.idm || '').trim().toUpperCase();
  if (!idm) {
    throw Object.assign(new Error('Scan result has no card id'), { code: 'invalid_scan' });
  }
  const rawWallets = data?.wallets || await getAll('wallets');
  const mrtWallets = liveRows(rawWallets).filter((wallet) => walletCurrency(wallet) === MRT_CURRENCY);
  let wallet = mrtWallets.find((item) => item.card_idm === idm)
    || mrtWallets.find((item) => !item.card_idm)
    || null;
  const created = !wallet;
  const requestedType = String(cardType || '').trim() ? cleanCardType(cardType) : '';
  if (!wallet) {
    const type = requestedType || MRT_DEFAULT_CARD_TYPE;
    wallet = await putRow('wallets', {
      name: scanPayload.serial ? `${MRT_DEFAULT_CARD_NAME} ${scanPayload.serial}` : MRT_DEFAULT_CARD_NAME,
      type: 'card',
      currency: MRT_CURRENCY,
      opening_balance_minor: 0,
      details: JSON.stringify({ cardNumber: scanPayload.serial || '', cardHolder: type, cardType: type }),
      card_idm: idm,
      color_hex: MRT_CARD_COLOR,
      is_default: 0,
    });
  } else {
    const patch = {};
    if (wallet.card_idm !== idm) {
      // A manual card without a chip link gets linked on its first tap.
      patch.card_idm = idm;
    }
    // The card type chosen in the scan sheet replaces a legacy type label.
    if (requestedType && requestedType !== mrtCardType(wallet)) {
      const details = parseCardDetails(wallet.details);
      patch.details = JSON.stringify({ ...details, cardHolder: requestedType, cardType: requestedType });
    }
    if (Object.keys(patch).length) wallet = await putRow('wallets', { ...wallet, ...patch });
  }

  // Read raw rows, not the view model: a soft-deleted row still owns its ref.
  const allTransactions = await getAll('transactions');
  const knownRefs = new Set(allTransactions.map((tx) => tx.external_ref).filter(Boolean));
  let imported = 0;
  let skipped = 0;
  for (const trip of scanPayload.trips || []) {
    const ref = `mrt:${idm}:${trip.txSeq}`;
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
      amount_minor: Math.max(0, Math.round(Number(trip.amountBdt) || 0)),
      note: isTopup ? 'Metro top-up' : (route || 'Metro ride'),
      transaction_at: Number(trip.timestamp) || Date.now(),
      is_pending: 0,
      external_ref: ref,
    });
    imported += 1;
  }

  // The card is the source of truth for its balance; shift the opening balance
  // by the difference so walletBalances() shows exactly the card value.
  const freshTransactions = liveRows(await getAll('transactions'));
  const computed = walletBalance(wallet, freshTransactions);
  const target = Math.max(0, Math.round(Number(scanPayload.balanceBdt) || 0));
  const delta = target - computed;
  wallet = await putRow('wallets', {
    ...wallet,
    opening_balance_minor: (Number(wallet.opening_balance_minor) || 0) + delta,
    last_nfc_sync_at: Date.now(),
  });
  return { wallet, imported, skipped, created, balance: target };
}

/**
 * Approach A: deduct one Line-6 ride from a Metro Card wallet at the real fare.
 * `passDiscount` applies the 10% card discount.
 */
export async function logMrtRide({ walletId, fromId, toId, passDiscount = true, note = '' }) {
  const wallet = await getRow('wallets', walletId);
  if (!wallet || wallet.deleted_at || walletCurrency(wallet) !== MRT_CURRENCY) {
    throw Object.assign(new Error(t('mrt.errors.noCard')), { code: 'no_card' });
  }
  const fare = calculateMrtFare(fromId, toId, { passDiscount });
  const transactions = liveRows(await getAll('transactions'));
  const balance = walletBalance(wallet, transactions);
  if (fare.finalBdt > balance) {
    throw Object.assign(new Error(t('mrt.errors.notEnoughBalance')), {
      code: 'insufficient_balance', fare, balance,
    });
  }
  const routeNote = String(note || '').trim() || `${fare.fromStation.en} → ${fare.toStation.en}`;
  const transaction = await putRow('transactions', {
    type: 'expense',
    category_id: MRT_TRANSPORT_CATEGORY,
    wallet_id: wallet.id,
    amount_minor: fare.finalBdt,
    note: routeNote,
    transaction_at: Date.now(),
    is_pending: 0,
  });
  return { transaction, fare, balanceAfter: balance - fare.finalBdt };
}

/**
 * Approach A: match the ledger to the balance shown at the station gate.
 * A lower real balance books a transport adjustment expense; a higher one
 * raises the opening balance (an untracked top-up or refund).
 */
export async function reconcileMrtBalance(wallet, actualBalanceBdt, data = null) {
  const row = await getRow('wallets', wallet.id);
  const current = row && !row.deleted_at ? row : wallet;
  const source = data?.transactions || await getAll('transactions');
  const transactions = liveRows(source).filter((tx) => tx.wallet_id === current.id);
  const balance = walletBalance(current, transactions);
  const target = Math.max(0, Math.round(Number(actualBalanceBdt) || 0));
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
