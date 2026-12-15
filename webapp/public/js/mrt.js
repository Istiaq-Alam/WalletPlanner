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

export const MRT_CURRENCY = 'MRT';
export const MRT_RECHARGE_CATEGORY = 'cat_mrt_recharge';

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
export async function syncMrtCard(before = null, after = null) {
  const card = await mrtCardWallet();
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
