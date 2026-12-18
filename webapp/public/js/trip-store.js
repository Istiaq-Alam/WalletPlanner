/**
 * WalletTrip read models. Pure selectors over the local IndexedDB mirror.
 * Trips never touch personal wallets, budgets or transactions.
 */

function live(rows) {
  return (rows || []).filter((row) => !row.deleted_at);
}

export const TRIP_CATEGORY_DEFAULTS = [
  { key: 'transport', label: 'Transport' },
  { key: 'accommodation', label: 'Accommodation' },
  { key: 'activities', label: 'Activities' },
  { key: 'food', label: 'Food & Drinks' },
  { key: 'entertainment', label: 'Entertainment' },
  { key: 'misc', label: 'Miscellaneous' },
];

export function tripCategoryLabel(key, fallback = '') {
  if (fallback) return fallback;
  const match = TRIP_CATEGORY_DEFAULTS.find((item) => item.key === key);
  return match ? match.label : (key || 'Miscellaneous');
}

/** Only the head or co-admin can edit trip settings, ledger entries and members. */
export function canManageTrip(member) {
  return member?.role === 'head' || member?.role === 'co_admin';
}

export function canCreateTrip(entitlements) {
  if (!entitlements || typeof entitlements !== 'object') return false;
  const active = entitlements.status === 'active' || entitlements.status === 'grace';
  const features = entitlements.features || {};
  if (!active || !features.wallet_trip) return false;
  const now = Date.now();
  const graceUntil = Number(entitlements.grace_until || 0);
  const expiresAt = Number(entitlements.expires_at || 0);
  if (graceUntil && now > graceUntil) return false;
  if (!graceUntil && expiresAt && now > expiresAt) return false;
  const used = Number(entitlements.trips_used_this_month || 0);
  const max = Number(entitlements.max_trips_per_month || features.max_trips_per_month || 2);
  return used < max;
}

export function tripMembers(tripId, members) {
  const order = { head: 0, co_admin: 1, member: 2 };
  return live(members)
    .filter((member) => member.trip_id === tripId)
    .sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9) || Number(a.joined_at || 0) - Number(b.joined_at || 0));
}

export function tripTransactions(tripId, transactions) {
  return live(transactions).filter((tx) => tx.trip_id === tripId);
}

export function sortTripMessages(messages) {
  return (messages || [])
    .filter((msg) => msg && !msg.deleted_at)
    .slice()
    .sort((a, b) => {
      const ct = Number(a.client_ts || 0) - Number(b.client_ts || 0);
      if (ct !== 0) return ct;
      const st = Number(a.server_ts || 0) - Number(b.server_ts || 0);
      if (st !== 0) return st;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
}

function incomeTitleForMember(member) {
  return String(member?.display_name || '').trim() || 'Member';
}

/**
 * Full summary for one trip:
 * budget, income/expense, net remaining, cash vs card pool, category spend,
 * per-person cost and fair per-member settlement (overpayments refunded).
 */
export function tripSummary(trip, members = [], categoryBudgets = [], transactions = []) {
  const tripId = trip?.id;
  const tripMembersList = tripId
    ? live(members).filter((member) => member.trip_id === tripId)
    : live(members);
  const rows = tripId
    ? live(transactions).filter((tx) => tx.trip_id === tripId)
    : live(transactions);
  const budgets = tripId
    ? live(categoryBudgets).filter((row) => row.trip_id === tripId)
    : live(categoryBudgets);
  const income = rows.filter((tx) => tx.type === 'income');
  const expense = rows.filter((tx) => tx.type === 'expense');

  let totalIncomeMinor = 0;
  let recordedIncomeMinor = 0;
  let totalExpenseMinor = 0;
  let tourPaidExpenseMinor = 0;
  const pools = {
    cash: { in: 0, out: 0, remaining: 0 },
    card: { in: 0, out: 0, remaining: 0 },
  };
  const categoryMap = new Map();
  for (const budget of budgets) {
    categoryMap.set(budget.category_key, {
      key: budget.category_key,
      label: budget.label || tripCategoryLabel(budget.category_key),
      budgetMinor: Number(budget.budget_minor || 0),
      actualMinor: 0,
    });
  }
  for (const tx of rows) {
    const amount = Number(tx.total_amount_minor ?? Math.round(Number(tx.unit_amount_minor || 0) * Number(tx.quantity || 1))) || 0;
    const mode = tx.payment_mode === 'card' ? 'card' : 'cash';
    if (tx.type === 'income') {
      totalIncomeMinor += amount;
      recordedIncomeMinor += amount;
      pools[mode].in += amount;
    } else {
      totalExpenseMinor += amount;
      // Expense paid by the tour (no member selected) comes out of the
      // tour balance. An expense with a member selected is paid by that member.
      if (!tx.member_id) {
        tourPaidExpenseMinor += amount;
        pools[mode].out += amount;
      }
      const key = tx.category_key || 'misc';
      if (!categoryMap.has(key)) {
        categoryMap.set(key, {
          key,
          label: tx.category_label || tripCategoryLabel(key),
          budgetMinor: 0,
          actualMinor: 0,
        });
      }
      categoryMap.get(key).actualMinor += amount;
    }
  }
  pools.cash.remaining = pools.cash.in - pools.cash.out;
  pools.card.remaining = pools.card.in - pools.card.out;

  const headcount = Math.max(tripMembersList.length, 1);
  const activeHeadcount = headcount;
  const zeroDecimal = new Set(['JPY', 'KRW', 'IDR', 'VND', 'KHR', 'LAK', 'MMK']);
  const unitFactor = zeroDecimal.has(String(trip?.currency || 'BDT').toUpperCase()) ? 1 : 100;
  const perPersonCostExact = totalExpenseMinor / activeHeadcount;
  // Tour sheets show the per-person cost rounded to a whole taka / dollar.
  const perPersonCostMinor = Math.round(perPersonCostExact / unitFactor) * unitFactor;
  const totalBudgetMinor = Number(trip?.total_budget_minor || 0);
  const perHeadBudgetMinor = Number(trip?.per_head_budget_minor || 0);
  const standardFeeMinor = perHeadBudgetMinor > 0
    ? perHeadBudgetMinor
    : Math.round(totalIncomeMinor / activeHeadcount);
  // Tour income = per-head registration fee of members who paid or confirmed
  // payment (status "claimed" or "done"). The trip head always joined and
  // pays the fee at creation. Expenses are paid from this tour balance.
  const hasPaidFee = (member) => member.role === 'head'
    || member.payment_status === 'done'
    || member.payment_status === 'claimed';
  const confirmedMembersCount = tripMembersList.filter(hasPaidFee).length;
  const tourCollectedMinor = confirmedMembersCount * standardFeeMinor;
  totalIncomeMinor = Math.max(tourCollectedMinor, recordedIncomeMinor);
  // Tour balance = fees collected minus expenses paid from the tour balance.
  const tourBalanceMinor = totalIncomeMinor - tourPaidExpenseMinor;
  // Ledger income already went into the cash/card pools; add the part of the
  // tour balance that comes from confirmed fees so expenses use it as a source.
  pools.cash.in += totalIncomeMinor - recordedIncomeMinor;
  pools.cash.remaining = pools.cash.in - pools.cash.out;
  pools.card.remaining = pools.card.in - pools.card.out;
  const netRemainingMinor = totalIncomeMinor - totalExpenseMinor;
  const perPersonRemainingStandardMinor = standardFeeMinor - perPersonCostMinor;

  const categoryBreakdown = [...categoryMap.values()]
    .filter((row) => row.budgetMinor > 0 || row.actualMinor > 0)
    .map((row) => ({
      ...row,
      remainingMinor: row.budgetMinor - row.actualMinor,
      percent: row.budgetMinor > 0 ? Math.round((row.actualMinor / row.budgetMinor) * 100) : null,
    }))
    .sort((a, b) => b.actualMinor - a.actualMinor || a.label.localeCompare(b.label));

  const paidByMember = new Map();
  const modeByMember = new Map();
  for (const tx of income) {
    const amount = Number(tx.total_amount_minor) || 0;
    const key = tx.member_id || `name:${String(tx.member_name_snapshot || tx.title || '').trim().toLowerCase()}`;
    paidByMember.set(key, (paidByMember.get(key) || 0) + amount);
    const pool = modeByMember.get(key) || { cash: 0, card: 0 };
    pool[tx.payment_mode === 'card' ? 'card' : 'cash'] += amount;
    modeByMember.set(key, pool);
  }

  const settlements = tripMembersList.map((member) => {
    const recordedPaidMinor = paidByMember.get(member.id)
      ?? paidByMember.get(`name:${incomeTitleForMember(member).toLowerCase()}`)
      ?? 0;
    // A member who paid or confirmed payment has given at least the tour fee.
    const paidMinor = Math.max(recordedPaidMinor, hasPaidFee(member) ? standardFeeMinor : 0);
    const modes = modeByMember.get(member.id)
      || modeByMember.get(`name:${incomeTitleForMember(member).toLowerCase()}`)
      || { cash: 0, card: 0 };
    const balanceMinor = paidMinor - perPersonCostMinor;
    const standardBalanceMinor = standardFeeMinor - perPersonCostMinor;
    const paidExtraMinor = paidMinor - standardFeeMinor;
    return {
      memberId: member.id,
      userId: member.user_id || null,
      displayName: member.display_name,
      role: member.role,
      paymentStatus: member.payment_status,
      isGuest: Number(member.is_guest || 0) === 1,
      paidMinor,
      cashPaidMinor: modes.cash,
      cardPaidMinor: modes.card,
      expectedMinor: standardFeeMinor,
      paidExtraMinor,
      balanceMinor,
      standardBalanceMinor,
      // Positive = refund due to this member, negative = extra due from them.
      refundDueMinor: Math.max(balanceMinor, 0),
      extraDueMinor: Math.max(-balanceMinor, 0),
      overpaid: paidExtraMinor > 0,
    };
  });
  const adjustments = settlements.filter((row) => row.paidExtraMinor !== 0);

  return {
    tripId,
    totalBudgetMinor,
    perHeadBudgetMinor,
    standardFeeMinor,
    tourCollectedMinor,
    tourBalanceMinor,
    tourPaidExpenseMinor,
    plannedMembers: Number(trip?.planned_members || headcount),
    actualMembers: tripMembersList.length,
    activeHeadcount,
    totalIncomeMinor,
    totalExpenseMinor,
    netRemainingMinor,
    budgetVarianceMinor: totalBudgetMinor - totalExpenseMinor,
    perPersonCostMinor,
    perPersonCostExact,
    perPersonRemainingStandardMinor,
    cashSummary: { ...pools.cash },
    cardSummary: { ...pools.card },
    categoryBreakdown,
    settlements,
    adjustments,
    income: income.slice().sort((a, b) => Number(a.tx_at) - Number(b.tx_at)),
    expense: expense.slice().sort((a, b) => Number(a.tx_at) - Number(b.tx_at)),
  };
}
