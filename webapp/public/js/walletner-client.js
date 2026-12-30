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
  putRow, softDeleteRow, getMeta, getActiveUserId, getAll, saveSettings,
} from './db-offline.js';
import { request } from './api.js';
import {
  fmtMoney, fmtWalletMoney, parseAmountToMinor, currencyInfo, walletCurrency,
  currentMonth, monthBounds, todayInputValue, inputValueToMs, WALLET_TYPES,
} from './ui.js';
import { t, currentLanguage, translateCategoryName, translateWalletName } from './i18n.js';
import { syncMrtCard } from './mrt.js';
import { processAutomations } from './automation.js';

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

  const txList = store.transactions
    .slice()
    .sort((a, b) => (Number(b.transaction_at) || 0) - (Number(a.transaction_at) || 0))
    .map((tx) => {
      const wallet = walletsById.get(tx.wallet_id);
      const currency = wallet ? walletCurrency(wallet) : baseCurrency;
      const category = categoriesById.get(tx.category_id);
      return {
        sourceId: tx.id,
        type: tx.type === 'income' ? 'income' : 'expense',
        amountMajor: roundMajor(tx.amount_minor, currency),
        currency,
        categoryId: tx.category_id || '',
        category: category?.name || 'Uncategorised',
        walletId: tx.wallet_id || '',
        wallet: wallet?.name || '',
        date: todayInputValue(tx.transaction_at),
        note: String(tx.note || '').slice(0, 80),
        addedByWalletner: String(tx.external_ref || '').startsWith('wn:'),
      };
    });
  const recentTransactions = txList.slice(0, 10);
  const transactions = txList.slice(0, 40);
  const goalRows = goals.slice(0, 30).map((row) => ({
    id: row.goal.id,
    name: row.goal.name,
    targetMajor: roundMajor(row.target, baseCurrency),
    savedMajor: roundMajor(row.saved, baseCurrency),
    currency: baseCurrency,
  }));
  const recurringRows = (store.recurring || []).slice(0, 30).map((row) => ({
    id: row.id,
    note: String(row.note || '').slice(0, 80),
    type: row.type === 'income' ? 'income' : 'expense',
    amountMajor: roundMajor(row.amount_minor, baseCurrency),
    repeatType: row.repeat_type || 'monthly',
  }));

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
    transactions,
    goals: goalRows,
    recurring: recurringRows,
    dataHash: '',
  };
  context.dataHash = await sha256Hex(JSON.stringify({
    monthKey: context.monthKey,
    today: context.today,
    currency: context.currency,
    summary,
    wallets,
    categories,
    transactions,
    goals: goalRows,
    recurring: recurringRows,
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
      external_ref: proposal?.id ? `wn:${proposal.id}:${prepared.length}` : null,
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
/**
 * Confirm and remove saved transactions (for example an entry Walletner added
 * earlier). Validates that every row still exists before deleting any, then
 * soft-deletes through the normal outbox and MRT reconciliation.
 */
export async function commitProposedDeletes(proposal, data = null) {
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
  const byId = new Map(store.transactions.map((tx) => [tx.id, tx]));
  const rows = [];
  for (const entry of entries) {
    const id = String(entry?.id || '');
    const row = byId.get(id);
    if (row) rows.push(row);
  }
  if (!rows.length) throw walletnerError('not_found', t('walletner.notFound'));
  const removed = [];
  try {
    for (const row of rows) {
      ensureActive();
      const deleted = await softDeleteRow('transactions', row.id);
      await syncMrtCard(row, null);
      removed.push(deleted || row);
    }
  } catch (error) {
    for (const row of removed) {
      try {
        await putRow('transactions', { ...row, deleted_at: null });
        await syncMrtCard(null, row);
      } catch { /* keep the original error */ }
    }
    throw error;
  }
  return removed;
}

/**
 * Apply confirmed app actions (wallet, category, goal, transfer, recurring,
 * settings). Every action is validated before the first write; if a later
 * write fails, earlier writes are rolled back.
 */
export async function commitProposedActions(proposal, data = null) {
  const actions = Array.isArray(proposal?.actions) ? proposal.actions : [];
  if (!actions.length) throw walletnerError('empty_proposal', t('walletner.nothingToSave'));
  const activeUser = getActiveUserId();
  const ensureActive = () => {
    if (activeUser && getActiveUserId() !== activeUser) {
      throw walletnerError('account_changed', t('walletner.errorGeneric'));
    }
  };
  ensureActive();
  const store = data || await loadAll();
  ensureActive();
  const baseCurrency = store.settings.currency || 'BDT';
  const walletsById = walletMap(store);
  const categoriesById = new Map(store.categories.map((category) => [category.id, category]));
  const goalsById = new Map(store.goals.map((goal) => [goal.id, goal]));
  const balances = new Map(walletBalances(store).map((bucket) => [bucket.wallet.id, bucket.balance]));
  const prepared = [];
  const validWalletTypes = new Set(WALLET_TYPES.map((item) => item.id));

  const parsePositive = (value, currency) => {
    const minor = parseAmountToMinor(String(value ?? ''), currency);
    if (!minor || minor <= 0) throw walletnerError('invalid_amount', t('walletner.invalidAmount'));
    return minor;
  };
  const parseDate = (value) => {
    const key = String(value || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
      const [year, month, day] = key.split('-').map(Number);
      return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
    }
    return Date.now();
  };

  for (const action of actions) {
    const kind = String(action?.kind || '');
    if (kind === 'create_wallet') {
      const type = String(action.walletType || 'cash');
      if (!validWalletTypes.has(type)) throw walletnerError('invalid_action', t('walletner.invalidAction'));
      const name = String(action.name || '').trim().slice(0, 60);
      if (!name) throw walletnerError('invalid_action', t('walletner.invalidAction'));
      const currency = /^[A-Z]{3}$/.test(String(action.currency || '')) ? String(action.currency) : baseCurrency;
      const opening = Number(action.openingBalance) > 0
        ? parseAmountToMinor(String(action.openingBalance), currency) : 0;
      prepared.push({
        kind, table: 'wallets',
        row: {
          name, type, currency, details: null,
          opening_balance_minor: opening || 0,
          is_default: store.wallets.length ? 0 : 1,
          color_hex: WALLET_TYPES.find((item) => item.id === type)?.color || '#0f6f5c',
        },
        summary: { name, walletType: type, currency, openingBalance: opening || 0 },
      });
    } else if (kind === 'delete_wallet') {
      const wallet = walletsById.get(String(action.walletId || ''));
      if (!wallet) throw walletnerError('not_found', t('walletner.notFound'));
      const used = store.transactions.some((tx) => tx.wallet_id === wallet.id)
        || store.transfers.some((row) => row.from_wallet_id === wallet.id || row.to_wallet_id === wallet.id)
        || store.goals.some((row) => row.wallet_id === wallet.id)
        || store.recurring.some((row) => row.wallet_id === wallet.id);
      if (used) throw walletnerError('wallet_in_use', t('walletner.actionInUse', { name: translateWalletName(wallet) }));
      prepared.push({ kind, table: 'wallets', deleteId: wallet.id, row: wallet });
    } else if (kind === 'create_category') {
      const name = String(action.name || '').trim().slice(0, 32);
      if (!name) throw walletnerError('invalid_action', t('walletner.invalidAction'));
      const type = action.categoryType === 'income' ? 'income' : 'expense';
      prepared.push({
        kind, table: 'categories',
        row: { name, type, color_hex: type === 'income' ? '#1f7a5a' : '#c2410c', icon_key: 'tag', is_default: 0 },
        summary: { name, categoryType: type },
      });
    } else if (kind === 'delete_category') {
      const category = categoriesById.get(String(action.categoryId || ''));
      if (!category || Number(category.is_default) === 1) throw walletnerError('invalid_action', t('walletner.invalidAction'));
      const used = store.transactions.some((tx) => tx.category_id === category.id)
        || store.budgets.some((row) => row.category_id === category.id)
        || store.budgetDetails.some((row) => row.category_id === category.id)
        || store.recurring.some((row) => row.category_id === category.id);
      if (used) throw walletnerError('category_in_use', t('walletner.actionInUse', { name: translateCategoryName(category) }));
      prepared.push({ kind, table: 'categories', deleteId: category.id, row: category });
    } else if (kind === 'create_goal') {
      const name = String(action.name || '').trim().slice(0, 60);
      const target = parsePositive(action.targetAmount, baseCurrency);
      if (!name) throw walletnerError('invalid_action', t('walletner.invalidAction'));
      const wallet = action.walletId ? walletsById.get(String(action.walletId)) : null;
      const auto = Number(action.monthlyAutoSave) > 0
        ? parseAmountToMinor(String(action.monthlyAutoSave), baseCurrency) : 0;
      if (auto > 0 && !wallet) throw walletnerError('no_wallet', t('walletner.noWallet'));
      const now = Date.now();
      const targetDate = parseDate(action.targetDate) || (now + 365 * 24 * 60 * 60 * 1000);
      prepared.push({
        kind, table: 'goals',
        row: {
          name, target_amount_minor: target, saved_amount_minor: 0,
          start_date_millis: now, target_date_millis: targetDate > now ? targetDate : (now + 365 * 24 * 60 * 60 * 1000),
          wallet_id: wallet?.id || null, icon_key: 'target', color_key: 'teal',
          funding_type: auto > 0 ? 'fixed' : 'manual', funding_amount_minor: auto || 0,
          auto_contribution_last_processed_year_month_key: null,
          is_force_completed: 0, is_completed: 0,
        },
        summary: { name, targetAmount: roundMajor(target, baseCurrency), currency: baseCurrency, walletName: wallet ? translateWalletName(wallet) : '', monthlyAutoSave: roundMajor(auto, baseCurrency) },
      });
    } else if (kind === 'delete_goal') {
      const goal = goalsById.get(String(action.goalId || ''));
      if (!goal) throw walletnerError('not_found', t('walletner.notFound'));
      prepared.push({ kind, table: 'goals', deleteId: goal.id, row: goal });
    } else if (kind === 'create_transfer') {
      const from = walletsById.get(String(action.fromWalletId || ''));
      const to = walletsById.get(String(action.toWalletId || ''));
      if (!from || !to) throw walletnerError('no_wallet', t('walletner.noWallet'));
      if (from.id === to.id) throw walletnerError('invalid_action', t('entry.transferDifferentWallets'));
      const currency = walletCurrency(from);
      if (currency !== walletCurrency(to)) throw walletnerError('invalid_action', t('entry.transferSameCurrency'));
      const amount = parsePositive(action.amount, currency);
      const fee = Number(action.fee) > 0 ? parseAmountToMinor(String(action.fee), currency) : 0;
      const available = Number(balances.get(from.id) || 0);
      if (amount + fee > available) {
        throw walletnerError('not_enough_balance', t('walletner.notEnoughBalance', {
          wallet: translateWalletName(from), balance: fmtWalletMoney(available, currency),
        }));
      }
      balances.set(from.id, available - amount - fee);
      balances.set(to.id, Number(balances.get(to.id) || 0) + amount);
      prepared.push({
        kind, table: 'transfers',
        row: {
          from_wallet_id: from.id, to_wallet_id: to.id, amount_minor: amount, fee_minor: fee,
          note: String(action.note || '').trim().slice(0, 120) || null,
          transfer_at: proposalDateMs(action.date),
        },
        summary: {
          fromWalletName: translateWalletName(from), toWalletName: translateWalletName(to),
          amount: roundMajor(amount, currency), fee: roundMajor(fee, currency), currency,
        },
      });
    } else if (kind === 'create_recurring') {
      const type = action.type === 'income' ? 'income' : 'expense';
      const category = categoriesById.get(String(action.categoryId || ''));
      if (!category || String(category.type || '').toLowerCase() !== type) {
        throw walletnerError('invalid_action', t('walletner.invalidAction'));
      }
      const wallet = action.walletId ? walletsById.get(String(action.walletId)) : null;
      const currency = wallet ? walletCurrency(wallet) : baseCurrency;
      const amount = parsePositive(action.amount, currency);
      const repeatType = ['daily', 'weekly', 'monthly', 'yearly'].includes(action.repeatType) ? action.repeatType : 'monthly';
      const interval = Math.min(365, Math.max(1, Math.round(Number(action.repeatInterval) || 1)));
      const start = parseDate(action.date);
      const day = String(new Date(start).getDate());
      prepared.push({
        kind, table: 'recurring_transactions',
        row: {
          type, category_id: category.id, wallet_id: wallet?.id || null, amount_minor: amount,
          note: String(action.note || '').trim().slice(0, 60) || null, icon_key: 'repeat',
          repeat_type: repeatType, repeat_start_date_millis: start,
          repeat_end_type: 'never', repeat_end_date_millis: null,
          repeat_interval: interval, repeat_week_days: '', repeat_month_days: day,
          last_processed_date_millis: null, is_paused: 0,
        },
        summary: {
          type, categoryName: translateCategoryName(category),
          walletName: wallet ? translateWalletName(wallet) : '',
          amount: roundMajor(amount, currency), currency, repeatType, repeatInterval: interval,
          note: String(action.note || '').slice(0, 120),
        },
      });
    } else if (kind === 'update_settings') {
      const patch = {};
      if (action.monthlyIncome !== null && action.monthlyIncome !== undefined) {
        patch.monthly_income_minor = action.monthlyIncome > 0
          ? parseAmountToMinor(String(action.monthlyIncome), baseCurrency) : 0;
      }
      if (action.monthlySavingsTarget !== null && action.monthlySavingsTarget !== undefined) {
        patch.monthly_savings_target_minor = action.monthlySavingsTarget > 0
          ? parseAmountToMinor(String(action.monthlySavingsTarget), baseCurrency) : 0;
      }
      if (!Object.keys(patch).length) throw walletnerError('invalid_action', t('walletner.invalidAction'));
      prepared.push({
        kind, table: 'settings',
        settingsPatch: patch,
        summary: {
          monthlyIncome: patch.monthly_income_minor !== undefined ? roundMajor(patch.monthly_income_minor, baseCurrency) : null,
          monthlySavingsTarget: patch.monthly_savings_target_minor !== undefined ? roundMajor(patch.monthly_savings_target_minor, baseCurrency) : null,
          currency: baseCurrency,
        },
      });
    } else {
      throw walletnerError('invalid_action', t('walletner.invalidAction'));
    }
  }

  const undo = [];
  try {
    for (const item of prepared) {
      ensureActive();
      if (item.settingsPatch) {
        saveSettings(item.settingsPatch);
        continue;
      }
      if (item.deleteId) {
        await softDeleteRow(item.table, item.deleteId);
        undo.push({ restore: item.row, table: item.table });
        continue;
      }
      const saved = await putRow(item.table, item.row);
      undo.push({ remove: { table: item.table, id: saved.id } });
    }
    if (prepared.some((item) => item.kind === 'create_recurring' || item.kind === 'create_goal')) {
      await processAutomations().catch(() => {});
    }
  } catch (error) {
    for (const entry of undo.reverse()) {
      try {
        if (entry.remove) await softDeleteRow(entry.remove.table, entry.remove.id);
        if (entry.restore) await putRow(entry.table || '', entry.restore);
      } catch { /* keep the original error */ }
    }
    throw error;
  }
  return prepared.length;
}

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

