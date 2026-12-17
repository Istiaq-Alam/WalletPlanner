/**
 * Offline automation engine.
 *
 * - Recurring entries post due occurrences into the local ledger with stable
 *   ids, so two runs or two devices never make a duplicate.
 * - Wallet-linked goals with a fixed monthly amount move money from their
 *   wallet once per month, clamped to the remaining target and wallet balance.
 * Everything runs against IndexedDB first and syncs through the normal outbox.
 */

import { getAll, getSettings, getActiveUserId, putRow } from './db-offline.js';
import { walletBalances } from './store.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_STEPS = 5000;
const MAX_GOAL_MONTHS = 240;

function live(rows) {
  return (rows || []).filter((row) => !row.deleted_at);
}

function dateKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function noon(y, month, day) {
  return new Date(y, month - 1, day, 12, 0, 0, 0).getTime();
}

function daysInMonth(y, month) {
  return new Date(y, month, 0).getDate();
}

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12, 0, 0, 0);
}

function weekdayList(value) {
  const text = String(value || '');
  const days = new Set();
  for (const match of text.matchAll(/[0-6]/g)) days.add(Number(match[0]));
  return [...days];
}

function recurrenceStart(template) {
  const start = Number(template.repeat_start_date_millis) || Number(template.created_at) || Date.now();
  return new Date(start);
}

function repeatEndKey(template) {
  if (template.repeat_end_type !== 'on_date') return null;
  const end = Number(template.repeat_end_date_millis) || 0;
  return end ? dateKey(end) : null;
}

/** Iterator over one template's occurrences. Each returned value is local noon. */
function makeOccurrenceIterator(template) {
  const type = String(template.repeat_type || 'monthly').toLowerCase();
  const interval = Math.max(1, Math.round(Number(template.repeat_interval) || 1));
  const startDate = recurrenceStart(template);
  const startKey = dateKey(startDate.getTime());
  const startNoon = noon(startDate.getFullYear(), startDate.getMonth() + 1, startDate.getDate());
  const monthDayMatch = String(template.repeat_month_days || '').match(/\d+/);
  const monthDay = monthDayMatch
    ? Math.min(Math.max(Number(monthDayMatch[0]) || 1, 1), 31)
    : startDate.getDate();

  if (type === 'daily') {
    return {
      first: () => startNoon,
      next: (current) => addDays(new Date(current), interval).getTime(),
    };
  }

  if (type === 'weekly') {
    const weekDays = weekdayList(template.repeat_week_days);
    if (!weekDays.length) {
      return {
        first: () => startNoon,
        next: (current) => addDays(new Date(current), 7 * interval).getTime(),
      };
    }
    const startWeekStart = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() - startDate.getDay(), 0, 0, 0, 0).getTime();
    const validWeek = (date) => Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - startWeekStart) / (7 * DAY_MS)) % interval === 0;
    const findFrom = (fromDate) => {
      let cursor = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate(), 12, 0, 0, 0);
      for (let step = 0; step < MAX_STEPS; step += 1) {
        if (cursor.getTime() >= startNoon && weekDays.includes(cursor.getDay()) && validWeek(cursor)) return cursor.getTime();
        cursor = addDays(cursor, 1);
      }
      return null;
    };
    return {
      first: () => findFrom(startDate),
      next: (current) => findFrom(addDays(new Date(current), 1)),
    };
  }

  if (type === 'yearly') {
    const month = startDate.getMonth() + 1;
    let year = startDate.getFullYear();
    const build = (y) => noon(y, month, Math.min(monthDay, daysInMonth(y, month)));
    let first = build(year);
    while (dateKey(first) < startKey && year < startDate.getFullYear() + interval * 2) {
      year += interval;
      first = build(year);
    }
    return {
      first: () => first,
      next: (current) => {
        const nextYear = new Date(current).getFullYear() + interval;
        return noon(nextYear, month, Math.min(monthDay, daysInMonth(nextYear, month)));
      },
    };
  }

  // Monthly default.
  const startMonthIndex = startDate.getFullYear() * 12 + startDate.getMonth();
  const buildMonth = (index) => {
    const y = Math.floor(index / 12);
    const m = (index % 12) + 1;
    return noon(y, m, Math.min(monthDay, daysInMonth(y, m)));
  };
  let firstIndex = startMonthIndex;
  let first = buildMonth(firstIndex);
  while (dateKey(first) < startKey && firstIndex < startMonthIndex + MAX_STEPS) {
    firstIndex += 1;
    first = buildMonth(firstIndex);
  }
  return {
    first: () => first,
    next: (current) => {
      const d = new Date(current);
      const currentIndex = d.getFullYear() * 12 + d.getMonth();
      return buildMonth(currentIndex + interval);
    },
  };
}

function withinEnd(occ, endKey) {
  return !endKey || dateKey(occ) <= endKey;
}

/** First future (or today) occurrence shown as the next due date. */
export function nextRecurringOccurrence(template, now = Date.now()) {
  if (!template || Number(template.is_paused)) return null;
  const iter = makeOccurrenceIterator(template);
  const endKey = repeatEndKey(template);
  const last = Number(template.last_processed_date_millis) || 0;
  const lastKey = last ? dateKey(last) : '';
  const todayKey = dateKey(now);
  let occ = iter.first();
  for (let step = 0; occ != null && step < MAX_STEPS; step += 1) {
    const key = dateKey(occ);
    if (endKey && key > endKey) return null;
    if (key >= todayKey && key > lastKey) return occ;
    occ = iter.next(occ);
  }
  return null;
}

function walletFor(data, walletId) {
  return data.wallets.find((wallet) => wallet.id === walletId) || null;
}

function walletBaseCurrency(wallet, base) {
  const type = String(wallet?.type || '').toLowerCase();
  return (type === 'bank' || type === 'card') && wallet?.currency ? wallet.currency : base;
}

function availableBalance(data, walletId) {
  const bucket = walletBalances(data).find((row) => row.wallet.id === walletId);
  return bucket ? bucket.balance : 0;
}

async function postRecurring(data, now, result) {
  const existingTxIds = new Set(data.transactions.map((tx) => tx.id));
  const todayKey = dateKey(now);
  const templates = data.recurring.slice().sort((a, b) => (a.created_at || 0) - (b.created_at || 0));

  for (const template of templates) {
    if (Number(template.is_paused)) continue;
    const type = template.type === 'income' ? 'income' : 'expense';
    const amount = Number(template.amount_minor) || 0;
    if (amount <= 0 || !template.category_id) continue;
    const iter = makeOccurrenceIterator(template);
    const endKey = repeatEndKey(template);
    let occ = iter.first();
    let last = Number(template.last_processed_date_millis) || 0;
    let lastKey = last ? dateKey(last) : '';
    let changed = false;

    for (let step = 0; occ != null && step < MAX_STEPS; step += 1) {
      const key = dateKey(occ);
      if (key > todayKey) break;
      if (endKey && key > endKey) break;
      if (lastKey && key <= lastKey) {
        occ = iter.next(occ);
        continue;
      }
      const wallet = walletFor(data, template.wallet_id);
      const walletId = wallet ? wallet.id : null;
      // An expense waits for enough money instead of taking a wallet negative.
      if (type === 'expense' && walletId && availableBalance(data, walletId) < amount) break;

      const compact = key.replace(/-/g, '');
      const id = `rgtx_${template.id}_${compact}`;
      if (!existingTxIds.has(id)) {
        const row = await putRow('transactions', {
          id,
          type,
          category_id: template.category_id,
          wallet_id: walletId,
          amount_minor: amount,
          note: template.note || null,
          recurrence_template_id: template.id,
          recurrence_occurrence_date_millis: occ,
          transaction_at: occ,
          external_ref: `recurring:${template.id}:${key}`,
          is_pending: 0,
          created_at: now,
        });
        data.transactions.push(row);
        existingTxIds.add(id);
        result.postedRecurring += 1;
      }
      last = occ;
      lastKey = key;
      changed = true;
      occ = iter.next(occ);
    }

    if (changed && last > (Number(template.last_processed_date_millis) || 0)) {
      const saved = await putRow('recurring_transactions', { ...template, last_processed_date_millis: last });
      template.last_processed_date_millis = saved.last_processed_date_millis;
    }
  }
}

async function postGoalAutoSave(data, now, result) {
  const existingDetailIds = new Set(data.goalDetails.map((detail) => detail.id));
  const savedByGoal = new Map();
  for (const detail of data.goalDetails) {
    const sign = detail.type === 'withdrawal' ? -1 : 1;
    savedByGoal.set(detail.goal_id, (savedByGoal.get(detail.goal_id) || 0) + sign * (Number(detail.amount_minor) || 0));
  }
  const base = data.settings.currency;
  const todayKey = dateKey(now);

  for (const goal of data.goals) {
    if (goal.funding_type !== 'fixed') continue;
    const monthly = Number(goal.funding_amount_minor) || 0;
    const target = Number(goal.target_amount_minor) || 0;
    if (monthly <= 0 || target <= 0 || !goal.wallet_id) continue;
    const wallet = walletFor(data, goal.wallet_id);
    if (!wallet || walletBaseCurrency(wallet, base) !== base) continue;
    const start = Number(goal.start_date_millis) || Number(goal.created_at) || now;
    const startDate = new Date(start);
    const startKey = dateKey(start);
    const targetDate = Number(goal.target_date_millis) || 0;
    const dayOfMonth = Math.min(Math.max(startDate.getDate(), 1), 31);
    const startMonth = startDate.getFullYear() * 12 + startDate.getMonth();
    const nowDate = new Date(now);
    const endMonth = nowDate.getFullYear() * 12 + nowDate.getMonth();
    let saved = Math.max(0, savedByGoal.get(goal.id) || 0);
    let lastKey = Number(goal.auto_contribution_last_processed_year_month_key) || 0;
    let touched = false;

    if (saved >= target) {
      if (Number(goal.is_completed) !== 1) {
        await putRow('goals', {
          ...goal,
          saved_amount_minor: Math.min(saved, target),
          is_completed: 1,
        });
      }
      continue;
    }

    for (let index = startMonth, count = 0; index <= endMonth && count < MAX_GOAL_MONTHS; index += 1, count += 1) {
      const y = Math.floor(index / 12);
      const m = (index % 12) + 1;
      const ym = y * 100 + m;
      if (lastKey && ym <= lastKey) continue;
      const due = noon(y, m, Math.min(dayOfMonth, daysInMonth(y, m)));
      const dueKey = dateKey(due);
      if (dueKey < startKey) continue;
      if (dueKey > todayKey) break;
      if (targetDate && due > targetDate) break;
      if (saved >= target) break;

      const detailId = `gda_${goal.id}_${ym}`;
      if (existingDetailIds.has(detailId)) {
        lastKey = ym;
        touched = true;
        continue;
      }
      const available = availableBalance(data, wallet.id);
      if (available <= 0) break;
      const amount = Math.min(monthly, target - saved, available);
      if (amount <= 0) break;

      const detail = await putRow('goal_details', {
        id: detailId,
        goal_id: goal.id,
        wallet_id: wallet.id,
        amount_minor: amount,
        type: 'contribution',
        contribution_year_month_key: ym,
        is_pending: 0,
        created_at: due,
      });
      data.goalDetails.push(detail);
      existingDetailIds.add(detailId);
      saved += amount;
      savedByGoal.set(goal.id, saved);
      result.autoSaved += 1;
      lastKey = ym;
      touched = true;
    }

    if (touched) {
      await putRow('goals', {
        ...goal,
        saved_amount_minor: Math.min(saved, target),
        is_completed: saved >= target ? 1 : 0,
        auto_contribution_last_processed_year_month_key: lastKey,
      });
    }
  }
}

async function runAutomations(now = Date.now()) {
  const result = { postedRecurring: 0, autoSaved: 0 };
  if (!getActiveUserId()) return result;
  const [categories, wallets, transactions, transfers, goals, goalDetails, recurring] = await Promise.all([
    getAll('categories'),
    getAll('wallets'),
    getAll('transactions'),
    getAll('transfers'),
    getAll('goals'),
    getAll('goal_details'),
    getAll('recurring_transactions'),
  ]);
  const data = {
    categories: live(categories),
    wallets: live(wallets),
    transactions: live(transactions),
    transfers: live(transfers),
    goals: live(goals),
    goalDetails: live(goalDetails),
    recurring: live(recurring),
    settings: getSettings(),
  };
  await postRecurring(data, now, result);
  await postGoalAutoSave(data, now, result);
  return result;
}

let chain = Promise.resolve();

/** Run due recurring postings and goal auto-save once, in order. */
export function processAutomations({ now = Date.now() } = {}) {
  const next = chain
    .catch(() => {})
    .then(() => runAutomations(now));
  chain = next.catch(() => {});
  return next;
}
