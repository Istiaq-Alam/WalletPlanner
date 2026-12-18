/**
 * WalletFamily read models. Pure selectors over the local IndexedDB mirror.
 * Family insights read only family_transactions and keep transfers separate
 * from real household income and expense so internal moves never double-count.
 */

function live(rows) {
  return (rows || []).filter((row) => !row.deleted_at);
}

export function activeFamilies(data) {
  return live(data?.families).filter((family) => family.status !== 'archived');
}

export function familyMembersById(data, familyId) {
  const order = { owner: 0, admin: 1, member: 2 };
  return live(data?.members)
    .filter((member) => member.family_id === familyId && member.status === 'active')
    .sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9));
}

export function isFamilyTransfer(tx) {
  return Boolean(tx && (
    tx.family_kind === 'transfer_out'
    || tx.family_kind === 'transfer_in'
    || tx.kind === 'transfer'
  ));
}

export function isMirroredFamilyTx(tx) {
  return Boolean(tx && tx.family_tx_id);
}

export function canCreateFamily(entitlements) {
  if (!entitlements || typeof entitlements !== 'object') return false;
  const status = entitlements.status;
  const active = status === 'active' || status === 'grace';
  if (!active || !entitlements.features?.wallet_family) return false;
  const now = Date.now();
  const graceUntil = Number(entitlements.grace_until || 0);
  const expiresAt = Number(entitlements.expires_at || 0);
  if (graceUntil && now > graceUntil) return false;
  if (!graceUntil && expiresAt && now > expiresAt) return false;
  return true;
}

export function isFamilyWritable(family, entitlements) {
  if (!family || family.deleted_at) return false;
  if (family.status && family.status !== 'active') return false;
  const now = Date.now();
  const ownerGrace = Number(family.owner_entitlement_grace_until || 0);
  const ownerExpires = Number(family.owner_entitlement_expires_at || 0);
  if (ownerGrace && now > ownerGrace) return false;
  if (!ownerGrace && ownerExpires && now > ownerExpires) return false;
  if (family.role === 'owner' && entitlements && !canCreateFamily(entitlements)) return false;
  if (family.can_write !== undefined && family.can_write !== null) {
    return Boolean(Number(family.can_write));
  }
  return canCreateFamily(entitlements);
}

function monthRange(monthKey) {
  const [year, month] = String(monthKey || '').split('-').map(Number);
  const safeYear = Number.isFinite(year) && year > 0 ? year : new Date().getFullYear();
  const safeMonth = Number.isFinite(month) && month >= 1 && month <= 12 ? month : new Date().getMonth() + 1;
  return {
    year: safeYear,
    month: safeMonth,
    start: new Date(safeYear, safeMonth - 1, 1, 0, 0, 0, 0).getTime(),
    end: new Date(safeYear, safeMonth, 0, 23, 59, 59, 999).getTime(),
    days: new Date(safeYear, safeMonth, 0).getDate(),
  };
}

export function familySummary(data, familyId, monthKey) {
  const family = live(data?.families).find((row) => row.id === familyId) || null;
  const range = monthRange(monthKey);
  const rows = live(data?.transactions).filter((tx) => (
    tx.family_id === familyId && !tx.deleted_at
    && Number(tx.transaction_at) >= range.start && Number(tx.transaction_at) <= range.end
  ));

  const members = familyMembersById(data, familyId);
  const memberMap = new Map();
  for (const member of members) {
    memberMap.set(member.user_id, {
      userId: member.user_id,
      name: String(member.nickname || '').trim() || member.name || 'Member',
      role: member.role || 'member',
      incomeMinor: 0,
      expenseMinor: 0,
      netMinor: 0,
      transferOutMinor: 0,
      transferInMinor: 0,
    });
  }
  const ensureMember = (userId, snapshotName) => {
    if (!userId) return null;
    if (!memberMap.has(userId)) {
      memberMap.set(userId, {
        userId,
        name: snapshotName || 'Member',
        role: 'member',
        incomeMinor: 0,
        expenseMinor: 0,
        netMinor: 0,
        transferOutMinor: 0,
        transferInMinor: 0,
      });
    }
    return memberMap.get(userId);
  };

  let incomeMinor = 0;
  let expenseMinor = 0;
  let transferMinor = 0;
  const pairs = new Map();
  const categories = new Map();
  const dayMap = new Map();

  for (const tx of rows) {
    const amount = Number(tx.amount_minor) || 0;
    const date = new Date(Number(tx.transaction_at));
    const day = date.getDate();
    if (!dayMap.has(day)) dayMap.set(day, { incomeMinor: 0, expenseMinor: 0 });
    const daily = dayMap.get(day);
    const actor = ensureMember(tx.actor_user_id, tx.actor_name_snapshot);

    if (tx.kind === 'transfer') {
      transferMinor += amount;
      const counterparty = ensureMember(tx.counterparty_user_id, tx.counterparty_name_snapshot);
      if (actor) actor.transferOutMinor += amount;
      if (counterparty) counterparty.transferInMinor += amount;
      if (tx.actor_user_id && tx.counterparty_user_id) {
        const key = `${tx.actor_user_id}->${tx.counterparty_user_id}`;
        const pair = pairs.get(key) || {
          fromUserId: tx.actor_user_id,
          fromName: tx.actor_name_snapshot || actor?.name || 'Member',
          toUserId: tx.counterparty_user_id,
          toName: tx.counterparty_name_snapshot || counterparty?.name || 'Member',
          totalMinor: 0,
          count: 0,
        };
        pair.totalMinor += amount;
        pair.count += 1;
        pairs.set(key, pair);
      }
      continue;
    }

    if (tx.kind === 'income') {
      incomeMinor += amount;
      daily.incomeMinor += amount;
      if (actor) actor.incomeMinor += amount;
    } else if (tx.kind === 'expense') {
      expenseMinor += amount;
      daily.expenseMinor += amount;
      if (actor) actor.expenseMinor += amount;
      const categoryId = tx.category_id || 'uncategorised';
      const existing = categories.get(categoryId) || {
        categoryId,
        name: tx.category_name_snapshot || 'Uncategorised',
        colorHex: '',
        value: 0,
      };
      existing.value += amount;
      if (!existing.colorHex) existing.colorHex = lookupCategoryColor(data, categoryId);
      categories.set(categoryId, existing);
    }
  }

  const memberStats = [...memberMap.values()].map((row) => ({
    ...row,
    netMinor: row.incomeMinor - row.expenseMinor + row.transferInMinor - row.transferOutMinor,
  }));
  const transferPairs = [...pairs.values()].sort((a, b) => b.totalMinor - a.totalMinor);
  const categoryBreakdown = [...categories.values()].sort((a, b) => b.value - a.value);
  const dailySeries = [];
  for (let day = 1; day <= range.days; day += 1) {
    const at = new Date(range.year, range.month - 1, day, 0, 0, 0, 0).getTime();
    const entry = dayMap.get(day) || { incomeMinor: 0, expenseMinor: 0 };
    dailySeries.push({ day, at, incomeMinor: entry.incomeMinor, expenseMinor: entry.expenseMinor });
  }
  const budgetMinor = Number(family?.monthly_budget_minor || 0);
  return {
    incomeMinor,
    expenseMinor,
    transferMinor,
    netMinor: incomeMinor - expenseMinor,
    budgetMinor,
    budgetPct: budgetMinor > 0 ? Math.round((expenseMinor / budgetMinor) * 100) : 0,
    memberStats,
    transferPairs,
    categoryBreakdown,
    dailySeries,
    transactionCount: rows.length,
  };
}

function lookupCategoryColor(data, categoryId) {
  const category = (data?.categories || []).find((row) => row.id === categoryId);
  if (category?.color_hex) return category.color_hex;
  if (categoryId === 'cat_family_transfer_out' || categoryId === 'cat_family_transfer_in') return '#0f766e';
  const palette = ['#078a6e', '#1971c2', '#f76707', '#fa5252', '#f59e0b', '#7c5c2e', '#b45309'];
  let sum = 0;
  for (const ch of String(categoryId || '')) sum += ch.charCodeAt(0);
  return palette[sum % palette.length];
}
