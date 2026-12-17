/**
 * Quick add / edit sheet.
 * A custom keypad keeps amount entry one-handed; everything else is optional
 * except the amount itself. Receipts are stored locally first and uploaded to
 * R2 by the sync engine.
 */

import {
  getAll, putRow, softDeleteRow, saveLocalFile, getLocalFile, getSettings,
} from '../db-offline.js';
import { syncMrtCard, categoryIconKey } from '../mrt.js';
import { walletBalances } from '../store.js';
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

function currentAmountText(transaction) {
  if (!transaction) return '';
  const settings = getSettings();
  const decimals = settings.currency === 'JPY' || settings.currency === 'IDR' ? 0 : 2;
  return (Number(transaction.amount_minor) / 10 ** decimals).toFixed(decimals);
}

function minorToText(minor, currency = null) {
  const decimals = currencyInfo(currency || getSettings().currency).decimals;
  return (Number(minor) / 10 ** decimals).toFixed(decimals);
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
      title: transaction ? t('entry.editTitle') : t('entry.addTitle'),
      render: () => `
        <div class="sheet-head">
          <div>
            <h2 class="sheet-title">${transaction ? t('entry.editTitle') : t('entry.addTitle')}</h2>
            <p class="field-hint">${transaction ? t('entry.editHint') : t('entry.addHint')}</p>
          </div>
          <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">
            ${icon('close')}
          </button>
        </div>
        <div class="sheet-body">
          <div class="segmented segmented-wide" role="group" aria-label="${t('entry.typeGroup')}" data-tour="entry-type-toggle">
            <button class="seg" type="button" data-type="expense" aria-pressed="${selectedType === 'expense'}">${t('dashboard.expense')}</button>
            <button class="seg" type="button" data-type="income" aria-pressed="${selectedType === 'income'}">${t('dashboard.income')}</button>
          </div>

          <div class="amount-box" data-tour="entry-fields">
            <div class="amount-type">
              <span>${selectedType === 'expense' ? t('dashboard.expense') : t('dashboard.income')}</span>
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
            <label class="label" for="tx-title">${t('entry.titleLabel')} <span class="field-hint">${t('dashboard.optional')}</span></label>
            <input class="input" id="tx-title" maxlength="80" autocomplete="off"
              placeholder="${t('entry.titlePlaceholder')}" value="${escapeHtml(transaction?.note || defaults.note || '')}" />
          </div>

          <div class="field">
            <span class="label">${t('entry.category')}</span>
            <div class="chips" id="category-chips" role="group" aria-label="${t('entry.category')}"></div>
            <p class="field-error" id="category-error" hidden>${t('entry.pickCategory')}</p>
          </div>

          <div class="form-row">
            <div class="field">
              <label class="label" for="tx-wallet">${t('entry.wallet')}</label>
              <select class="select" id="tx-wallet"></select>
              <p class="field-error" id="wallet-error" hidden></p>
            </div>
            <div class="field">
              <label class="label" for="tx-date">${t('entry.date')}</label>
              <input class="input" id="tx-date" type="date" max="2999-12-31"
                value="${transaction ? todayInputValue(transaction.transaction_at) : todayInputValue()}" />
            </div>
          </div>

          <div class="field">
            <span class="label">${t('entry.receipt')} <span class="field-hint">${t('entry.receiptHint')}</span></span>
            <div id="receipt-slot"></div>
            <input type="file" id="receipt-input" accept="image/*" class="sr-only" />
            <label class="btn" for="receipt-input" data-act="receipt-label">${icon('image', 18)} ${t('entry.attachPhoto')}</label>
          </div>

          <div class="sheet-actions">
            ${transaction ? `<button class="btn danger" type="button" data-act="delete">${icon('trash', 18)} ${t('common.delete')}</button>` : ''}
            <button class="btn primary" type="button" data-act="save">${transaction ? t('entry.saveChanges') : t('entry.addTitle')}</button>
          </div>
        </div>`,
      mount: async (sheet, close) => {
        categories = (await getAll('categories')).filter((row) => !row.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
        wallets = (await getAll('wallets')).filter((row) => !row.deleted_at);

        const chips = sheet.querySelector('#category-chips');
        const walletSelect = sheet.querySelector('#tx-wallet');
        const amountEl = sheet.querySelector('#amount-value');
        const amountCurrencyEl = sheet.querySelector('#amount-currency');
        const exprEl = sheet.querySelector('#amount-expr');
        const errorEl = sheet.querySelector('#amount-error');
        const walletError = sheet.querySelector('#wallet-error');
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
            ? wallets.map((wallet) => {
              const code = walletCurrency(wallet);
              const suffix = wallet.type === 'bank' || wallet.type === 'card' ? ` (${code})` : '';
              return `<option value="${escapeHtml(wallet.id)}" ${wallet.id === preferred ? 'selected' : ''}>${escapeHtml(translateWalletName(wallet) + suffix)}</option>`;
            }).join('')
            : `<option value="">${t('entry.noWallet')}</option>`;
        }

        function selectedWalletCurrency() {
          const wallet = wallets.find((row) => row.id === walletSelect.value);
          return wallet ? walletCurrency(wallet) : getSettings().currency;
        }

        /** Parts to add up: the keys already pressed plus the number in progress. */
        function currentParts() {
          const parts = entry !== '' ? [...tokens, entry] : [...tokens];
          while (parts.length && (parts[parts.length - 1] === '+' || parts[parts.length - 1] === '-')) parts.pop();
          return parts;
        }

        function paintAmount() {
          const parts = currentParts();
          const currency = selectedWalletCurrency();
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

        paintCategories();
        paintWallets();
        paintAmount();
        walletSelect.addEventListener('change', paintAmount);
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
            const total = expressionMinor(currentParts(), selectedWalletCurrency());
            entry = minorToText(total, selectedWalletCurrency());
            tokens = [];
          } else if (key === '.') {
            if (!entry.includes('.')) entry = entry ? `${entry}.` : '0.';
          } else {
            const decimals = currencyInfo(selectedWalletCurrency()).decimals;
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

        sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
          const saveBtn = event.currentTarget;
          const minor = expressionMinor(currentParts(), selectedWalletCurrency());
          if (!minor || minor <= 0) {
            errorEl.hidden = false;
            amountEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
            return;
          }
          if (!selectedCategory) {
            categoryError.hidden = false;
            return;
          }
          walletError.hidden = true;
          // An expense may not take a wallet below zero.
          if (selectedType === 'expense' && walletSelect.value) {
            const walletId = walletSelect.value;
            const data = {
              settings: getSettings(),
              wallets: await getAll('wallets'),
              transactions: (await getAll('transactions')).filter((row) => !row.deleted_at),
            };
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
                balance: fmtWalletMoney(available, selectedWalletCurrency()),
              });
              walletError.hidden = false;
              return;
            }
          }
          setBusy(saveBtn, true, transaction ? t('common.saving') : t('entry.adding'));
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
            await syncMrtCard(transaction || null, row);
            window.dispatchEvent(new Event('wp:changed'));
            close();
            toast(transaction ? t('entry.updated') : t('entry.added'));
            resolve(row);
          } catch (error) {
            setBusy(saveBtn, false);
            toast(t('common.couldNotSave', { message: error.message }), 'error');
          }
        });

        sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
          if (!transaction) return;
          const { confirmSheet } = await import('../ui.js');
          const ok = await confirmSheet({
            title: t('entry.deleteTitle'),
            message: t('entry.deleteMessage'),
            confirmLabel: t('common.delete'),
            danger: true,
          });
          if (!ok) return;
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
