/**
 * Local-first WalletFamily mutations.
 *
 * Every change writes its optimistic rows to IndexedDB first (with queue:false
 * so it never enters the personal outbox) and appends one action to
 * family_queue. api.js drains that queue with idempotent client_ref writes, so
 * balances and the family feed update at once while offline.
 */

import {
  getAll, getRow, putRow, softDeleteRow, queueFamilyAction, getActiveUserId,
} from './db-offline.js';

function live(rows) {
  return (rows || []).filter((row) => !row.deleted_at);
}

function newTag() {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
}

function memberDisplayName(member) {
  return String(member?.nickname || '').trim() || member?.name || 'Member';
}

/** Create one family income, expense or member transfer and queue its sync. */
export async function queueFamilyTransaction({
  family, member, kind, amountMinor, category = null, walletId,
  counterpartyMember = null, actorMember = null, note = null, receiptKey = null,
  transactionAt = Date.now(),
}) {
  const currentUserId = getActiveUserId();
  if (!currentUserId) throw new Error('Sign in first.');
  if (!family?.id) throw new Error('Pick a family first.');
  if (!['income', 'expense', 'transfer'].includes(kind)) throw new Error('Unknown family entry type.');
  const amount = Number(amountMinor);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Amount must be greater than zero.');
  const delegated = Boolean(actorMember && actorMember.user_id !== currentUserId);
  const actor = actorMember || member;
  const actorUserId = actor?.user_id || currentUserId;
  if (!walletId && !delegated) throw new Error('Pick a wallet first.');
  if (kind === 'transfer' && delegated) throw new Error('Transfers must come from your own wallet.');
  if (kind === 'transfer' && !counterpartyMember?.user_id) throw new Error('Pick a family member to send to.');

  const txId = `ftx_${newTag()}`;
  const clientRef = crypto.randomUUID();
  const now = Date.now();
  const categoryId = kind === 'transfer' ? null : (category?.id || null);
  const categoryName = kind === 'transfer' ? null : (category?.name || null);
  const actorName = memberDisplayName(actor);
  const counterpartyName = counterpartyMember ? memberDisplayName(counterpartyMember) : null;
  const selfActor = actorUserId === currentUserId;

  const canonical = {
    id: txId,
    family_id: family.id,
    kind,
    amount_minor: amount,
    currency: family.currency,
    category_id: categoryId,
    category_name_snapshot: categoryName,
    note: note || null,
    receipt_key: receiptKey || null,
    transaction_at: transactionAt,
    created_by_user_id: currentUserId,
    actor_user_id: actorUserId,
    counterparty_user_id: kind === 'transfer' ? counterpartyMember.user_id : null,
    actor_wallet_id: selfActor ? walletId : null,
    counterparty_wallet_id: null,
    actor_name_snapshot: actorName,
    counterparty_name_snapshot: counterpartyName,
    status: 'pending',
    client_ref: clientRef,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  await putRow('family_transactions', canonical, { queue: false });

  const localRows = [{ table: 'family_transactions', id: txId }];
  let mirror = null;
  if (selfActor) {
    const mirrorKind = kind === 'transfer' ? 'transfer_out' : kind;
    mirror = {
      id: `mir_${txId}_a`,
      type: kind === 'transfer' ? 'expense' : kind,
      category_id: kind === 'transfer' ? 'cat_family_transfer_out' : categoryId,
      wallet_id: walletId,
      amount_minor: amount,
      note: note || null,
      receipt_key: receiptKey || null,
      transaction_at: transactionAt,
      is_pending: 0,
      external_ref: kind === 'transfer' ? `fam_out:${txId}` : `fam_tx:${txId}`,
      family_id: family.id,
      family_tx_id: txId,
      family_kind: mirrorKind,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    await putRow('transactions', mirror, { queue: false });
    localRows.push({ table: 'transactions', id: mirror.id });
  }

  const data = {
    id: txId,
    client_ref: clientRef,
    kind,
    amount_minor: amount,
    currency: family.currency,
    note: note || null,
    receipt_key: receiptKey || null,
    transaction_at: transactionAt,
  };
  if (kind !== 'transfer') data.category_id = categoryId;
  if (delegated) data.actor_user_id = actorUserId;
  if (selfActor) data.actor_wallet_id = walletId;
  if (kind === 'transfer') data.counterparty_user_id = counterpartyMember.user_id;

  await queueFamilyAction({
    type: 'tx_create',
    family_id: family.id,
    tx_id: txId,
    client_ref: clientRef,
    data,
    local_rows: localRows,
  });
  return { transaction: canonical, mirror, txId, clientRef };
}

/**
 * Update a family entry by its canonical row. Only the fields present in
 * `updates` change, and linked local mirrors follow at once.
 */
export async function applyFamilyUpdate({ familyId, tx, updates = {} }) {
  const currentUserId = getActiveUserId();
  if (!tx || !tx.id) throw new Error('Family entry not found.');
  const now = Date.now();
  const next = { ...tx, updated_at: now, status: 'pending' };
  const payload = {};

  if (updates.amount_minor !== undefined) {
    const amount = Number(updates.amount_minor);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('Amount must be greater than zero.');
    next.amount_minor = amount;
    payload.amount_minor = amount;
  }
  if (updates.note !== undefined) {
    next.note = updates.note ? String(updates.note).trim().slice(0, 500) || null : null;
    payload.note = next.note;
  }
  if (updates.receipt_key !== undefined) {
    next.receipt_key = updates.receipt_key || null;
    payload.receipt_key = next.receipt_key;
  }
  if (updates.transaction_at !== undefined) {
    const at = Number(updates.transaction_at);
    if (!Number.isFinite(at) || at <= 0) throw new Error('Pick a valid date.');
    next.transaction_at = at;
    payload.transaction_at = at;
  }
  if (updates.category_id !== undefined && tx.kind !== 'transfer') {
    next.category_id = updates.category_id || null;
    next.category_name_snapshot = updates.category_name_snapshot || tx.category_name_snapshot || null;
    payload.category_id = next.category_id;
    if (updates.category_name_snapshot) payload.category_name_snapshot = updates.category_name_snapshot;
  }
  if (updates.wallet_id !== undefined && tx.actor_user_id === currentUserId) {
    next.actor_wallet_id = updates.wallet_id || null;
    payload.actor_wallet_id = next.actor_wallet_id;
  }
  await putRow('family_transactions', next, { queue: false });

  const mirrors = live(await getAll('transactions')).filter((row) => row.family_tx_id === tx.id);
  for (const mirror of mirrors) {
    const copy = { ...mirror, updated_at: now };
    if (payload.amount_minor !== undefined) copy.amount_minor = payload.amount_minor;
    if (payload.note !== undefined) copy.note = payload.note;
    if (payload.transaction_at !== undefined) copy.transaction_at = payload.transaction_at;
    if (payload.receipt_key !== undefined && mirror.family_kind !== 'transfer_in') copy.receipt_key = payload.receipt_key;
    if (payload.category_id !== undefined && mirror.family_kind !== 'transfer_in' && mirror.family_kind !== 'transfer_out') {
      copy.category_id = payload.category_id;
    }
    if (payload.actor_wallet_id !== undefined && ['income', 'expense', 'transfer_out'].includes(mirror.family_kind)) {
      copy.wallet_id = payload.actor_wallet_id;
    }
    await putRow('transactions', copy, { queue: false });
  }
  await queueFamilyAction({ type: 'tx_update', family_id: familyId, tx_id: tx.id, data: payload });
  return next;
}

/** Update a family entry that was opened from a personal mirror row. */
export async function queueFamilyUpdateForMirror({ transaction, updates = {} }) {
  if (!transaction?.family_tx_id || !transaction?.family_id) throw new Error('This is not a family entry.');
  const canonical = await getRow('family_transactions', transaction.family_tx_id);
  if (!canonical) {
    throw new Error('This family entry is not on this device yet. Sync, then try again.');
  }
  const mapped = { ...updates };
  if (mapped.category_id !== undefined && !mapped.category_name_snapshot) {
    const categories = live(await getAll('categories'));
    mapped.category_name_snapshot = categories.find((row) => row.id === mapped.category_id)?.name || null;
  }
  if (mapped.wallet_id !== undefined) {
    mapped.actor_wallet_id = mapped.wallet_id;
    delete mapped.wallet_id;
  }
  return applyFamilyUpdate({ familyId: transaction.family_id, tx: canonical, updates: mapped });
}

/** Delete a family entry locally and queue the atomic server soft delete. */
export async function queueFamilyDelete({ familyId, txId }) {
  const mirrors = live(await getAll('transactions')).filter((row) => row.family_tx_id === txId);
  for (const mirror of mirrors) {
    await softDeleteRow('transactions', mirror.id, { queue: false });
  }
  await softDeleteRow('family_transactions', txId, { queue: false });
  await queueFamilyAction({ type: 'tx_delete', family_id: familyId, tx_id: txId });
  return { id: txId };
}

/** Receiver moves their incoming transfer mirror to another own wallet. */
export async function queueFamilyReassign({ familyId, txId, walletId }) {
  const currentUserId = getActiveUserId();
  const mirrors = live(await getAll('transactions')).filter((row) => (
    row.family_tx_id === txId && row.family_kind === 'transfer_in' && row.user_id === currentUserId
  ));
  for (const mirror of mirrors) {
    await putRow('transactions', { ...mirror, wallet_id: walletId, updated_at: Date.now() }, { queue: false });
  }
  const canonical = await getRow('family_transactions', txId);
  if (canonical && canonical.counterparty_user_id === currentUserId) {
    await putRow('family_transactions', {
      ...canonical, counterparty_wallet_id: walletId, updated_at: Date.now(),
    }, { queue: false });
  }
  await queueFamilyAction({ type: 'reassign', family_id: familyId, tx_id: txId, data: { wallet_id: walletId } });
}

/** Queue a self member preference change (default wallet, nickname, delegate or leave). */
export async function queueFamilyMemberUpdate({ familyId, memberUserId, data }) {
  const members = live(await getAll('family_members'));
  const row = members.find((member) => member.family_id === familyId && member.user_id === memberUserId);
  if (row) {
    const next = { ...row, updated_at: Date.now() };
    if (data.default_wallet_id !== undefined) next.default_wallet_id = data.default_wallet_id;
    if (data.nickname !== undefined) next.nickname = data.nickname;
    if (data.allow_delegate_entry !== undefined) next.allow_delegate_entry = data.allow_delegate_entry ? 1 : 0;
    if (data.status === 'left' || data.leave === true) next.status = 'left';
    await putRow('family_members', next, { queue: false });
  }
  const payload = { ...data };
  if (payload.leave === true) payload.status = 'left';
  await queueFamilyAction({
    type: 'member_update', family_id: familyId, member_user_id: memberUserId, data: payload,
  });
}
