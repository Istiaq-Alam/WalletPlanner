/**
 * Read models shared by the views.
 *
 * Everything here runs against the local IndexedDB mirror, so it needs no
 * network. Money stays in integer minor units until formatting.
 */

import { getAll, getSettings } from './db-offline.js';
import { monthBounds, sumBy, walletCurrency } from './ui.js';
import { isMetroWallet, migrateLegacyMrtWallets, migrateMrtTopUpIncome } from './mrt.js';

export function live(rows) {
  return (rows || []).filter((row) => !row.deleted_at);
}

export async function loadAll() {
  // Old builds kept Metro cards in a separate MRT currency; convert first.
  await migrateLegacyMrtWallets();
  // Old top-ups only raised the card opening balance; give each one a card
  // income row once so Card Insights shows it.
  await migrateMrtTopUpIncome();
  const [categories, wallets, transactions, transfers, budgets, budgetDetails, recurring, goals, goalDetails] = await Promise.all([
    getAll('categories'),
    getAll('wallets'),
    getAll('transactions'),
    getAll('transfers'),
    getAll('budgets'),
    getAll('budget_details'),
    getAll('recurring_transactions'),
    getAll('goals'),
    getAll('goal_details'),
  ]);
  return {
    categories: live(categories).sort((a, b) => a.name.localeCompare(b.name)),
    wallets: live(wallets).sort((a, b) => (b.is_default - a.is_default) || a.name.localeCompare(b.name)),
    transactions: live(transactions),
    transfers: live(transfers),
    budgets: live(budgets),
    budgetDetails: live(budgetDetails),
    recurring: live(recurring),
    goals: live(goals).sort((a, b) => a.name.localeCompare(b.name)),
    goalDetails: live(goalDetails),
    settings: getSettings(),
  };
}

/** Saved amount per goal, from contributions minus withdrawals. */
export function goalProgress(data) {
  const saved = new Map();
  for (const entry of data.goalDetails) {
    const sign = entry.type === 'withdrawal' ? -1 : 1;
    saved.set(entry.goal_id, (saved.get(entry.goal_id) || 0) + sign * (Number(entry.amount_minor) || 0));
  }
  return data.goals.map((goal) => {
    const target = Number(goal.target_amount_minor) || 0;
    const current = Math.max(0, saved.get(goal.id) || 0);
    const ratio = target > 0 ? Math.min(1, current / target) : 0;
    return { goal, saved: current, target, ratio, done: ratio >= 1 };
  });
}

export function categoryMap(data) {
  return new Map(data.categories.map((category) => [category.id, category]));
}

export function walletMap(data) {
  return new Map(data.wallets.map((wallet) => [wallet.id, wallet]));
}

export function defaultWallet(data) {
  return data.wallets.find((wallet) => wallet.is_default) || data.wallets[0] || null;
}

export function transactionsBetween(transactions, start, end) {
  return transactions.filter((tx) => tx.transaction_at >= start && tx.transaction_at <= end);
}

/**
 * Currency of the wallet that paid for an entry. A row stores no currency, so
 * it always shows the currency of its wallet. Rows without a wallet use the
 * base currency.
 */
export function transactionCurrency(tx, walletById = null, base = null) {
  const wallet = tx && walletById ? walletById.get(tx.wallet_id) : null;
  return wallet ? walletCurrency(wallet) : (base || getSettings().currency);
}

/** True when the entry is money in the base currency, so sums can include it. */
export function inBaseCurrency(tx, walletById, base = null) {
  return transactionCurrency(tx, walletById, base) === (base || getSettings().currency);
}

/** True for a Metro card or any wallet of type card. Cards stay apart from the main balance. */
export function isCardWallet(wallet) {
  return Boolean(wallet && (isMetroWallet(wallet) || String(wallet.type || '').toLowerCase() === 'card'));
}

/** True when the entry belongs to a card wallet. */
export function isCardTransaction(tx, walletById) {
  if (!tx) return false;
  const wallet = walletById?.get ? walletById.get(tx.wallet_id) : null;
  if (wallet) return isCardWallet(wallet);
  // Old Metro card rows can outlive their wallet row. They still belong to
  // the card ledger, so they never change the main balance or main trend.
  if (String(tx.external_ref || '').startsWith('mrt:')) return true;
  return tx.category_id === 'cat_mrt_recharge';
}

/**
 * Income and expense sums. Only base-currency entries count: minor units of
 * two different currencies cannot be added. `walletById` is a Map of wallets.
 * `scope` picks the main ledger, the Metro card ledger or both.
 */
export function totals(transactions, walletById = null, { scope = 'all' } = {}) {
  const base = getSettings().currency;
  const hasWalletMap = Boolean(walletById && typeof walletById.get === 'function');
  const rows = (transactions || []).filter((tx) => {
    if (!inBaseCurrency(tx, walletById, base)) return false;
    if (scope === 'main') return (!hasWalletMap || Boolean(walletById.get(tx.wallet_id))) && !isCardTransaction(tx, walletById);
    if (scope === 'cards') return isCardTransaction(tx, walletById);
    return true;
  });
  return {
    income: sumBy(rows.filter((tx) => tx.type === 'income'), (tx) => tx.amount_minor),
    expense: sumBy(rows.filter((tx) => tx.type === 'expense'), (tx) => tx.amount_minor),
    count: rows.length,
  };
}

/** Balance = opening + income - expense + transfer/goal adjustments, per wallet. */
export function walletBalances(data) {
  const base = data.settings.currency;
  const byWallet = new Map(data.wallets.map((wallet) => [wallet.id, {
    wallet,
    currency: walletCurrency(wallet),
    isMetro: isMetroWallet(wallet),
    isCard: isCardWallet(wallet),
    opening: Number(wallet.opening_balance_minor) || 0,
    income: 0,
    expense: 0,
    adjustment: 0,
  }]));
  const unassigned = { wallet: { id: '', name: 'No wallet', color_hex: 'var(--text-tertiary)' }, currency: base, isMetro: false, isCard: false, opening: 0, income: 0, expense: 0, adjustment: 0 };
  for (const tx of data.transactions || []) {
    const bucket = byWallet.get(tx.wallet_id) || unassigned;
    if (tx.type === 'income') bucket.income += Number(tx.amount_minor) || 0;
    else bucket.expense += Number(tx.amount_minor) || 0;
  }
  for (const transfer of data.transfers || []) {
    const amount = Number(transfer.amount_minor) || 0;
    const fee = Number(transfer.fee_minor) || 0;
    const from = byWallet.get(transfer.from_wallet_id);
    const to = byWallet.get(transfer.to_wallet_id);
    if (from) from.adjustment -= amount + fee;
    if (to) to.adjustment += amount;
  }
  for (const entry of data.goalDetails || []) {
    if (!entry.wallet_id) continue;
    const bucket = byWallet.get(entry.wallet_id);
    if (!bucket) continue;
    const amount = Number(entry.amount_minor) || 0;
    if (entry.type === 'withdrawal') bucket.adjustment += amount;
    else bucket.adjustment -= amount;
  }
  const rows = [...byWallet.values()];
  if (unassigned.income || unassigned.expense) rows.push(unassigned);
  return rows.map((row) => ({
    ...row,
    net: row.income - row.expense + row.adjustment,
    balance: row.opening + row.income - row.expense + row.adjustment,
    inBaseCurrency: row.currency === base,
  }));
}

/** Transactions and wallet transfers in one list, newest first. */
export function activityRows(data) {
  return [
    ...(data.transactions || []).map((tx) => ({ ...tx, kind: 'transaction' })),
    ...(data.transfers || []).map((tr) => ({
      ...tr,
      kind: 'transfer',
      type: 'transfer',
      transaction_at: Number(tr.transfer_at) || Number(tr.created_at) || 0,
    })),
  ].sort((a, b) => b.transaction_at - a.transaction_at);
}

/** Total sums base-currency wallets except the separate card wallets. */
export function totalBalance(data) {
  return walletBalances(data)
    .filter((row) => row.wallet.id && row.inBaseCurrency && !row.isCard)
    .reduce((sum, row) => sum + row.balance, 0);
}

export function findOverallBudget(data, year, month) {
  return data.budgets.find((b) => b.year === year && b.month === month)
    || data.budgets.find((b) => b.is_every_month)
    || null;
}

export function categoryBudget(data, categoryId, year, month) {
  return data.budgetDetails.find((detail) => detail.category_id === categoryId && detail.year === year && detail.month === month) || null;
}

/**
 * Budget progress for one month.
 * Category caps come from budget_details (exact month only); the overall cap
 * comes from budgets and may repeat every month.
 */
export function budgetProgress(data, year, month) {
  const { start, end } = monthBounds(year, month);
  const wallets = walletMap(data);
  const monthTx = transactionsBetween(data.transactions, start, end)
    .filter((tx) => tx.type === 'expense' && wallets.get(tx.wallet_id)
      && inBaseCurrency(tx, wallets) && !isCardTransaction(tx, wallets));
  const categorySpent = new Map();
  for (const tx of monthTx) {
    categorySpent.set(tx.category_id, (categorySpent.get(tx.category_id) || 0) + (Number(tx.amount_minor) || 0));
  }
  const categories = categoryMap(data);
  const rows = data.budgetDetails
    .filter((detail) => detail.year === year && detail.month === month)
    .map((detail) => {
      const amount = Number(detail.amount_minor) || 0;
      const spent = categorySpent.get(detail.category_id) || 0;
      return {
        detail,
        category: categories.get(detail.category_id) || { id: detail.category_id, name: 'Uncategorised', color_hex: '#7b857f', icon_key: 'tag' },
        amount,
        spent,
        remaining: amount - spent,
        percent: amount > 0 ? Math.min((spent / amount) * 100, 999) : 0,
        over: spent > amount,
      };
    })
    .sort((a, b) => b.percent - a.percent);

  const overallRow = findOverallBudget(data, year, month);
  const spent = sumBy(monthTx, (tx) => tx.amount_minor);
  const overall = overallRow ? {
    row: overallRow,
    amount: Number(overallRow.amount_minor) || 0,
    spent,
    remaining: (Number(overallRow.amount_minor) || 0) - spent,
    percent: overallRow.amount_minor > 0 ? Math.min((spent / overallRow.amount_minor) * 100, 999) : 0,
    over: spent > Number(overallRow.amount_minor),
    repeats: Boolean(overallRow.is_every_month),
  } : null;

  return { overall, categories: rows, spent, spentByCategory: categorySpent, totalCaps: sumBy(rows, (d) => d.amount) };
}

/**
 * Safe to spend: the money that is really left, spread over the days that are
 * left. The base is the wallet balance, because that is the money that can
 * leave the wallet. A month budget acts as a cap, and the expected income in
 * settings is the fallback when no wallet holds money yet.
 */
export function safeToSpend(data, year, month, now = new Date()) {
  const { start, end } = monthBounds(year, month);
  const monthTx = transactionsBetween(data.transactions, start, end);
  const stats = totals(monthTx, walletMap(data), { scope: 'main' });
  const budget = findingPlan(data, year, month);
  const monthlyIncome = Number(data.settings.monthly_income_minor) || 0;
  const balance = totalBalance(data);

  // Real money first. Income only counts when no wallet holds money.
  let money = balance;
  let planSource = 'balance';
  if (money <= 0) {
    money = monthlyIncome || stats.income;
    planSource = monthlyIncome ? 'income' : stats.income ? 'actual' : 'none';
  }
  // A month budget is a promise to spend at most that much, so it caps the figure.
  if (budget > 0) {
    const capLeft = budget - stats.expense;
    if (capLeft < money) {
      money = capLeft;
      planSource = 'budget';
    }
  }

  const remaining = money;
  const isCurrentMonth = now.getFullYear() === year && now.getMonth() + 1 === month;
  const daysInMonth = new Date(year, month, 0).getDate();
  const daysLeft = isCurrentMonth ? Math.max(daysInMonth - now.getDate() + 1, 1) : daysInMonth;
  // The bar shows how much of the available money this month already used.
  const plan = stats.expense + Math.max(remaining, 0);
  return {
    plan,
    planSource,
    balance,
    spent: stats.expense,
    income: stats.income,
    remaining,
    daysLeft,
    daily: remaining > 0 ? Math.floor(remaining / daysLeft) : 0,
    over: remaining < 0,
    percent: plan > 0 ? Math.min((stats.expense / plan) * 100, 100) : 0,
    end,
  };
}

function findingPlan(data, year, month) {
  const overall = findOverallBudget(data, year, month);
  return overall ? Number(overall.amount_minor) || 0 : 0;
}

/** Category spending for a date range, largest first. */
export function spendingByCategory(data, start, end) {
  const categories = categoryMap(data);
  const wallets = walletMap(data);
  const expenses = transactionsBetween(data.transactions, start, end)
    .filter((tx) => tx.type === 'expense' && wallets.get(tx.wallet_id)
      && inBaseCurrency(tx, wallets) && !isCardTransaction(tx, wallets));
  const map = new Map();
  for (const tx of expenses) {
    const entry = map.get(tx.category_id) || { categoryId: tx.category_id, value: 0 };
    entry.value += Number(tx.amount_minor) || 0;
    map.set(tx.category_id, entry);
  }
  return [...map.values()]
    .map((entry) => ({
      ...entry,
      category: categories.get(entry.categoryId) || { name: 'Uncategorised', color_hex: '#7b857f', icon_key: 'tag' },
    }))
    .sort((a, b) => b.value - a.value);
}

/** The last `count` months, oldest first, with income and expense totals. */
export function monthlySeries(transactions, count, now = new Date()) {
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const { start, end } = monthBounds(year, month);
    const stats = totals(transactionsBetween(transactions, start, end));
    out.push({ year, month, label: date.toLocaleString('en', { month: 'short' }), ...stats });
  }
  return out;
}
