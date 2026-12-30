/**
 * Walletner client helpers: sanitized financial digest, local budget alerts
 * (zero AI), API calls and the guarded commit functions for confirmation
 * cards. All data comes from the local IndexedDB mirror; commits go through
 * putRow() so offline outbox sync and MRT card sync keep working.
 */

import {
  loadAll, walletBalances, walletMap, defaultWallet, budgetProgress, safeToSpend,
  transactionsBetween, totals, spendingByCategory, goalProgress, findOverallBudget,
} from './store.js';
import {
  putRow, softDeleteRow, getMeta, getActiveUserId,
} from './db-offline.js';
import { request } from './api.js';
import {
  fmtMoney, fmtWalletMoney, parseAmountToMinor, currencyInfo, walletCurrency,
  currentMonth, monthBounds, todayInputValue, inputValueToMs,
} from './ui.js';
import { t, currentLanguage, translateCategoryName, translateWalletName } from './i18n.js';
import { syncMrtCard } from './mrt.js';

const MAX_HISTORY_TURNS = 6;

/** Walletner is included in WalletPremium Bundle (and admin free-premium). */
export function walletnerAccess(entitlements) {
  const ent = entitlements && typeof entitlements === 'object' ? entitlements : null;
  const active = Boolean(ent
    && ['active', 'grace'].includes(String(ent.status || ''))
    && ent.features
    && ent.features.walletner_ai === true);
  return {
    allowed: active,
    freePremium: Boolean(ent && ent.free_premium === true),
    planCode: ent?.plan_code || 'free',
    status: ent?.status || 'free',
  };
}

export async function getWalletnerAccess() {
  const entitlements = await getMeta('entitlements', null);
  return { ...walletnerAccess(entitlements), entitlements };
}

function roundMajor(minor, currency) {
  const decimals = currencyInfo(currency).decimals;
  return Math.round(((Number(minor) || 0) / (10 ** decimals)) * 100) / 100;
}

function localMonthKey(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function fallbackHash(text) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a ^= code;
    a = Math.imul(a, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

async function sha256Hex(text) {
  try {
    if (globalThis.crypto?.subtle) {
      const bytes = new TextEncoder().encode(text);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* insecure context: use deterministic fallback */ }
  return fallbackHash(text);
}

/**
 * Build the lightweight financial digest sent to Walletner. It contains no
 * email, user name, raw transaction notes or card numbers. Transactions are
 * capped and amounts are in major units with explicit currency codes.
 */
export async function buildWalletnerContext(data = null, monthKey = null) {
  const store = data || await loadAll();
  const settings = store.settings;
  const baseCurrency = settings.currency || 'BDT';
  const now = new Date();
  const requestedMonth = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(monthKey || ''));
  const year = requestedMonth ? Number(requestedMonth[1]) : now.getFullYear();
  const month = requestedMonth ? Number(requestedMonth[2]) : now.getMonth() + 1;
  const { start, end } = monthBounds(year, month);
  const walletsById = walletMap(store);
  const categoriesById = new Map(store.categories.map((category) => [category.id, category]));
  const buckets = walletBalances(store);
  const bucketByWallet = new Map(buckets.filter((row) => row.wallet.id).map((row) => [row.wallet.id, row]));
  const monthRows = transactionsBetween(store.transactions, start, end);
  const monthStats = totals(monthRows, walletsById, { scope: 'main' });
  const safe = safeToSpend(store, year, month, now);
  const progress = budgetProgress(store, year, month);
  const split = spendingByCategory(store, start, end);
  const goals = goalProgress(store);
  const totalBalanceMinor = buckets
    .filter((row) => row.wallet.id && row.inBaseCurrency && !row.isCard)
    .reduce((sum, row) => sum + row.balance, 0);

  const wallets = buckets
    .filter((row) => row.wallet.id)
    .map((row) => ({
      id: row.wallet.id,
      name: row.wallet.name,
      type: row.wallet.type || 'cash',
      currency: row.currency,
      balanceMajor: roundMajor(row.balance, row.currency),
      isDefault: Boolean(row.wallet.is_default),
    }));

  const categories = store.categories.slice(0, 100).map((category) => ({
    id: category.id,
    name: category.name,
    type: String(category.type || '').toLowerCase() === 'income' ? 'income' : 'expense',
  }));

  const recentTransactions = monthRows
    .slice()
    .sort((a, b) => (Number(b.transaction_at) || 0) - (Number(a.transaction_at) || 0))
    .slice(0, 10)
    .map((tx) => {
      const wallet = walletsById.get(tx.wallet_id);
      const currency = wallet ? walletCurrency(wallet) : baseCurrency;
      const category = categoriesById.get(tx.category_id);
      return {
        type: tx.type === 'income' ? 'income' : 'expense',
        amountMajor: roundMajor(tx.amount_minor, currency),
        currency,
        category: category?.name || 'Uncategorised',
        wallet: wallet?.name || '',
        date: todayInputValue(tx.transaction_at),
      };
    });

  const budgetSummary = {
    overallCap: progress.overall ? roundMajor(progress.overall.amount, baseCurrency) : null,
    overallSpent: progress.overall ? roundMajor(progress.overall.spent, baseCurrency) : roundMajor(progress.spent, baseCurrency),
    overallRemaining: progress.overall ? roundMajor(progress.overall.remaining, baseCurrency) : null,
    overallPercent: progress.overall ? Math.round(progress.overall.percent) : null,
    repeatsEveryMonth: Boolean(progress.overall?.repeats),
    categories: progress.categories.slice(0, 10).map((row) => ({
      name: row.category?.name || 'Uncategorised',
      capMajor: roundMajor(row.amount, baseCurrency),
      spentMajor: roundMajor(row.spent, baseCurrency),
      remainingMajor: roundMajor(row.remaining, baseCurrency),
      percent: Math.round(row.percent),
      over: Boolean(row.over),
    })),
  };

  const summary = {
    totalBalance: roundMajor(totalBalanceMinor, baseCurrency),
    safeToSpendDaily: roundMajor(safe.daily, baseCurrency),
    safeToSpendRemaining: roundMajor(safe.remaining, baseCurrency),
    daysLeftInMonth: safe.daysLeft,
    monthIncome: roundMajor(monthStats.income, baseCurrency),
    monthExpense: roundMajor(monthStats.expense, baseCurrency),
    monthSaved: roundMajor(monthStats.income - monthStats.expense, baseCurrency),
    monthlyIncomeTarget: roundMajor(settings.monthly_income_minor, baseCurrency),
    monthlySavingsTarget: roundMajor(settings.monthly_savings_target_minor, baseCurrency),
    budget: budgetSummary,
    topCategories: split.slice(0, 6).map((row) => ({
      name: row.category?.name || 'Uncategorised',
      spentMajor: roundMajor(row.value, baseCurrency),
      percent: monthStats.expense > 0 ? Math.round((row.value / monthStats.expense) * 100) : 0,
    })),
    goals: goals.slice(0, 6).map((row) => ({
      name: row.goal.name,
      savedMajor: roundMajor(row.saved, baseCurrency),
      targetMajor: roundMajor(row.target, baseCurrency),
      percent: Math.round(row.ratio * 100),
      done: row.done,
    })),
    recurringCount: (store.recurring || []).length,
    recentTransactions,
  };

  const context = {
    monthKey: localMonthKey(year, month),
    today: todayInputValue(now.getTime()),
    currency: baseCurrency,
    summary,
    wallets,
    categories,
    dataHash: '',
  };
  context.dataHash = await sha256Hex(JSON.stringify({
    monthKey: context.monthKey,
    today: context.today,
    currency: context.currency,
    summary,
    wallets,
    categories,
  }));
  return context;
}

/**
 * Local, zero-cost Budget Alerts. Shared by the Insights Walletner card and
 * the Walletner screen so free users always keep local alerts.
 */
export function buildLocalBudgetAlerts(input, monthKey = null) {
  let progress = input;
  if (!progress || !('overall' in progress) || !Array.isArray(progress.categories)) {
    if (progress && progress.settings) {
      const requested = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(monthKey || ''));
      const fallback = currentMonth();
      const year = requested ? Number(requested[1]) : fallback.year;
      const month = requested ? Number(requested[2]) : fallback.month;
      progress = budgetProgress(progress, year, month);
    } else {
      progress = { overall: null, categories: [] };
    }
  }
  const out = [];
  const overall = progress?.overall;
  if (overall) {
    const percent = Math.round(overall.percent);
    const value = t('analytics.budgetSpentOf', { spent: fmtMoney(overall.spent), cap: fmtMoney(overall.amount) });
    if (overall.over) {
      out.push({
        tone: 'over',
        title: t('analytics.overallOver'),
        detail: t('analytics.overallOverDetail', { amount: fmtMoney(-overall.remaining), cap: fmtMoney(overall.amount) }),
        value,
      });
    } else if (percent >= 85) {
      out.push({
        tone: 'warn',
        title: t('analytics.overallNear'),
        detail: t('analytics.overallNearDetail', { percent, amount: fmtMoney(Math.max(overall.remaining, 0)) }),
        value,
      });
    } else {
      out.push({
        tone: 'ok',
        title: t('analytics.overallOk'),
        detail: t('analytics.overallOkDetail', { percent, amount: fmtMoney(Math.max(overall.remaining, 0)) }),
        value,
      });
    }
  } else {
    out.push({ tone: 'info', title: t('analytics.noBudgetSet'), detail: t('analytics.noBudgetSetDetail'), value: '' });
  }

  const rows = progress?.categories || [];
  const over = rows.filter((row) => row.over);
  const near = rows.filter((row) => !row.over && row.percent >= 85);
  for (const row of [...over, ...near].slice(0, 4)) {
    const name = translateCategoryName(row.category);
    const value = t('analytics.budgetSpentOf', { spent: fmtMoney(row.spent), cap: fmtMoney(row.amount) });
    if (row.over) {
      out.push({
        tone: 'over',
        title: t('analytics.categoryOver', { name }),
        detail: t('analytics.categoryOverDetail', { amount: fmtMoney(-row.remaining), cap: fmtMoney(row.amount) }),
        value,
      });
    } else {
      out.push({
        tone: 'warn',
        title: t('analytics.categoryNear', { name }),
        detail: t('analytics.categoryNearDetail', { percent: Math.round(row.percent), amount: fmtMoney(Math.max(row.remaining, 0)) }),
        value,
      });
    }
  }
  if (rows.length && !over.length && !near.length) {
    out.push({
      tone: 'ok',
      title: t('analytics.categoryOk'),
      detail: t('analytics.categoryOkDetail', { count: rows.length }),
      value: '',
    });
  }
  return out;
}

/** Recent chat history for the model, newest last, capped to six turns. */
export function walletnerHistory(messages = []) {
  return messages
    .filter((message) => (message.role === 'user' || message.role === 'assistant') && message.text)
    .slice(-MAX_HISTORY_TURNS)
    .map((message) => ({ role: message.role, content: String(message.text).slice(0, 500) }));
}

const QUOTA_CACHE_KEY = 'wp_walletner_quota';

function cacheWalletnerQuota(quota) {
  if (!quota || typeof quota !== 'object') return;
  try { localStorage.setItem(QUOTA_CACHE_KEY, JSON.stringify(quota)); } catch { /* storage blocked */ }
}

export function getCachedWalletnerQuota() {
  try {
    const raw = localStorage.getItem(QUOTA_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function sendWalletnerMessage({ message, history = [], context = null, lang = currentLanguage() } = {}) {
  const ctx = context || await buildWalletnerContext();
  const response = await request('/api/walletner/chat', {
    method: 'POST',
    body: { message, lang, history, context: ctx },
    timeout: 30_000,
  });
  const data = response?.data || {};
  if (data.quota) cacheWalletnerQuota(data.quota);
  return data;
}

export async function fetchWalletnerQuota() {
  try {
    const response = await request('/api/walletner/quota', { timeout: 10_000 });
    const quota = response?.data || null;
    if (quota) cacheWalletnerQuota(quota);
    return quota;
  } catch (error) {
    const cached = getCachedWalletnerQuota();
    if (cached) return cached;
    throw error;
  }
}

export async function fetchWalletnerAlertBrief({ monthKey, alerts, context, lang = currentLanguage() } = {}) {
  const ctx = context || await buildWalletnerContext();
  const response = await request('/api/walletner/alert-brief', {
    method: 'POST',
    body: {
      monthKey: monthKey || ctx.monthKey,
      lang,
      dataHash: ctx.dataHash,
      alerts: Array.isArray(alerts) ? alerts : [],
      context: ctx,
    },
    timeout: 30_000,
  });
  const data = response?.data || {};
  if (data.quota) cacheWalletnerQuota(data.quota);
  return data;
}

function proposalDateMs(date) {
  const key = String(date || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
    // A date-only entry for today must keep the current clock time so it sorts
    // at the top of Recent transactions and Activity, not at noon below older
    // afternoon entries.
    if (key === todayInputValue(Date.now())) return Date.now();
    const [year, month, day] = key.split('-').map(Number);
    const parsed = new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function resolveCategoryForEntry(entry, categories) {
  const wanted = entry.type === 'income' ? 'income' : 'expense';
  const ofType = categories.filter((category) => String(category.type || '').toLowerCase() === wanted);
  const direct = entry.categoryId
    ? categories.find((category) => category.id === entry.categoryId)
    : null;
  if (direct) return direct;
  return ofType.find((category) => category.id === (wanted === 'income' ? 'cat_salary' : 'cat_food'))
    || ofType[0]
    || null;
}

function walletnerError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

/**
 * Confirm and save a transaction proposal. Validates every entry (including
 * a running wallet balance guard for expenses) before writing anything, then
 * saves through putRow('transactions') and syncMrtCard. Rolls back this
 * batch if a write fails mid-way. Caller dispatches wp:changed after updating
 * the proposal message.
 */
export async function commitProposedTransactions(proposal, data = null) {
  const entries = Array.isArray(proposal?.entries) ? proposal.entries : [];
  if (!entries.length) throw walletnerError('empty_proposal', t('walletner.nothingToSave'));
  const activeUser = getActiveUserId();
  const ensureActive = () => {
    if (activeUser && getActiveUserId() !== activeUser) {
      throw walletnerError('account_changed', t('walletner.errorGeneric'));
    }
  };
  ensureActive();
  const store = data || await loadAll();
  ensureActive();
  const walletsById = walletMap(store);
  const balances = new Map(walletBalances(store).map((bucket) => [bucket.wallet.id, bucket.balance]));
  const prepared = [];

  for (const entry of entries) {
    const type = entry?.type === 'income' ? 'income' : entry?.type === 'expense' ? 'expense' : null;
    if (!type) throw walletnerError('invalid_entry', t('walletner.invalidEntry'));
    const wallet = walletsById.get(entry.walletId) || defaultWallet(store);
    if (!wallet) throw walletnerError('no_wallet', t('walletner.noWallet'));
    const currency = walletCurrency(wallet);
    const minor = parseAmountToMinor(String(entry.amount ?? ''), currency);
    if (!minor || minor <= 0) throw walletnerError('invalid_amount', t('walletner.invalidAmount'));
    if (type === 'expense') {
      const available = Number(balances.get(wallet.id) || 0);
      if (minor > available) {
        throw walletnerError('not_enough_balance', t('walletner.notEnoughBalance', {
          wallet: translateWalletName(wallet),
          balance: fmtWalletMoney(available, currency),
        }), {
          walletId: wallet.id,
          walletName: translateWalletName(wallet),
          availableMinor: available,
          currency,
        });
      }
      balances.set(wallet.id, available - minor);
    } else {
      balances.set(wallet.id, Number(balances.get(wallet.id) || 0) + minor);
    }
    const category = resolveCategoryForEntry({ ...entry, type }, store.categories);
    prepared.push({
      type,
      category_id: category ? category.id : null,
      wallet_id: wallet.id,
      amount_minor: minor,
      note: String(entry.note || '').trim().slice(0, 120) || null,
      receipt_key: null,
      transaction_at: proposalDateMs(entry.date),
      is_pending: 0,
    });
  }

  const saved = [];
  try {
    for (const row of prepared) {
      ensureActive();
      const created = await putRow('transactions', row);
      await syncMrtCard(null, created);
      saved.push(created);
    }
  } catch (error) {
    for (const row of saved) {
      try {
        await softDeleteRow('transactions', row.id);
        await syncMrtCard(row, null);
      } catch { /* keep the original error */ }
    }
    throw error;
  }
  return saved;
}

/**
 * Apply a budget proposal: overall cap on budgets (updating an existing row)
 * and category caps on budget_details. Returns what was saved.
 */
export async function commitProposedBudgets(proposal, data = null) {
  const activeUser = getActiveUserId();
  const ensureActive = () => {
    if (activeUser && getActiveUserId() !== activeUser) {
      throw walletnerError('account_changed', t('walletner.errorGeneric'));
    }
  };
  ensureActive();
  const store = data || await loadAll();
  ensureActive();
  const now = currentMonth();
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(proposal?.month || ''));
  const year = match ? Number(match[1]) : now.year;
  const month = match ? Number(match[2]) : now.month;
  const currency = store.settings.currency;
  const overallCap = Number(proposal?.overallCap);
  const shouldSaveOverall = Number.isFinite(overallCap) && overallCap > 0;
  const categoryCaps = Array.isArray(proposal?.categoryCaps) ? proposal.categoryCaps : [];
  if (!shouldSaveOverall && !categoryCaps.length) {
    throw walletnerError('empty_proposal', t('walletner.nothingToSave'));
  }

  const categoryById = new Map(store.categories.map((category) => [category.id, category]));
  const preparedCaps = [];
  for (const cap of categoryCaps) {
    const category = categoryById.get(cap?.categoryId);
    if (!category || String(category.type || '').toLowerCase() === 'income') continue;
    const minor = parseAmountToMinor(String(cap?.amount ?? ''), currency);
    if (!minor || minor <= 0) continue;
    preparedCaps.push({ categoryId: category.id, amount_minor: minor });
  }
  const overallMinor = shouldSaveOverall ? parseAmountToMinor(String(overallCap), currency) : 0;
  if ((shouldSaveOverall && (!overallMinor || overallMinor <= 0)) || (!overallMinor && !preparedCaps.length)) {
    throw walletnerError('invalid_amount', t('walletner.invalidAmount'));
  }

  ensureActive();
  let overallSaved = false;
  if (overallMinor > 0) {
    const existing = store.budgets.find((row) => row.year === year && row.month === month)
      || findOverallBudget(store, year, month);
    await putRow('budgets', {
      ...(existing || {}),
      amount_minor: overallMinor,
      month,
      year,
      is_every_month: proposal?.isEveryMonth ? 1 : 0,
    });
    overallSaved = true;
  }

  for (const cap of preparedCaps) {
    const existing = store.budgetDetails.find((detail) => (
      detail.category_id === cap.categoryId && detail.year === year && detail.month === month
    ));
    await putRow('budget_details', {
      ...(existing || {}),
      category_id: cap.categoryId,
      amount_minor: cap.amount_minor,
      month,
      year,
    });
  }
  return { overallSaved, categoriesSaved: preparedCaps.length, year, month };
}

