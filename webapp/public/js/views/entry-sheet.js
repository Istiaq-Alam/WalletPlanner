/**
 * Quick add / edit sheet.
 * A custom keypad keeps amount entry one-handed; everything else is optional
 * except the amount itself. Receipts are stored locally first and uploaded to
 * R2 by the sync engine.
 */

import {
  getAll, putRow, softDeleteRow, saveLocalFile, getLocalFile, getSettings,
} from '../db-offline.js';
import {
  escapeHtml, fmtMoney, fmtDate, icon, openSheet, closeSheet, toast, setBusy,
  todayInputValue, inputValueToMs, parseAmountToMinor, currencySymbol, currencyInfo,
} from '../ui.js';
import { deleteReceipt, receiptUrl } from '../api.js';

let openEntry = null;
export function isEntryOpen() {
  return Boolean(openEntry);
}

function currentAmountText(transaction) {
  if (!transaction) return '';
  const settings = getSettings();
  const decimals = settings.currency === 'JPY' || settings.currency === 'IDR' ? 0 : 2;
  return (Number(transaction.amount_minor) / 10 ** decimals).toFixed(decimals);
}

function minorToText(minor) {
  const decimals = currencyInfo(getSettings().currency).decimals;
  return (Number(minor) / 10 ** decimals).toFixed(decimals);
}

/** Sum the keypad parts, e.g. ['60', '+', '90'] -> 150.00 in minor units. */
function expressionMinor(parts) {
  let total = null;
  let sign = 1;
  for (const part of parts) {
    if (part === '+') { sign = 1; continue; }
    if (part === '-') { sign = -1; continue; }
    const value = parseAmountToMinor(part);
    total = total === null ? sign * value : total + sign * value;
    sign = 1;
  }
  return total ?? 0;
}

function categoryChips(categories, activeId) {
  return categories.map((category) => `
    <button class="chip" type="button" data-category="${escapeHtml(category.id)}"
      aria-pressed="${category.id === activeId}">
      ${icon(category.icon_key, 16)}${escapeHtml(category.name)}
    </button>`).join('');
}

function receiptPreview(url, label) {
  return `<div class="receipt-preview">
    <img src="${escapeHtml(url)}" alt="${escapeHtml(label)}" />
    <button class="btn sm" type="button" data-act="remove-receipt">Remove</button>
  </div>`;
}

export function openEntrySheet({ transaction = null, type = 'expense', defaults = {} } = {}) {
  return new Promise((resolve) => {
    let categories = [];
    let wallets = [];
    let selectedType = transaction?.type || type;
    let selectedCategory = transaction?.category_id || defaults.category_id || '';
    let entry = currentAmountText(transaction);
    let tokens = [];
    let receiptKey = transaction?.receipt_key || '';
    let objectUrl = null;
    let pendingBlob = null;

    openSheet({
      title: transaction ? 'Edit transaction' : 'Add transaction',
      render: () => `
        <div class="sheet-head">
          <div>
            <h2 class="sheet-title">${transaction ? 'Edit transaction' : 'Add transaction'}</h2>
            <p class="field-hint">${transaction ? 'Saved changes apply straight away.' : 'Amount is the only required field.'}</p>
          </div>
          <button class="icon-btn" type="button" data-act="close" aria-label="Close">
            ${icon('close')}
          </button>
        </div>
        <div class="sheet-body">
          <div class="segmented segmented-wide" role="group" aria-label="Transaction type">
            <button class="seg" type="button" data-type="expense" aria-pressed="${selectedType === 'expense'}">Expense</button>
            <button class="seg" type="button" data-type="income" aria-pressed="${selectedType === 'income'}">Income</button>
          </div>

          <div class="amount-box">
            <div class="amount-type">
              <span>${selectedType === 'expense' ? 'Expense' : 'Income'}</span>
              <span>${escapeHtml(getSettings().currency)}</span>
            </div>
            <div class="amount-value ${selectedType}" id="amount-value" aria-live="polite">${escapeHtml(currencySymbol())}${entry || '0'}</div>
            <p class="amount-expr" id="amount-expr" hidden></p>
          </div>
          <p class="field-error" id="amount-error" hidden>Enter an amount greater than zero.</p>

          <div class="keypad" role="group" aria-label="Amount keypad. Use plus or minus to add several amounts.">
            ${['1', '2', '3'].map((key) => `<button class="key" type="button" data-key="${key}">${key}</button>`).join('')}
            <button class="key key-op" type="button" data-key="+" aria-label="Plus">${icon('plus', 20)}</button>
            ${['4', '5', '6'].map((key) => `<button class="key" type="button" data-key="${key}">${key}</button>`).join('')}
            <button class="key key-op" type="button" data-key="-" aria-label="Minus">${icon('minus', 20)}</button>
            ${['7', '8', '9'].map((key) => `<button class="key" type="button" data-key="${key}">${key}</button>`).join('')}
            <button class="key" type="button" data-key="del" aria-label="Delete last digit">⌫</button>
            <button class="key" type="button" data-key="." aria-label="decimal point">.</button>
            <button class="key" type="button" data-key="0">0</button>
            <button class="key key-op key-equals" type="button" data-key="=" aria-label="Equals">=</button>
          </div>

          <div class="field">
            <label class="label" for="tx-title">Title <span class="field-hint">(optional)</span></label>
            <input class="input" id="tx-title" maxlength="80" autocomplete="off"
              placeholder="e.g. Lunch with Ana" value="${escapeHtml(transaction?.note || defaults.note || '')}" />
          </div>

          <div class="field">
            <span class="label">Category</span>
            <div class="chips" id="category-chips" role="group" aria-label="Category"></div>
            <p class="field-error" id="category-error" hidden>Pick a category.</p>
          </div>

          <div class="form-row">
            <div class="field">
              <label class="label" for="tx-wallet">Wallet</label>
              <select class="select" id="tx-wallet"></select>
            </div>
            <div class="field">
              <label class="label" for="tx-date">Date</label>
              <input class="input" id="tx-date" type="date" max="2999-12-31"
                value="${transaction ? todayInputValue(transaction.transaction_at) : todayInputValue()}" />
            </div>
          </div>

          <div class="field">
            <span class="label">Receipt <span class="field-hint">(image, optional)</span></span>
            <div id="receipt-slot"></div>
            <input type="file" id="receipt-input" accept="image/*" class="sr-only" />
            <label class="btn" for="receipt-input" data-act="receipt-label">${icon('image', 18)} Attach a photo</label>
          </div>

          <div class="sheet-actions">
            ${transaction ? `<button class="btn danger" type="button" data-act="delete">${icon('trash', 18)} Delete</button>` : ''}
            <button class="btn primary" type="button" data-act="save">${transaction ? 'Save changes' : 'Add transaction'}</button>
          </div>
        </div>`,
      mount: async (sheet, close) => {
        categories = (await getAll('categories')).filter((row) => !row.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
        wallets = (await getAll('wallets')).filter((row) => !row.deleted_at);

        const chips = sheet.querySelector('#category-chips');
        const walletSelect = sheet.querySelector('#tx-wallet');
        const amountEl = sheet.querySelector('#amount-value');
        const exprEl = sheet.querySelector('#amount-expr');
        const errorEl = sheet.querySelector('#amount-error');
        const categoryError = sheet.querySelector('#category-error');
        const receiptSlot = sheet.querySelector('#receipt-slot');

        if (!selectedCategory) {
          selectedCategory = categories.find((c) => c.type === selectedType)?.id || '';
        }

        function paintCategories() {
          const list = categories.filter((category) => category.type === selectedType);
          if (!list.some((category) => category.id === selectedCategory)) {
            selectedCategory = list[0]?.id || '';
          }
          chips.innerHTML = categoryChips(list, selectedCategory);
        }

        function paintWallets() {
          const preferred = transaction?.wallet_id || wallets.find((w) => w.is_default)?.id || wallets[0]?.id || '';
          walletSelect.innerHTML = wallets.length
            ? wallets.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === preferred ? 'selected' : ''}>${escapeHtml(wallet.name)}</option>`).join('')
            : '<option value="">No wallet yet</option>';
        }

        /** Parts to add up: the keys already pressed plus the number in progress. */
        function currentParts() {
          const parts = entry !== '' ? [...tokens, entry] : [...tokens];
          while (parts.length && (parts[parts.length - 1] === '+' || parts[parts.length - 1] === '-')) parts.pop();
          return parts;
        }

        function paintAmount() {
          const parts = currentParts();
          if (tokens.length) {
            const total = expressionMinor(parts);
            amountEl.textContent = fmtMoney(total);
            exprEl.hidden = false;
            exprEl.textContent = `${parts.join(' ')} = ${fmtMoney(total)}`;
          } else {
            amountEl.textContent = `${currencySymbol()}${entry || '0'}`;
            exprEl.hidden = true;
          }
          amountEl.classList.toggle('income', selectedType === 'income');
          amountEl.classList.toggle('expense', selectedType === 'expense');
        }

        async function paintReceipt() {
          if (objectUrl) {
            URL.revokeObjectURL(objectUrl);
            objectUrl = null;
          }
          if (pendingBlob) {
            objectUrl = URL.createObjectURL(pendingBlob);
            receiptSlot.innerHTML = receiptPreview(objectUrl, 'Selected receipt');
          } else if (receiptKey && !receiptKey.startsWith('loc_')) {
            receiptSlot.innerHTML = receiptPreview(receiptUrl(receiptKey), 'Saved receipt');
          } else if (receiptKey) {
            const local = await getLocalFile(receiptKey);
            if (local) {
              objectUrl = URL.createObjectURL(local.blob);
              receiptSlot.innerHTML = receiptPreview(objectUrl, 'Saved receipt');
            } else {
              receiptSlot.innerHTML = '<p class="field-hint">Receipt stored on this device.</p>';
            }
          } else {
            receiptSlot.innerHTML = '';
          }
        }

        paintCategories();
        paintWallets();
        paintAmount();
        await paintReceipt();

        sheet.querySelectorAll('[data-type]').forEach((button) => {
          button.addEventListener('click', () => {
            selectedType = button.dataset.type;
            sheet.querySelectorAll('[data-type]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
            paintCategories();
            paintAmount();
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
            const total = expressionMinor(currentParts());
            entry = minorToText(total);
            tokens = [];
          } else if (key === '.') {
            if (!entry.includes('.')) entry = entry ? `${entry}.` : '0.';
          } else {
            if (entry.includes('.') && entry.split('.')[1].length >= 2) return;
            if (entry === '0') entry = key;
            else if (entry.replace(/\D/g, '').length < 9) entry += key;
          }
          paintAmount();
        });

        sheet.querySelector('#receipt-input').addEventListener('change', async (event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          if (!file.type.startsWith('image/')) {
            toast('That file is not an image. Use a JPG or PNG.', 'error');
            return;
          }
          if (file.size > 8 * 1024 * 1024) {
            toast('Upload failed. The photo is over 8 MB.', 'error');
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

        sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
          const saveBtn = event.currentTarget;
          const minor = expressionMinor(currentParts());
          if (!minor || minor <= 0) {
            errorEl.hidden = false;
            amountEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
            return;
          }
          if (!selectedCategory) {
            categoryError.hidden = false;
            return;
          }
          setBusy(saveBtn, true, transaction ? 'Saving' : 'Adding');
          try {
            if (pendingBlob) {
              receiptKey = await saveLocalFile(pendingBlob);
            }
            const dateValue = sheet.querySelector('#tx-date').value;
            const row = {
              ...(transaction || {}),
              type: selectedType,
              category_id: selectedCategory,
              wallet_id: walletSelect.value || null,
              amount_minor: minor,
              note: sheet.querySelector('#tx-title').value.trim() || null,
              receipt_key: receiptKey || null,
              transaction_at: dateValue ? inputValueToMs(dateValue, transaction?.transaction_at) : Date.now(),
              is_pending: 0,
            };
            await putRow('transactions', row);
            window.dispatchEvent(new Event('wp:changed'));
            close();
            toast(transaction ? 'Transaction updated.' : 'Transaction added.');
            resolve(row);
          } catch (error) {
            setBusy(saveBtn, false);
            toast(`Could not save. ${error.message}`, 'error');
          }
        });

        sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
          if (!transaction) return;
          const { confirmSheet } = await import('../ui.js');
          const ok = await confirmSheet({
            title: 'Delete transaction?',
            message: 'It disappears from your totals on every device. This cannot be undone.',
            confirmLabel: 'Delete',
            danger: true,
          });
          if (!ok) return;
          await softDeleteRow('transactions', transaction.id);
          if (transaction.receipt_key) await deleteReceipt(transaction.receipt_key);
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Deleted. The totals are updated.');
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
        receiptHtml = `<img class="receipt-image" src="${url}" alt="Receipt for this transaction" />`;
      }
    } else {
      receiptHtml = `<img class="receipt-image" src="${escapeHtml(receiptUrl(transaction.receipt_key))}" alt="Receipt for this transaction" loading="lazy" />`;
    }
  }

  return openSheet({
    title: 'Transaction details',
    render: (close) => `
      <div class="sheet-head">
        <div>
          <p class="field-hint">${escapeHtml(fmtDate(transaction.transaction_at, 'long'))}${wallet ? ` · ${escapeHtml(wallet.name)}` : ''}</p>
          <h2 class="sheet-title sheet-title-lg">${escapeHtml(category?.name || 'Transaction')}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="amount-box">
          <div class="amount-type"><span>${transaction.type === 'income' ? 'Income' : 'Expense'}</span><span>${escapeHtml(fmtDate(transaction.transaction_at))}</span></div>
          <div class="amount-value ${transaction.type}">${fmtMoney(transaction.amount_minor)}</div>
        </div>
        ${transaction.note ? `<div class="field"><span class="label">Title</span><p>${escapeHtml(transaction.note)}</p></div>` : ''}
        ${receiptHtml}
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">Close</button>
          <button class="btn primary" type="button" data-act="edit">Edit</button>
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
