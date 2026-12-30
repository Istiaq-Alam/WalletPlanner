/**
 * Quick add / edit sheet.
 * A custom keypad keeps amount entry one-handed; everything else is optional
 * except the amount itself. Receipts are stored locally first and uploaded to
 * R2 by the sync engine. The same sheet also handles wallet-to-wallet transfers.
 */

import {
  getAll, putRow, softDeleteRow, saveLocalFile, deleteLocalFile, getLocalFile, getSettings,
  getFamilyState, getActiveUserId,
} from '../db-offline.js';
import { syncMrtCard, categoryIconKey, findDuplicateMrtTopUp, MRT_RECHARGE_CATEGORY } from '../mrt.js';
import { walletBalances } from '../store.js';
import { activeFamilies, familyMembersById, isFamilyWritable } from '../family-store.js';
import { queueFamilyTransaction, queueFamilyUpdateForMirror, queueFamilyDelete } from '../family-actions.js';
import {
  escapeHtml, fmtMoney, fmtDate, icon, openSheet, closeSheet, toast, setBusy,
  todayInputValue, inputValueToMs, parseAmountToMinor, currencySymbol, currencyInfo, walletCurrency,
  fmtWalletMoney,
} from '../ui.js';
import { deleteReceipt, receiptUrl } from '../api.js';
import { t, localizeDigits, translateCategoryName, translateWalletName } from '../i18n.js';

let openEntry = null;
export function isEntryOpen() {
  return Boolean(openEntry);
}

function live(rows) {
  return (rows || []).filter((row) => !row.deleted_at);
}

function memberDisplayName(member) {
  return String(member?.nickname || '').trim() || member?.name || t('family.memberFallback');
}

function currentAmountText(transaction) {
  if (!transaction) return '';
  const settings = getSettings();
  const decimals = settings.currency === 'JPY' || settings.currency === 'IDR' ? 0 : 2;
  return (Number(transaction.amount_minor) / 10 ** decimals).toFixed(decimals);
}

function minorToText(minor, currency = null) {
  const decimals = currencyInfo(currency || getSettings().currency).decimals;
  return (Number(minor || 0) / 10 ** decimals).toFixed(decimals);
}

/** Sum the keypad parts, e.g. ['60', '+', '90'] -> 150.00 in minor units. */
function expressionMinor(parts, currency = null) {
  let total = null;
  let sign = 1;
  for (const part of parts) {
    if (part === '+') { sign = 1; continue; }
    if (part === '-') { sign = -1; continue; }
    const value = parseAmountToMinor(part, currency);
    total = total === null ? sign * value : total + sign * value;
    sign = 1;
  }
  return total ?? 0;
}

/**
 * Order categories by real usage for this account: a smoothed score of how
 * often each one is used, weighted toward recent entries, so the categories
 * near the user's thumb are the ones they pick most. Unused categories keep
 * their alphabetical order at the end.
 */
function sortCategoriesByUsage(categories, transactions, type, now = Date.now()) {
  const wanted = type === 'income' ? 'income' : 'expense';
  const list = categories.filter((category) => category.type === wanted);
  const stats = new Map();
  const halfLifeDays = 14;
  for (const tx of transactions || []) {
    if (!tx || tx.deleted_at || tx.category_id == null) continue;
    if ((tx.type === 'income' ? 'income' : 'expense') !== wanted) continue;
    const at = Number(tx.transaction_at) || Number(tx.created_at) || 0;
    const ageDays = Math.max(0, (now - at) / (24 * 60 * 60 * 1000));
    const row = stats.get(tx.category_id) || { score: 0, count: 0, last: 0 };
    row.score += 0.5 ** (ageDays / halfLifeDays);
    row.count += 1;
    if (at > row.last) row.last = at;
    stats.set(tx.category_id, row);
  }
  return list.slice().sort((a, b) => {
    const sa = stats.get(a.id);
    const sb = stats.get(b.id);
    if (sa && !sb) return -1;
    if (!sa && sb) return 1;
    if (sa && sb) {
      const scoreDelta = (sb.score + sb.count * 0.15) - (sa.score + sa.count * 0.15);
      if (Math.abs(scoreDelta) > 0.001) return scoreDelta;
      if (sb.last !== sa.last) return sb.last - sa.last;
      if (sb.count !== sa.count) return sb.count - sa.count;
    }
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

function categoryChips(categories, activeId) {
  return categories.map((category) => `
    <button class="chip" type="button" data-category="${escapeHtml(category.id)}"
      aria-pressed="${category.id === activeId}">
      ${icon(categoryIconKey(category), 16)}${escapeHtml(translateCategoryName(category))}
    </button>`).join('');
}

function receiptPreview(url, label) {
  return `<div class="receipt-preview">
    <img src="${escapeHtml(url)}" alt="${escapeHtml(label)}" />
    <button class="btn sm" type="button" data-act="remove-receipt">${t('common.remove')}</button>
  </div>`;
}

async function balanceData() {
  const [wallets, transactions, transfers, goalDetails] = await Promise.all([
    getAll('wallets'), getAll('transactions'), getAll('transfers'), getAll('goal_details'),
  ]);
  return {
    settings: getSettings(),
    wallets: live(wallets),
    transactions: live(transactions),
    transfers: live(transfers),
    goalDetails: live(goalDetails),
  };
}

export function openEntrySheet({ transaction = null, transfer = null, type = 'expense', defaults = {} } = {}) {
  return new Promise((resolve) => {
    let categories = [];
    let wallets = [];
    const editingTransfer = Boolean(transfer);
    let selectedType = editingTransfer ? 'transfer' : (transaction?.type || (type === 'transfer' ? 'transfer' : type));
    let selectedCategory = transaction?.category_id || defaults.category_id || '';
    let entry = editingTransfer ? minorToText(transfer.amount_minor) : currentAmountText(transaction);
    let feeText = editingTransfer ? minorToText(transfer.fee_minor || 0) : '';
    let tokens = [];
    let receiptKey = transaction?.receipt_key || '';
    let objectUrl = null;
    let pendingBlob = null;
    const removeOldReceipt = async () => {
      const oldKey = transaction?.receipt_key || '';
      if (!oldKey || oldKey === receiptKey) return;
      try {
        if (oldKey.startsWith('loc_')) await deleteLocalFile(oldKey);
        else await deleteReceipt(oldKey);
      } catch { /* ignore */ }
    };
    const isEditing = Boolean(transaction || transfer);
    const editingFamily = Boolean(transaction?.family_id && transaction?.family_tx_id);
    const editingFamilyTransfer = editingFamily
      && (transaction?.family_kind === 'transfer_out' || transaction?.family_kind === 'transfer_in');
    const sheetTitle = editingTransfer
      ? t('entry.editTransferTitle')
      : (transaction ? t('entry.editTitle') : t('entry.addTitle'));

    openSheet({
      title: sheetTitle,
      className: 'entry-sheet',
      render: () => `
        <div class="sheet-head">
          <div>
            <h2 class="sheet-title">${sheetTitle}</h2>
            <p class="field-hint">${editingTransfer ? t('entry.transferHint') : (transaction ? t('entry.editHint') : t('entry.addHint'))}</p>
          </div>
          <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">
            ${icon('close')}
          </button>
        </div>
        <div class="sheet-body">
          <div class="segmented segmented-wide family-entry-modes" id="family-mode-strip" role="group" aria-label="${t('entry.modeGroup')}" hidden></div>
          <div class="segmented segmented-wide" id="personal-type-toggle" role="group" aria-label="${t('entry.typeGroup')}" data-tour="entry-type-toggle">
            ${editingTransfer
              ? `<button class="seg" type="button" data-type="transfer" aria-pressed="true" data-tour="entry-transfer">${t('entry.transfer')}</button>`
              : `<button class="seg" type="button" data-type="expense" aria-pressed="${selectedType === 'expense'}">${t('dashboard.expense')}</button>
                 <button class="seg" type="button" data-type="income" aria-pressed="${selectedType === 'income'}">${t('dashboard.income')}</button>
                 ${transaction ? '' : `<button class="seg" type="button" data-type="transfer" aria-pressed="${selectedType === 'transfer'}" data-tour="entry-transfer">${t('entry.transfer')}</button>`}`}
          </div>

          <div class="amount-box" data-tour="entry-fields">
            <div class="amount-type">
              <span id="amount-type-label">${selectedType === 'transfer' ? t('entry.transfer') : (selectedType === 'expense' ? t('dashboard.expense') : t('dashboard.income'))}</span>
              <span id="amount-currency">${escapeHtml(getSettings().currency)}</span>
            </div>
            <div class="amount-value ${selectedType}" id="amount-value" aria-live="polite">${escapeHtml(currencySymbol())}${localizeDigits(entry || '0')}</div>
            <p class="amount-expr" id="amount-expr" hidden></p>
          </div>
          <p class="field-error" id="amount-error" hidden>${t('dashboard.amountPositiveError')}</p>

          <div class="keypad" role="group" aria-label="${t('entry.keypadAria')}">
            ${['1', '2', '3'].map((key) => `<button class="key" type="button" data-key="${key}">${localizeDigits(key)}</button>`).join('')}
            <button class="key key-op" type="button" data-key="+" aria-label="${t('entry.plus')}">${icon('plus', 20)}</button>
            ${['4', '5', '6'].map((key) => `<button class="key" type="button" data-key="${key}">${localizeDigits(key)}</button>`).join('')}
            <button class="key key-op" type="button" data-key="-" aria-label="${t('entry.minus')}">${icon('minus', 20)}</button>
            ${['7', '8', '9'].map((key) => `<button class="key" type="button" data-key="${key}">${localizeDigits(key)}</button>`).join('')}
            <button class="key" type="button" data-key="del" aria-label="${t('entry.deleteDigit')}">⌫</button>
            <button class="key" type="button" data-key="." aria-label="${t('entry.decimalPoint')}">.</button>
            <button class="key" type="button" data-key="0">${localizeDigits('0')}</button>
            <button class="key key-op key-equals" type="button" data-key="=" aria-label="${t('entry.equals')}">=</button>
          </div>

          <div class="field">
            <label class="label" for="tx-title" id="title-label">${selectedType === 'transfer' ? t('entry.note') : t('entry.titleLabel')} <span class="field-hint">${t('dashboard.optional')}</span></label>
            <input class="input" id="tx-title" maxlength="80" autocomplete="off"
              placeholder="${selectedType === 'transfer' ? t('entry.notePlaceholder') : t('entry.titlePlaceholder')}"
              value="${escapeHtml(transfer?.note || transaction?.note || defaults.note || '')}" />
          </div>

          <div class="field" id="category-field" ${selectedType === 'transfer' ? 'hidden' : ''}>
            <span class="label">${t('entry.category')}</span>
            <div class="chips" id="category-chips" role="group" aria-label="${t('entry.category')}"></div>
            <p class="field-error" id="category-error" hidden>${t('entry.pickCategory')}</p>
          </div>

          <div id="transfer-fields" ${selectedType === 'transfer' ? '' : 'hidden'}>
            <div class="form-row">
              <div class="field">
                <label class="label" for="tr-from">${t('entry.fromWallet')}</label>
                <select class="select" id="tr-from"></select>
              </div>
              <div class="field">
                <label class="label" for="tr-to">${t('entry.toWallet')}</label>
                <select class="select" id="tr-to"></select>
              </div>
            </div>
            <div class="field">
              <label class="label" for="tr-fee">${t('entry.fee')} <span class="field-hint">${t('dashboard.optional')}</span></label>
              <input class="input" id="tr-fee" inputmode="decimal" autocomplete="off" placeholder="0"
                value="${escapeHtml(feeText)}" />
              <p class="field-hint">${t('entry.feeHint')}</p>
            </div>
            <p class="field-error" id="transfer-error" hidden></p>
          </div>

          <div id="family-fields" hidden>
            <div class="field" id="family-select-field" hidden>
              <label class="label" for="entry-family-select">${t('family.switchFamily')}</label>
              <select class="select" id="entry-family-select"></select>
            </div>
            <div class="field" id="family-wallet-field">
              <label class="label" for="family-wallet" id="family-wallet-label">${t('entry.fromWallet')}</label>
              <select class="select" id="family-wallet"></select>
              <p class="field-hint" id="family-wallet-hint">${t('family.defaultWalletHint')}</p>
            </div>
            <div class="field" id="family-paidby-field" hidden>
              <label class="label" for="family-paidby">${t('family.paidByLabel')}</label>
              <select class="select" id="family-paidby"></select>
              <p class="field-hint" id="family-paidby-hint" hidden></p>
            </div>
            <div class="field" id="family-sendto-field" hidden>
              <span class="label">${t('family.sendTo')}</span>
              <div class="chips" id="family-sendto" role="group" aria-label="${t('family.sendTo')}"></div>
              <p class="field-error" id="family-recipient-error" hidden>${t('family.pickRecipient')}</p>
            </div>
            <p class="field-error" id="family-error" hidden></p>
          </div>

          <div class="form-row">
            <div class="field" id="tx-wallet-field" ${selectedType === 'transfer' ? 'hidden' : ''}>
              <label class="label" for="tx-wallet">${t('entry.wallet')}</label>
              <select class="select" id="tx-wallet"></select>
              <p class="field-error" id="wallet-error" hidden></p>
            </div>
            <div class="field">
              <label class="label" for="tx-date">${t('entry.date')}</label>
              <input class="input" id="tx-date" type="date" max="2999-12-31"
                value="${todayInputValue(transfer?.transfer_at || transaction?.transaction_at || Date.now())}" />
            </div>
          </div>

          <div class="field" id="receipt-field" ${selectedType === 'transfer' ? 'hidden' : ''}>
            <span class="label">${t('entry.receipt')} <span class="field-hint">${t('entry.receiptHint')}</span></span>
            <div id="receipt-slot"></div>
            <input type="file" id="receipt-input" accept="image/*" class="sr-only" />
            <label class="btn" for="receipt-input" data-act="receipt-label">${icon('image', 18)} ${t('entry.attachPhoto')}</label>
          </div>

          <div class="sheet-actions">
            ${isEditing ? `<button class="btn danger" type="button" data-act="delete">${icon('trash', 18)} ${t('common.delete')}</button>` : `<button class="btn" type="button" data-act="paste-sms">${icon('copy', 17)} ${escapeHtml(t('clipboardTx.pasteAction'))}</button>`}
            <button class="btn primary" type="button" data-act="save" id="entry-save">${isEditing ? t('entry.saveChanges') : (selectedType === 'transfer' ? t('entry.transfer') : t('entry.addTitle'))}</button>
          </div>
        </div>`,
      mount: async (sheet, close) => {
        const [categoryRows, walletRows, familyStateRaw, transactionRows] = await Promise.all([
          getAll('categories'), getAll('wallets'), getFamilyState(), getAll('transactions'),
        ]);
        categories = live(categoryRows).sort((a, b) => a.name.localeCompare(b.name));
        const usageRows = live(transactionRows);
        wallets = live(walletRows);
        const familyState = familyStateRaw || {
          families: [], members: [], transactions: [], entitlements: null, queue: [],
        };
        const currentUserId = getActiveUserId();
        const familyList = activeFamilies({
          families: familyState.families, members: familyState.members, transactions: familyState.transactions,
        }).filter((family) => (
          familyState.members.some((member) => member.family_id === family.id
            && member.user_id === currentUserId && member.status === 'active')
          && isFamilyWritable(family, familyState.entitlements)
        ));
        const editingFamilyRow = editingFamily
          ? familyState.families.find((family) => family.id === transaction.family_id) || null
          : null;
        if (editingFamilyRow && transaction) {
          entry = minorToText(transaction.amount_minor, editingFamilyRow.currency);
        }

        let entryMode = 'personal';
        let personalType = selectedType === 'transfer' ? 'expense' : selectedType;
        let selectedFamilyId = '';
        let selectedActorId = currentUserId;
        let selectedRecipientId = '';
        let selectedFamilyWalletId = '';
        if (!isEditing && familyList.length) {
          const preferred = familyList.find((family) => family.id === defaults.family_id) || familyList[0];
          selectedFamilyId = preferred.id;
          if (['family-expense', 'family-income', 'family-transfer'].includes(defaults.familyMode)) {
            entryMode = defaults.familyMode;
            selectedType = entryMode === 'family-expense' ? 'expense'
              : entryMode === 'family-income' ? 'income' : 'transfer';
          }
        }

        const chips = sheet.querySelector('#category-chips');
        const walletSelect = sheet.querySelector('#tx-wallet');
        const amountEl = sheet.querySelector('#amount-value');
        const amountCurrencyEl = sheet.querySelector('#amount-currency');
        const amountTypeLabel = sheet.querySelector('#amount-type-label');
        const exprEl = sheet.querySelector('#amount-expr');
        const errorEl = sheet.querySelector('#amount-error');
        const walletError = sheet.querySelector('#wallet-error');
        const categoryError = sheet.querySelector('#category-error');
        const transferError = sheet.querySelector('#transfer-error');
        const receiptSlot = sheet.querySelector('#receipt-slot');
        const titleLabel = sheet.querySelector('#title-label');
        const titleInput = sheet.querySelector('#tx-title');
        const categoryField = sheet.querySelector('#category-field');
        const txWalletField = sheet.querySelector('#tx-wallet-field');
        const receiptField = sheet.querySelector('#receipt-field');
        const transferFields = sheet.querySelector('#transfer-fields');
        const trFrom = sheet.querySelector('#tr-from');
        const trTo = sheet.querySelector('#tr-to');
        const trFee = sheet.querySelector('#tr-fee');
        const saveBtn = sheet.querySelector('#entry-save');
        const personalTypeToggle = sheet.querySelector('#personal-type-toggle');
        const familyModeStrip = sheet.querySelector('#family-mode-strip');
        const familyFields = sheet.querySelector('#family-fields');
        const familySelectField = sheet.querySelector('#family-select-field');
        const familySelect = sheet.querySelector('#entry-family-select');
        const familyWalletField = sheet.querySelector('#family-wallet-field');
        const familyWalletLabel = sheet.querySelector('#family-wallet-label');
        const familyWalletSelect = sheet.querySelector('#family-wallet');
        const familyWalletHint = sheet.querySelector('#family-wallet-hint');
        const familyPaidByField = sheet.querySelector('#family-paidby-field');
        const familyPaidBySelect = sheet.querySelector('#family-paidby');
        const familyPaidByHint = sheet.querySelector('#family-paidby-hint');
        const familySendToField = sheet.querySelector('#family-sendto-field');
        const familySendTo = sheet.querySelector('#family-sendto');
        const familyRecipientError = sheet.querySelector('#family-recipient-error');
        const familyError = sheet.querySelector('#family-error');

        if (editingTransfer) {
          const fromWallet = wallets.find((row) => row.id === transfer.from_wallet_id);
          const fromCurrency = fromWallet ? walletCurrency(fromWallet) : undefined;
          entry = minorToText(transfer.amount_minor, fromCurrency);
          feeText = minorToText(transfer.fee_minor || 0, fromCurrency);
          trFee.value = feeText;
        }

        if (!selectedCategory) {
          selectedCategory = sortCategoriesByUsage(categories, usageRows, selectedType)[0]?.id || '';
        }

        function walletLabel(wallet) {
          const code = walletCurrency(wallet);
          const suffix = wallet.type === 'bank' || wallet.type === 'card' ? ` (${code})` : '';
          return `${translateWalletName(wallet)}${suffix}`;
        }

        function walletOptions(selectedId, pool = wallets) {
          return pool.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === selectedId ? 'selected' : ''}>${escapeHtml(walletLabel(wallet))}</option>`).join('');
        }

        function isFamilyMode() {
          return entryMode !== 'personal';
        }

        function currentFamily() {
          return familyList.find((family) => family.id === selectedFamilyId) || null;
        }

        function currentFamilyMembers() {
          return familyMembersById({
            families: familyState.families, members: familyState.members, transactions: familyState.transactions,
          }, selectedFamilyId);
        }

        function currentMember() {
          return familyState.members.find((member) => (
            member.family_id === selectedFamilyId && member.user_id === currentUserId && member.status === 'active'
          )) || null;
        }

        function eligibleFamilyWallets(family) {
          if (!family) return [];
          return wallets.filter((wallet) => (
            String(wallet.currency || '').toUpperCase() !== 'MRT' && walletCurrency(wallet) === family.currency
          ));
        }

        let fromId = transfer?.from_wallet_id || defaults.from_wallet_id || wallets.find((w) => w.is_default)?.id || wallets[0]?.id || '';
        let toId = transfer?.to_wallet_id || defaults.to_wallet_id || '';

        function paintTransferTo() {
          const fromWallet = wallets.find((row) => row.id === trFrom.value);
          const currency = fromWallet ? walletCurrency(fromWallet) : getSettings().currency;
          const options = wallets.filter((wallet) => wallet.id !== trFrom.value && walletCurrency(wallet) === currency);
          if (!options.some((wallet) => wallet.id === toId)) {
            const preferred = wallets.find((wallet) => wallet.id === toId && wallet.id !== trFrom.value);
            toId = preferred ? preferred.id : (options[0]?.id || '');
          }
          trTo.innerHTML = options.length
            ? walletOptions(toId)
            : `<option value="">${t('entry.noOtherWallet')}</option>`;
        }

        function paintTransferWallets() {
          if (!wallets.length) {
            trFrom.innerHTML = `<option value="">${t('entry.noWallet')}</option>`;
            trTo.innerHTML = `<option value="">${t('entry.noWallet')}</option>`;
            return;
          }
          if (!wallets.some((wallet) => wallet.id === fromId)) fromId = wallets[0].id;
          trFrom.innerHTML = walletOptions(fromId);
          trFrom.value = fromId;
          paintTransferTo();
          trTo.value = toId;
        }

        function paintCategories() {
          if (selectedType === 'transfer') return;
          const list = sortCategoriesByUsage(categories, usageRows, selectedType);
          if (!list.some((category) => category.id === selectedCategory)) {
            selectedCategory = list[0]?.id || '';
          }
          chips.innerHTML = categoryChips(list, selectedCategory);
        }

        function paintWallets() {
          const pool = editingFamilyRow
            ? wallets.filter((wallet) => (
              String(wallet.currency || '').toUpperCase() !== 'MRT'
              && walletCurrency(wallet) === editingFamilyRow.currency
            ))
            : wallets;
          const preferred = transaction?.wallet_id || pool.find((w) => w.is_default)?.id || pool[0]?.id || '';
          walletSelect.innerHTML = pool.length
            ? walletOptions(preferred, pool)
            : `<option value="">${t('entry.noWallet')}</option>`;
        }

        function selectedWalletCurrency() {
          const wallet = wallets.find((row) => row.id === walletSelect.value);
          return wallet ? walletCurrency(wallet) : getSettings().currency;
        }

        function activeCurrency() {
          if (isFamilyMode()) {
            const family = currentFamily();
            if (family) return family.currency;
          }
          if (editingFamilyRow) return editingFamilyRow.currency;
          if (selectedType === 'transfer') {
            const wallet = wallets.find((row) => row.id === trFrom.value);
            return wallet ? walletCurrency(wallet) : getSettings().currency;
          }
          return selectedWalletCurrency();
        }

        function paintFamilyModes() {
          if (isEditing || !familyList.length) {
            familyModeStrip.hidden = true;
            return;
          }
          familyModeStrip.hidden = false;
          const modes = [
            ['personal', t('entry.modePersonal')],
            ['family-expense', t('entry.modeFamilyExpense')],
            ['family-income', t('entry.modeFamilyIncome')],
            ['family-transfer', t('entry.modeFamilyTransfer')],
          ];
          familyModeStrip.innerHTML = modes.map(([id, label]) => `
            <button class="seg" type="button" data-entry-mode="${id}" aria-pressed="${entryMode === id}">${escapeHtml(label)}</button>`).join('');
          familyModeStrip.querySelectorAll('[data-entry-mode]').forEach((button) => {
            button.addEventListener('click', () => {
              entryMode = button.dataset.entryMode;
              if (entryMode === 'personal') {
                selectedType = personalType;
              } else {
                selectedType = entryMode === 'family-expense' ? 'expense'
                  : entryMode === 'family-income' ? 'income' : 'transfer';
              }
              selectedCategory = '';
              familyModeStrip.querySelectorAll('[data-entry-mode]').forEach((b) => {
                b.setAttribute('aria-pressed', String(b === button));
              });
              paintCategories();
              paintFamily();
              paintAmount();
              updateMode();
            });
          });
        }

        function paintFamily() {
          const family = currentFamily();
          if (!isFamilyMode() || !family) {
            familyFields.hidden = true;
            return;
          }
          familyFields.hidden = false;
          if (familyList.length > 1) {
            familySelectField.hidden = false;
            familySelect.innerHTML = familyList.map((row) => `
              <option value="${escapeHtml(row.id)}" ${row.id === selectedFamilyId ? 'selected' : ''}>${escapeHtml(row.name)}</option>`).join('');
            familySelect.value = selectedFamilyId;
          } else {
            familySelectField.hidden = true;
          }

          const members = currentFamilyMembers();
          const selfMember = currentMember();
          const eligible = eligibleFamilyWallets(family);
          const preferredWallet = selfMember?.default_wallet_id;
          if (!eligible.some((wallet) => wallet.id === selectedFamilyWalletId)) {
            selectedFamilyWalletId = eligible.some((wallet) => wallet.id === preferredWallet)
              ? preferredWallet
              : (eligible.find((wallet) => wallet.is_default)?.id || eligible[0]?.id || '');
          }
          familyWalletSelect.innerHTML = eligible.length
            ? walletOptions(selectedFamilyWalletId, eligible)
            : `<option value="">${t('family.noMatchingWallet')}</option>`;
          familyWalletSelect.value = selectedFamilyWalletId;

          const role = family.role || selfMember?.role || 'member';
          const canDelegate = ['owner', 'admin'].includes(role);
          const actorOptions = members.filter((member) => (
            member.user_id === currentUserId
            || (canDelegate && Number(member.allow_delegate_entry) === 1)
          ));
          if (!actorOptions.some((member) => member.user_id === selectedActorId)) {
            selectedActorId = currentUserId;
          }
          const showPaidBy = selectedType !== 'transfer' && canDelegate && actorOptions.length > 1;
          familyPaidByField.hidden = !showPaidBy;
          if (showPaidBy) {
            familyPaidBySelect.innerHTML = actorOptions.map((member) => `
              <option value="${escapeHtml(member.user_id)}" ${member.user_id === selectedActorId ? 'selected' : ''}>${escapeHtml(memberDisplayName(member))}${member.user_id === currentUserId ? ` (${t('family.you')})` : ''}</option>`).join('');
            familyPaidBySelect.value = selectedActorId;
          }
          const delegated = selectedType !== 'transfer' && selectedActorId !== currentUserId;
          familyWalletField.hidden = delegated;
          familyWalletLabel.textContent = selectedType === 'transfer' ? t('entry.fromWallet') : t('entry.wallet');
          familyWalletHint.hidden = delegated;
          familyWalletHint.textContent = selectedType === 'transfer'
            ? t('family.transferWalletHint')
            : t('family.defaultWalletHint');
          familyPaidByHint.hidden = !delegated;
          if (delegated) {
            const actor = members.find((member) => member.user_id === selectedActorId);
            familyPaidByHint.textContent = t('family.delegateWalletHint', { name: memberDisplayName(actor) });
          }

          const showSendTo = selectedType === 'transfer';
          familySendToField.hidden = !showSendTo;
          if (showSendTo) {
            const recipients = members.filter((member) => member.user_id !== currentUserId);
            if (!recipients.some((member) => member.user_id === selectedRecipientId)) {
              selectedRecipientId = recipients[0]?.user_id || '';
            }
            familySendTo.innerHTML = recipients.length
              ? recipients.map((member) => `
                <button class="chip" type="button" data-family-recipient="${escapeHtml(member.user_id)}"
                  aria-pressed="${member.user_id === selectedRecipientId}">${escapeHtml(memberDisplayName(member))}</button>`).join('')
              : `<p class="field-hint">${t('family.noOtherMembers')}</p>`;
          }
        }

        /** Parts to add up: the keys already pressed plus the number in progress. */
        function currentParts() {
          const parts = entry !== '' ? [...tokens, entry] : [...tokens];
          while (parts.length && (parts[parts.length - 1] === '+' || parts[parts.length - 1] === '-')) parts.pop();
          return parts;
        }

        function paintAmount() {
          const parts = currentParts();
          const currency = activeCurrency();
          amountCurrencyEl.textContent = currency;
          if (tokens.length) {
            const total = expressionMinor(parts, currency);
            amountEl.textContent = fmtMoney(total, { currency });
            exprEl.hidden = false;
            exprEl.textContent = `${localizeDigits(parts.join(' '))} = ${fmtMoney(total, { currency })}`;
          } else {
            amountEl.textContent = `${currencySymbol(currency)}${localizeDigits(entry || '0')}`;
            exprEl.hidden = true;
          }
          amountEl.classList.toggle('income', selectedType === 'income');
          amountEl.classList.toggle('expense', selectedType === 'expense');
          amountEl.classList.toggle('transfer', selectedType === 'transfer');
        }

        function updateMode() {
          const isTransfer = selectedType === 'transfer';
          const familyMode = isFamilyMode();
          const noteOnly = isTransfer || editingFamilyTransfer;
          personalTypeToggle.hidden = familyMode || editingFamily;
          categoryField.hidden = isTransfer || editingFamilyTransfer;
          txWalletField.hidden = isTransfer || familyMode;
          receiptField.hidden = isTransfer && !familyMode && !editingFamilyTransfer;
          transferFields.hidden = !isTransfer || familyMode;
          if (familyMode) paintFamily();
          else familyFields.hidden = true;
          titleLabel.innerHTML = `${noteOnly ? t('entry.note') : t('entry.titleLabel')} <span class="field-hint">${t('dashboard.optional')}</span>`;
          titleInput.placeholder = noteOnly ? t('entry.notePlaceholder') : t('entry.titlePlaceholder');
          if (familyMode) {
            amountTypeLabel.textContent = entryMode === 'family-expense' ? t('entry.modeFamilyExpense')
              : entryMode === 'family-income' ? t('entry.modeFamilyIncome') : t('entry.modeFamilyTransfer');
          } else if (editingFamilyTransfer) {
            amountTypeLabel.textContent = t('entry.transfer');
          } else {
            amountTypeLabel.textContent = isTransfer
              ? t('entry.transfer')
              : (selectedType === 'expense' ? t('dashboard.expense') : t('dashboard.income'));
          }
          if (!isEditing) {
            saveBtn.textContent = familyMode
              ? (isTransfer ? t('family.transfer') : t('family.addEntry'))
              : (isTransfer ? t('entry.transfer') : t('entry.addTitle'));
          }
          errorEl.hidden = true;
          walletError.hidden = true;
          transferError.hidden = true;
          familyError.hidden = true;
          familyRecipientError.hidden = true;
        }

        async function paintReceipt() {
          if (objectUrl) {
            URL.revokeObjectURL(objectUrl);
            objectUrl = null;
          }
          if (pendingBlob) {
            objectUrl = URL.createObjectURL(pendingBlob);
            receiptSlot.innerHTML = receiptPreview(objectUrl, t('entry.selectedReceipt'));
          } else if (receiptKey && !receiptKey.startsWith('loc_')) {
            receiptSlot.innerHTML = receiptPreview(receiptUrl(receiptKey), t('entry.savedReceipt'));
          } else if (receiptKey) {
            const local = await getLocalFile(receiptKey);
            if (local) {
              objectUrl = URL.createObjectURL(local.blob);
              receiptSlot.innerHTML = receiptPreview(objectUrl, t('entry.savedReceipt'));
            } else {
              receiptSlot.innerHTML = `<p class="field-hint">${t('entry.storedLocally')}</p>`;
            }
          } else {
            receiptSlot.innerHTML = '';
          }
        }

        paintFamilyModes();
        paintCategories();
        paintWallets();
        paintTransferWallets();
        paintFamily();
        paintAmount();
        updateMode();
        walletSelect.addEventListener('change', paintAmount);
        familySelect.addEventListener('change', () => {
          selectedFamilyId = familySelect.value;
          selectedActorId = currentUserId;
          selectedRecipientId = '';
          selectedFamilyWalletId = '';
          selectedCategory = '';
          paintCategories();
          paintFamily();
          paintAmount();
          updateMode();
        });
        familyWalletSelect.addEventListener('change', () => {
          selectedFamilyWalletId = familyWalletSelect.value;
          paintAmount();
        });
        familyPaidBySelect.addEventListener('change', () => {
          selectedActorId = familyPaidBySelect.value;
          paintFamily();
          paintAmount();
          updateMode();
        });
        familySendTo.addEventListener('click', (event) => {
          const button = event.target.closest('[data-family-recipient]');
          if (!button) return;
          selectedRecipientId = button.dataset.familyRecipient;
          familySendTo.querySelectorAll('[data-family-recipient]').forEach((b) => {
            b.setAttribute('aria-pressed', String(b === button));
          });
          familyRecipientError.hidden = true;
        });
        trFrom.addEventListener('change', () => {
          fromId = trFrom.value;
          paintTransferTo();
          trTo.value = toId;
          transferError.hidden = true;
          paintAmount();
        });
        trTo.addEventListener('change', () => {
          toId = trTo.value;
          transferError.hidden = true;
        });
        trFee.addEventListener('input', () => { transferError.hidden = true; });
        await paintReceipt();

        sheet.querySelectorAll('[data-type]').forEach((button) => {
          button.addEventListener('click', () => {
            selectedType = button.dataset.type;
            personalType = selectedType;
            sheet.querySelectorAll('[data-type]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
            paintCategories();
            paintAmount();
            updateMode();
          });
        });

        chips.addEventListener('click', (event) => {
          const button = event.target.closest('[data-category]');
          if (!button) return;
          selectedCategory = button.dataset.category;
          chips.querySelectorAll('[data-category]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
          categoryError.hidden = true;
        });

        sheet.querySelector('.keypad').addEventListener('click', (event) => {
          const key = event.target.closest('[data-key]')?.dataset.key;
          if (!key) return;
          errorEl.hidden = true;
          if (key === 'del') {
            if (entry) entry = entry.slice(0, -1);
            else if (tokens.length) {
              const last = tokens.pop();
              if (last !== '+' && last !== '-') entry = last;
            }
          } else if (key === '+' || key === '-') {
            if (entry) {
              tokens.push(entry);
              entry = '';
              tokens.push(key);
            } else if (tokens.length) {
              tokens[tokens.length - 1] = key;
            }
          } else if (key === '=') {
            const total = expressionMinor(currentParts(), activeCurrency());
            entry = minorToText(total, activeCurrency());
            tokens = [];
          } else if (key === '.') {
            if (!entry.includes('.')) entry = entry ? `${entry}.` : '0.';
          } else {
            const decimals = currencyInfo(activeCurrency()).decimals;
            if (entry.includes('.') && entry.split('.')[1].length >= decimals) return;
            if (entry === '0') entry = key;
            else if (entry.replace(/\D/g, '').length < 9) entry += key;
          }
          paintAmount();
        });

        sheet.querySelector('#receipt-input').addEventListener('change', async (event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          if (!file.type.startsWith('image/')) {
            toast(t('entry.notImage'), 'error');
            return;
          }
          if (file.size > 8 * 1024 * 1024) {
            toast(t('entry.tooBig'), 'error');
            return;
          }
          pendingBlob = file;
          await paintReceipt();
        });

        receiptSlot.addEventListener('click', (event) => {
          if (!event.target.closest('[data-act="remove-receipt"]')) return;
          pendingBlob = null;
          receiptKey = '';
          paintReceipt();
        });

        sheet.querySelector('[data-act="close"]').addEventListener('click', close);
        sheet.querySelector('[data-act="paste-sms"]')?.addEventListener('click', () => {
          import('../clipboard-tx.js').then(({ openManualPasteSms }) => openManualPasteSms()).catch(() => {});
        });

        sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
          const saveButton = event.currentTarget;
          const currency = activeCurrency();
          const minor = expressionMinor(currentParts(), currency);
          if (!minor || minor <= 0) {
            errorEl.hidden = false;
            amountEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
            return;
          }
          const dialogDate = sheet.querySelector('#tx-date').value;

          if (isFamilyMode()) {
            const family = currentFamily();
            familyError.hidden = true;
            familyRecipientError.hidden = true;
            if (!family) {
              familyError.textContent = t('family.pickFamily');
              familyError.hidden = false;
              return;
            }
            const members = currentFamilyMembers();
            const selfMember = currentMember();
            const isTransfer = selectedType === 'transfer';
            const transactionAt = dialogDate ? inputValueToMs(dialogDate) : Date.now();
            if (isTransfer) {
              const recipient = members.find((member) => member.user_id === selectedRecipientId);
              if (!recipient) {
                familyRecipientError.textContent = t('family.pickRecipient');
                familyRecipientError.hidden = false;
                return;
              }
              const wallet = eligibleFamilyWallets(family).find((row) => row.id === selectedFamilyWalletId);
              if (!wallet) {
                familyError.textContent = t('family.noMatchingWallet');
                familyError.hidden = false;
                return;
              }
              const data = await balanceData();
              const bucket = walletBalances(data).find((item) => item.wallet.id === wallet.id);
              const available = bucket ? bucket.balance : 0;
              if (minor > available) {
                familyError.textContent = t('entry.notEnoughBalance', {
                  wallet: translateWalletName(wallet),
                  balance: fmtWalletMoney(available, family.currency),
                });
                familyError.hidden = false;
                return;
              }
              setBusy(saveButton, true, t('entry.transferring'));
              try {
                if (pendingBlob) receiptKey = await saveLocalFile(pendingBlob);
                await queueFamilyTransaction({
                  family,
                  member: selfMember,
                  kind: 'transfer',
                  amountMinor: minor,
                  walletId: wallet.id,
                  counterpartyMember: recipient,
                  actorMember: selfMember,
                  note: titleInput.value.trim() || null,
                  receiptKey: receiptKey || null,
                  transactionAt,
                });
                window.dispatchEvent(new Event('wp:changed'));
                close();
                toast(t('family.transferSaved'));
                resolve();
              } catch (error) {
                setBusy(saveButton, false);
                familyError.textContent = error.message;
                familyError.hidden = false;
              }
              return;
            }

            if (!selectedCategory) {
              categoryError.hidden = false;
              return;
            }
            const delegated = selectedActorId !== currentUserId;
            const actor = members.find((member) => member.user_id === selectedActorId) || selfMember;
            if (!actor) {
              familyError.textContent = t('family.pickPaidBy');
              familyError.hidden = false;
              return;
            }
            if (!delegated) {
              const wallet = eligibleFamilyWallets(family).find((row) => row.id === selectedFamilyWalletId);
              if (!wallet) {
                familyError.textContent = t('family.noMatchingWallet');
                familyError.hidden = false;
                return;
              }
              if (selectedType === 'expense') {
                const data = await balanceData();
                const bucket = walletBalances(data).find((item) => item.wallet.id === wallet.id);
                const available = bucket ? bucket.balance : 0;
                if (minor > available) {
                  familyError.textContent = t('entry.notEnoughBalance', {
                    wallet: translateWalletName(wallet),
                    balance: fmtWalletMoney(available, family.currency),
                  });
                  familyError.hidden = false;
                  return;
                }
              }
            }
            const category = categories.find((row) => row.id === selectedCategory) || null;
            setBusy(saveButton, true, t('entry.adding'));
            try {
              if (pendingBlob) receiptKey = await saveLocalFile(pendingBlob);
              await queueFamilyTransaction({
                family,
                member: selfMember,
                kind: selectedType,
                amountMinor: minor,
                category,
                walletId: delegated ? null : selectedFamilyWalletId,
                actorMember: actor,
                note: titleInput.value.trim() || null,
                receiptKey: receiptKey || null,
                transactionAt,
              });
              window.dispatchEvent(new Event('wp:changed'));
              close();
              toast(t('family.entrySaved'));
              resolve();
            } catch (error) {
              setBusy(saveButton, false);
              familyError.textContent = error.message;
              familyError.hidden = false;
            }
            return;
          }

          if (selectedType === 'transfer') {
            transferError.hidden = true;
            const from = wallets.find((row) => row.id === trFrom.value);
            const to = wallets.find((row) => row.id === trTo.value);
            if (!from || !to) {
              transferError.textContent = t('entry.transferPickWallets');
              transferError.hidden = false;
              return;
            }
            if (from.id === to.id) {
              transferError.textContent = t('entry.transferDifferentWallets');
              transferError.hidden = false;
              return;
            }
            if (walletCurrency(from) !== walletCurrency(to)) {
              transferError.textContent = t('entry.transferSameCurrency');
              transferError.hidden = false;
              return;
            }
            const feeMinor = trFee.value.trim() ? parseAmountToMinor(trFee.value, currency) : 0;
            if (feeMinor < 0) {
              transferError.textContent = t('entry.feeNegative');
              transferError.hidden = false;
              return;
            }
            const data = await balanceData();
            const bucket = walletBalances(data).find((item) => item.wallet.id === from.id);
            let available = bucket ? bucket.balance : 0;
            if (transfer && transfer.from_wallet_id === from.id) {
              available += (Number(transfer.amount_minor) || 0) + (Number(transfer.fee_minor) || 0);
            }
            if (minor + feeMinor > available) {
              transferError.textContent = t('entry.notEnoughBalance', {
                wallet: translateWalletName(from),
                balance: fmtWalletMoney(available, currency),
              });
              transferError.hidden = false;
              return;
            }
            setBusy(saveButton, true, isEditing ? t('common.saving') : t('entry.transferring'));
            try {
              const row = {
                ...(transfer || {}),
                from_wallet_id: from.id,
                to_wallet_id: to.id,
                amount_minor: minor,
                fee_minor: feeMinor,
                note: titleInput.value.trim() || null,
                transfer_at: dialogDate ? inputValueToMs(dialogDate, transfer?.transfer_at) : Date.now(),
              };
              await putRow('transfers', row);
              window.dispatchEvent(new Event('wp:changed'));
              close();
              toast(transfer ? t('entry.transferUpdated') : t('entry.transferSaved'));
              resolve(row);
            } catch (error) {
              setBusy(saveButton, false);
              toast(t('common.couldNotSave', { message: error.message }), 'error');
            }
            return;
          }

          if (!selectedCategory && !editingFamilyTransfer) {
            categoryError.hidden = false;
            return;
          }
          walletError.hidden = true;
          // An expense may not take a wallet below zero.
          if (selectedType === 'expense' && walletSelect.value) {
            const walletId = walletSelect.value;
            const data = await balanceData();
            const bucket = walletBalances(data).find((item) => item.wallet.id === walletId);
            // When an expense is edited, its own amount is still free to use.
            const own = transaction && transaction.type === 'expense' && transaction.wallet_id === walletId
              ? Number(transaction.amount_minor) || 0
              : 0;
            const available = (bucket ? bucket.balance : 0) + own;
            if (minor > available) {
              const wallet = wallets.find((row) => row.id === walletId);
              walletError.textContent = t('entry.notEnoughBalance', {
                wallet: wallet ? translateWalletName(wallet) : '',
                balance: fmtWalletMoney(available, activeCurrency()),
              });
              walletError.hidden = false;
              return;
            }
          }
          if (editingFamily) {
            setBusy(saveButton, true, t('common.saving'));
            try {
              if (pendingBlob) receiptKey = await saveLocalFile(pendingBlob);
              const updates = {
                amount_minor: minor,
                note: titleInput.value.trim() || null,
                receipt_key: receiptKey || null,
                transaction_at: dialogDate ? inputValueToMs(dialogDate, transaction.transaction_at) : Date.now(),
                wallet_id: walletSelect.value || null,
              };
              if (!editingFamilyTransfer) {
                updates.category_id = selectedCategory;
                updates.category_name_snapshot = categories.find((row) => row.id === selectedCategory)?.name || null;
              }
              await queueFamilyUpdateForMirror({ transaction, updates });
              await removeOldReceipt();
              window.dispatchEvent(new Event('wp:changed'));
              close();
              toast(t('family.entryUpdated'));
              resolve();
            } catch (error) {
              setBusy(saveButton, false);
              toast(t('common.couldNotSave', { message: error.message }), 'error');
            }
            return;
          }
          setBusy(saveButton, true, transaction ? t('common.saving') : t('entry.adding'));
          try {
            const txAt = dialogDate ? inputValueToMs(dialogDate, transaction?.transaction_at) : Date.now();
            if (selectedType === 'expense' && selectedCategory === MRT_RECHARGE_CATEGORY) {
              const mrtDuplicate = await findDuplicateMrtTopUp({
                amountMinor: minor,
                transactionAt: txAt,
                excludeId: transaction?.id || null,
              });
              if (mrtDuplicate) {
                closeSheet();
                toast(t('entry.duplicateEntry'));
                resolve(null);
                return;
              }
            }
            if (pendingBlob) {
              receiptKey = await saveLocalFile(pendingBlob);
            }
            const row = {
              ...(transaction || {}),
              type: selectedType,
              category_id: selectedCategory,
              wallet_id: walletSelect.value || null,
              amount_minor: minor,
              note: titleInput.value.trim() || null,
              receipt_key: receiptKey || null,
              transaction_at: txAt,
              is_pending: 0,
            };
            await putRow('transactions', row);
            await syncMrtCard(transaction || null, row);
            await removeOldReceipt();
            window.dispatchEvent(new Event('wp:changed'));
            close();
            toast(transaction ? t('entry.updated') : t('entry.added'));
            resolve(row);
          } catch (error) {
            setBusy(saveButton, false);
            toast(t('common.couldNotSave', { message: error.message }), 'error');
          }
        });

        sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
          if (!isEditing) return;
          const { confirmSheet } = await import('../ui.js');
          const ok = await confirmSheet({
            title: editingTransfer ? t('entry.transferDeleteTitle') : t('entry.deleteTitle'),
            message: editingTransfer ? t('entry.transferDeleteMessage') : t('entry.deleteMessage'),
            confirmLabel: t('common.delete'),
            danger: true,
          });
          if (!ok) return;
          if (editingTransfer) {
            await softDeleteRow('transfers', transfer.id);
            window.dispatchEvent(new Event('wp:changed'));
            closeSheet();
            toast(t('entry.transferDeleted'));
            resolve(null);
            return;
          }
          if (editingFamily) {
            try {
              await queueFamilyDelete({ familyId: transaction.family_id, txId: transaction.family_tx_id });
              window.dispatchEvent(new Event('wp:changed'));
              closeSheet();
              toast(t('family.entryDeleted'));
              resolve(null);
            } catch (error) {
              toast(error.message, 'error');
            }
            return;
          }
          await softDeleteRow('transactions', transaction.id);
          await syncMrtCard(transaction, null);
          if (transaction.receipt_key) await deleteReceipt(transaction.receipt_key);
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('entry.deleted'));
          resolve(null);
        });
      },
    }).then(() => {
      openEntry = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve();
    });
    openEntry = true;
  });
}

/** Read-only transfer detail, reached from Home and Activity. */
export async function openTransferDetail(transfer) {
  const wallets = live(await getAll('wallets'));
  const from = wallets.find((row) => row.id === transfer.from_wallet_id);
  const to = wallets.find((row) => row.id === transfer.to_wallet_id);
  const currency = from ? walletCurrency(from) : undefined;
  const fee = Number(transfer.fee_minor) || 0;
  const fromName = from ? translateWalletName(from) : t('entry.unknownWallet');
  const toName = to ? translateWalletName(to) : t('entry.unknownWallet');

  return openSheet({
    title: t('entry.transferDetailsTitle'),
    render: () => `
      <div class="sheet-head">
        <div>
          <p class="field-hint">${escapeHtml(fmtDate(transfer.transfer_at, 'long'))}</p>
          <h2 class="sheet-title">${t('entry.transferDetailsTitle')}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="amount-box">
          <div class="amount-type"><span>${t('entry.transfer')}</span><span>${escapeHtml(fmtDate(transfer.transfer_at))}</span></div>
          <div class="amount-value transfer">${fmtMoney(transfer.amount_minor, { currency })}</div>
          ${fee > 0 ? `<p class="field-hint">${t('entry.fee')}: ${fmtMoney(fee, { currency })}</p>` : ''}
        </div>
        <div class="field">
          <span class="label">${t('entry.fromTo')}</span>
          <p>${escapeHtml(fromName)} ${icon('arrowRight', 16)} ${escapeHtml(toName)}</p>
        </div>
        ${transfer.note ? `<div class="field"><span class="label">${t('entry.note')}</span><p>${escapeHtml(transfer.note)}</p></div>` : ''}
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.close')}</button>
          <button class="btn primary" type="button" data-act="edit">${t('common.edit')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      sheet.querySelector('[data-act="edit"]').addEventListener('click', () => {
        close();
        openEntrySheet({ transfer });
      });
    },
  });
}

/** Read-only detail, reached by tapping a row in Activity. */
export async function openTransactionDetail(transaction) {
  const [categories, wallets] = await Promise.all([getAll('categories'), getAll('wallets')]);
  const category = categories.find((row) => row.id === transaction.category_id);
  const wallet = wallets.find((row) => row.id === transaction.wallet_id);
  let receiptHtml = '';
  if (transaction.receipt_key) {
    if (transaction.receipt_key.startsWith('loc_')) {
      const local = await getLocalFile(transaction.receipt_key);
      if (local) {
        const url = URL.createObjectURL(local.blob);
        receiptHtml = `<img class="receipt-image" src="${url}" alt="${t('entry.receiptAlt')}" />`;
      }
    } else {
      receiptHtml = `<img class="receipt-image" src="${escapeHtml(receiptUrl(transaction.receipt_key))}" alt="${t('entry.receiptAlt')}" loading="lazy" />`;
    }
  }

  return openSheet({
    title: t('entry.detailsTitle'),
    render: (close) => `
      <div class="sheet-head">
        <div>
          <p class="field-hint">${escapeHtml(fmtDate(transaction.transaction_at, 'long'))}${wallet ? ` · ${escapeHtml(translateWalletName(wallet))}` : ''}</p>
          <h2 class="sheet-title sheet-title-lg">${escapeHtml(category ? translateCategoryName(category) : t('entry.transaction'))}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="amount-box">
          <div class="amount-type"><span>${transaction.type === 'income' ? t('dashboard.income') : t('dashboard.expense')}</span><span>${escapeHtml(fmtDate(transaction.transaction_at))}</span></div>
          <div class="amount-value ${transaction.type}">${fmtMoney(transaction.amount_minor, { currency: wallet ? walletCurrency(wallet) : undefined })}</div>
        </div>
        ${transaction.note ? `<div class="field"><span class="label">${t('entry.titleLabel')}</span><p>${escapeHtml(transaction.note)}</p></div>` : ''}
        ${receiptHtml}
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.close')}</button>
          <button class="btn primary" type="button" data-act="edit">${t('common.edit')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      sheet.querySelector('[data-act="edit"]').addEventListener('click', () => {
        close();
        openEntrySheet({ transaction });
      });
    },
  });
}
