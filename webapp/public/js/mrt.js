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

import { getAll, getMeta, getRow, getSettings, putRow, setMeta, softDeleteRow } from './db-offline.js';
import { currencyInfo, walletCurrency } from './ui.js';
import { t } from './i18n.js';
import { calculateMrtFare, getMrtStation } from './mrt-fare.js';

// Currency code used by older builds; those rows are migrated on load.
const LEGACY_MRT_CURRENCY = 'MRT';
export const MRT_RECHARGE_CATEGORY = 'cat_mrt_recharge';
export const MRT_TRANSPORT_CATEGORY = 'cat_transport';
// Link refs keep a top-up and the card income row that it created together.
// Scan refs use `mrt:<idm>:<uid>`, so these prefixes never clash with them.
const MRT_TOPUP_CARD_REF_PREFIX = 'mrt:topup-card:';
const MRT_TOPUP_SRC_REF_PREFIX = 'mrt:topup-src:';
const MRT_TOPUP_FEE_REF_PREFIX = 'mrt:fee:';
const MRT_TOPUP_MATCH_WINDOW_MS = 72 * 60 * 60 * 1000;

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
  if (String(row.external_ref || '').startsWith(MRT_TOPUP_FEE_REF_PREFIX)) return 0;
  if (row.type !== 'expense' || row.category_id !== MRT_RECHARGE_CATEGORY) return 0;
  if (row.wallet_id === card.id) return 0; // paid from the card itself
  const wallet = row.wallet_id ? await getRow('wallets', row.wallet_id) : null;
  const currency = wallet ? walletCurrency(wallet) : getSettings().currency;
  return units(row.amount_minor, currency);
}

function cardTopUpRow(tx, cardId) {
  return Boolean(tx && !tx.deleted_at && tx.wallet_id === cardId
    && tx.type === 'income' && tx.category_id === MRT_RECHARGE_CATEGORY);
}

function sourceTopUpRow(tx, cardId) {
  if (!tx || tx.deleted_at) return false;
  if (String(tx.external_ref || '').startsWith(MRT_TOPUP_FEE_REF_PREFIX)) return false;
  return Boolean(tx.wallet_id && tx.wallet_id !== cardId
    && tx.type === 'expense' && tx.category_id === MRT_RECHARGE_CATEGORY);
}

/**
 * Find an existing source top-up with the same amount near the same time.
 * Stops a manual log and an SMS top-up for one recharge from both staying.
 */
export async function findDuplicateMrtTopUp({ amountMinor, transactionAt, excludeId = null, windowMs = 10 * 60 * 1000 } = {}) {
  const amount = Number(amountMinor) || 0;
  if (amount <= 0) return null;
  const when = Number(transactionAt) || Date.now();
  const card = await mrtCardWallet();
  const cardId = card?.id || '';
  const rows = liveRows(await getAll('transactions'));
  return rows.find((tx) => {
    if (tx.id === excludeId) return false;
    if (!sourceTopUpRow(tx, cardId)) return false;
    if (Number(tx.amount_minor) !== amount) return false;
    return Math.abs((Number(tx.transaction_at) || 0) - when) <= windowMs;
  }) || null;
}

/** A card income row that a manual top-up made, not one imported by a scan. */
function manualCardTopUpRow(tx, cardId) {
  if (!cardTopUpRow(tx, cardId)) return false;
  const ref = String(tx.external_ref || '');
  return !ref || ref.startsWith(MRT_TOPUP_SRC_REF_PREFIX);
}

function topUpCardRef(cardTxId) {
  return `${MRT_TOPUP_CARD_REF_PREFIX}${cardTxId}`;
}

/** Value of one source top-up as card-currency minor units. */
async function rechargeMinor(row, card) {
  const value = await rechargeValue(row, card);
  if (!value) return 0;
  return Math.round(value * (10 ** currencyInfo(walletCurrency(card)).decimals));
}

/** Card income row linked to a source top-up, or null. */
function linkedCardTopUp(source, cardRows) {
  const ref = String(source?.external_ref || '');
  if (ref.startsWith(MRT_TOPUP_CARD_REF_PREFIX)) {
    const id = ref.slice(MRT_TOPUP_CARD_REF_PREFIX.length);
    const row = cardRows.find((item) => item.id === id);
    if (row) return row;
  }
  // Deterministic ids make the backfill safe on more than one device.
  return cardRows.find((item) => item.id === `mrt_${source?.id}`
    || item.external_ref === `${MRT_TOPUP_SRC_REF_PREFIX}${source?.id}`) || null;
}

function cardTopUpBelongsToOther(row, sources, sourceId) {
  return sources.some((source) => source.id !== sourceId
    && (String(source.external_ref || '') === topUpCardRef(row.id)
      || row.id === `mrt_${source.id}`
      || String(row.external_ref || '') === `${MRT_TOPUP_SRC_REF_PREFIX}${source.id}`));
}

/**
 * Find the card income row for one source top-up: first the stored link, then
 * an unlinked card top-up with the same amount near the same time. This stops
 * a manual top-up and a scanned top-up for the same payment from both staying.
 */
function pickCardTopUpForSource(source, amountMinor, cardRows, sources, usedIds = new Set()) {
  if (!amountMinor) return null;
  const direct = linkedCardTopUp(source, cardRows);
  if (direct && !usedIds.has(direct.id)) return direct;
  const when = Number(source?.transaction_at) || 0;
  const matches = cardRows.filter((row) => !usedIds.has(row.id)
    && !cardTopUpBelongsToOther(row, sources, source.id)
    && Number(row.amount_minor) === amountMinor);
  const near = matches
    .map((row) => ({ row, gap: Math.abs((Number(row.transaction_at) || 0) - when) }))
    .filter((item) => item.gap <= MRT_TOPUP_MATCH_WINDOW_MS)
    .sort((a, b) => a.gap - b.gap);
  return near.length ? near[0].row : null;
}

/**
 * Make sure every source top-up has one card income row and one stored link.
 * Used by scans and by the one-time backfill for top-ups made before this
 * behaviour existed. New rows never touch the opening balance on a scan; the
 * balance adjustment at the end of the scan still makes the card match.
 */
async function reconcileMrtTopUpRows(card, { createMissing = false, adjustOpening = false } = {}) {
  const live = liveRows(await getAll('transactions'));
  const cardRows = live.filter((tx) => cardTopUpRow(tx, card.id));
  const sources = live.filter((tx) => sourceTopUpRow(tx, card.id))
    .sort((a, b) => (Number(a.transaction_at) || 0) - (Number(b.transaction_at) || 0));
  const usedIds = new Set();
  let createdCount = 0;
  let createdMinor = 0;
  for (const source of sources) {
    const amountMinor = await rechargeMinor(source, card);
    if (!amountMinor) continue;
    let row = pickCardTopUpForSource(source, amountMinor, cardRows, sources, usedIds);
    if (row) {
      usedIds.add(row.id);
    } else if (createMissing) {
      row = await putRow('transactions', {
        id: `mrt_${source.id}`,
        type: 'income',
        category_id: MRT_RECHARGE_CATEGORY,
        wallet_id: card.id,
        amount_minor: amountMinor,
        note: 'Metro top-up',
        transaction_at: Number(source.transaction_at) || Date.now(),
        is_pending: 0,
        external_ref: `${MRT_TOPUP_SRC_REF_PREFIX}${source.id}`,
      });
      cardRows.push(row);
      usedIds.add(row.id);
      createdCount += 1;
      createdMinor += amountMinor;
    } else {
      continue;
    }
    const linkedRef = topUpCardRef(row.id);
    const fresh = await getRow('transactions', source.id);
    if (fresh && !fresh.deleted_at && String(fresh.external_ref || '') !== linkedRef) {
      await putRow('transactions', { ...fresh, external_ref: linkedRef });
    }
  }
  if (adjustOpening && createdMinor > 0) {
    const freshCard = await getRow('wallets', card.id) || card;
    await putRow('wallets', {
      ...freshCard,
      opening_balance_minor: (Number(freshCard.opening_balance_minor) || 0) - createdMinor,
    });
  }
  return { created: createdCount, createdMinor };
}

/**
 * Move a manual top-up onto the MRT card as a card income row.
 * Pass null for a new row or for a deleted row. The source wallet expense
 * stays as it is; the card gets one linked income row instead.
 */
export async function syncMrtCard(before = null, after = null, cardOverride = null) {
  const card = cardOverride || await mrtCardWallet();
  if (!card) return null;
  const beforeMinor = await rechargeMinor(before, card);
  const afterMinor = await rechargeMinor(after, card);
  if (!beforeMinor && !afterMinor) return null;

  const live = liveRows(await getAll('transactions'));
  const cardRows = live.filter((tx) => cardTopUpRow(tx, card.id));
  const sources = live.filter((tx) => sourceTopUpRow(tx, card.id));
  let linked = afterMinor
    ? pickCardTopUpForSource(after, afterMinor, cardRows, sources)
    : pickCardTopUpForSource(before, beforeMinor, cardRows, sources);
  if (!linked && afterMinor && before && beforeMinor) {
    linked = pickCardTopUpForSource(before, beforeMinor, cardRows, sources);
  }

  // The source top-up was deleted or changed to another type/category/wallet.
  if (beforeMinor && !afterMinor) {
    if (linked) await softDeleteRow('transactions', linked.id);
    if (after) {
      const fresh = await getRow('transactions', after.id);
      if (fresh && !fresh.deleted_at && String(fresh.external_ref || '').startsWith(MRT_TOPUP_CARD_REF_PREFIX)) {
        await putRow('transactions', { ...fresh, external_ref: null });
      }
    }
    return null;
  }
  if (!afterMinor || !after) return null;

  const when = Number(after.transaction_at) || Date.now();
  if (!linked) {
    linked = await putRow('transactions', {
      id: `mrt_${after.id}`,
      type: 'income',
      category_id: MRT_RECHARGE_CATEGORY,
      wallet_id: card.id,
      amount_minor: afterMinor,
      note: 'Metro top-up',
      transaction_at: when,
      is_pending: 0,
      external_ref: `${MRT_TOPUP_SRC_REF_PREFIX}${after.id}`,
    });
  } else {
    const patch = {};
    if (Number(linked.amount_minor) !== afterMinor) patch.amount_minor = afterMinor;
    if ((Number(linked.transaction_at) || 0) !== when) patch.transaction_at = when;
    if (Object.keys(patch).length) linked = await putRow('transactions', { ...linked, ...patch });
  }
  const freshSource = await getRow('transactions', after.id) || after;
  const linkRef = topUpCardRef(linked.id);
  if (String(freshSource.external_ref || '') !== linkRef) {
    await putRow('transactions', { ...freshSource, external_ref: linkRef });
  }
  return linked;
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
 * One-time backfill: older top-ups only raised the card opening balance, so
 * they never appeared in Card Insights income. Create one linked card income
 * row for each old source top-up and lower the opening balance by the same
 * amount so the card balance does not change.
 */
export async function migrateMrtTopUpIncome() {
  const done = await getMeta('mrt_topup_income_v1', false);
  if (done) return 0;
  const card = await mrtCardWallet();
  if (!card) return 0;
  const result = await reconcileMrtTopUpRows(card, { createMissing: true, adjustOpening: true });
  await setMeta('mrt_topup_income_v1', true);
  return result.created;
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
      // A manual top-up is a card income row paired with its source wallet
      // expense. Keep it, and let the scan match its trip instead of adding a
      // second row for the same payment.
      if (manualCardTopUpRow(tx, wallet.id)) continue;
      await softDeleteRow('transactions', tx.id);
      replaced += 1;
    }
  }
  // Only live rows own a reference now; removed rows are deleted on sync
  // before the fresh scanned rows are inserted.
  const liveTransactions = liveRows(await getAll('transactions'));
  const knownRefs = new Set(liveTransactions.map((tx) => tx.external_ref).filter(Boolean));
  const manualTopUps = liveTransactions.filter((tx) => manualCardTopUpRow(tx, wallet.id));
  const usedManualTopUps = new Set();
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
    const isTopup = trip.type === 'topup';
    const amountMinor = Math.round(Math.max(0, Number(trip.amountBdt) || 0) * baseFactor());
    if (isTopup) {
      // The same payment may already be in the ledger from a manual top-up.
      const matched = manualTopUps
        .filter((row) => !usedManualTopUps.has(row.id) && Number(row.amount_minor) === amountMinor)
        .map((row) => ({ row, gap: Math.abs((Number(row.transaction_at) || 0) - tripTime) }))
        .filter((item) => item.gap <= MRT_TOPUP_MATCH_WINDOW_MS)
        .sort((a, b) => a.gap - b.gap)[0];
      if (matched) {
        usedManualTopUps.add(matched.row.id);
        skipped += 1;
        continue;
      }
    }
    knownRefs.add(ref);
    const from = getMrtStation(trip.fromStationId);
    const to = getMrtStation(trip.toStationId);
    const route = !isTopup && from && to ? `${from.en} → ${to.en}` : '';
    await putRow('transactions', {
      type: isTopup ? 'income' : 'expense',
      category_id: isTopup ? MRT_RECHARGE_CATEGORY : MRT_TRANSPORT_CATEGORY,
      wallet_id: wallet.id,
      amount_minor: amountMinor,
      note: isTopup ? 'Metro top-up' : (route || 'Metro ride'),
      transaction_at: tripTime,
      is_pending: 0,
      external_ref: ref,
    });
    imported += 1;
  }

  // Re-link manual top-ups after the scan replaced today's card rows. This
  // also creates a missing card row for any source top-up, without changing
  // the opening balance here: the balance step below sets the exact card value.
  await reconcileMrtTopUpRows(wallet, { createMissing: true, adjustOpening: false });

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
