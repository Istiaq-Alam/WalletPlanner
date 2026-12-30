/**
 * Clipboard transaction confirmation modal.
 *
 * Shows a parsed SMS candidate for review. The raw SMS is never shown or
 * stored. The user must pick a category when the purpose was not detected,
 * and the entry saves through putRow() so offline sync keeps working.
 */

import { loadAll, walletBalances } from '../store.js';
import { putRow, getActiveUserId } from '../db-offline.js';
import {
  escapeHtml, fmtWalletMoney, icon, toast, setBusy, openSheet, closeSheet,
  parseAmountToMinor, currencyInfo, walletCurrency,
} from '../ui.js';
import { t, translateCategoryName, translateWalletName } from '../i18n.js';
import { rememberClipHash, clearClipboardIfEnabled } from '../clipboard-tx.js';
import { categoryIconKey, isMetroWallet, syncMrtCard, MRT_RECHARGE_CATEGORY } from '../mrt.js';
import { findDuplicateSmsTransaction } from '../sms-tx-parser.js';

const PROVIDER_LABELS = {
  bkash: 'bKash', nagad: 'Nagad', rocket: 'Rocket', upay: 'Upay', bank: 'Bank', card: 'Card', unknown: 'Bank',
};

function majorText(minor, currency) {
  const decimals = currencyInfo(currency).decimals;
  return (Number(minor || 0) / (10 ** decimals)).toFixed(decimals);
}

function dateTimeValue(ms) {
  const date = new Date(Number(ms) || Date.now());
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function nonMetroWallets(wallets) {
  return (wallets || []).filter((wallet) => (
    wallet && wallet.id
    && String(wallet.currency || '').toUpperCase() !== 'MRT'
    && !isMetroWallet(wallet)
  ));
}

function categoryListFor(categories, direction, selectedId) {
  const wanted = direction === 'income' ? 'income' : 'expense';
  const list = (categories || []).filter((category) => (
    String(category.type || '').toLowerCase() === wanted
  )).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  if (selectedId && !list.some((category) => category.id === selectedId)) {
    const extra = (categories || []).find((category) => category.id === selectedId);
    if (extra) list.unshift(extra);
  }
  return list;
}

function categoryChipsHtml(list, selectedId) {
  if (!list.length) {
    return `<p class="field-hint">${escapeHtml(t('transactions.uncategorised'))}</p>`;
  }
  return list.map((category) => `
    <button class="chip" type="button" data-clip-category="${escapeHtml(category.id)}"
      aria-pressed="${category.id === selectedId}">
      ${icon(categoryIconKey(category), 16)}${escapeHtml(translateCategoryName(category))}
    </button>`).join('');
}

export async function openClipboardTxModal(candidate, { clipHash = '' } = {}) {
  if (!candidate || !candidate.isTransaction) return false;
  const userId = getActiveUserId();
  if (!userId) return false;
  let data;
  try {
    data = await loadAll();
  } catch {
    data = {
      settings: { currency: 'BDT' }, wallets: [], categories: [], transactions: [],
      transfers: [], goals: [], goalDetails: [],
    };
  }
  const baseCurrency = data.settings?.currency || 'BDT';
  const parsedCurrency = candidate.currency || baseCurrency;
  const wallets = nonMetroWallets(data.wallets);
  const balances = new Map(walletBalances(data).map((row) => [row.wallet.id, row.balance]));
  const defaultWallet = wallets.find((wallet) => wallet.id === candidate.matchedWalletId)
    || wallets.find((wallet) => Number(wallet.is_default) === 1)
    || wallets[0] || null;
  const providerLabel = PROVIDER_LABELS[candidate.provider] || PROVIDER_LABELS.unknown;
  const initialDirection = candidate.direction === 'income' ? 'income' : 'expense';
  let direction = initialDirection;
  let selectedWalletId = defaultWallet?.id || '';
  let selectedCategoryId = candidate.suggestedCategoryId || '';
  const knownCategoryIds = new Set((data.categories || []).map((category) => category.id));
  if (!knownCategoryIds.has(selectedCategoryId)) selectedCategoryId = '';

  const state = {
    amountMinor: Number(candidate.amountMinor) || 0,
    feeMinor: Number(candidate.feeMinor) || 0,
    initialAmountText: majorText(candidate.amountMinor, parsedCurrency),
    note: candidate.suggestedPurpose || candidate.refNote || '',
    includeFee: Number(candidate.feeMinor) > 0,
    transferMode: false,
    otherWalletId: '',
  };
  const currencyFor = (walletId) => {
    const wallet = wallets.find((row) => row.id === walletId);
    return wallet ? walletCurrency(wallet) : parsedCurrency;
  };
  const initialCurrency = currencyFor(selectedWalletId);
  const referenceBits = [];
  if (candidate.maskedRef) referenceBits.push(`TrxID: ${candidate.maskedRef}`);
  if (candidate.accountLast4) referenceBits.push(`••••${candidate.accountLast4}`);
  if (candidate.counterparty) referenceBits.push(candidate.counterparty);

  return openSheet({
    title: t('clipboardTx.title'),
    className: 'clipboard-tx-sheet',
    render: (close) => `
      <div class="sheet-head clip-sheet-head">
        <div>
          <div class="clip-title-row">
            <span class="clip-provider">${escapeHtml(providerLabel)}</span>
            <span class="clip-ref-pill">${escapeHtml(referenceBits.join(' · ') || t('clipboardTx.title'))}</span>
          </div>
          <h2 class="sheet-title">${escapeHtml(t('clipboardTx.title'))}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close')}</button>
      </div>
      <div class="sheet-body clip-sheet-body">
        <div class="segmented segmented-wide" role="group" aria-label="${escapeHtml(t('entry.typeGroup'))}">
          <button class="seg" type="button" data-clip-type="expense" aria-pressed="${direction === 'expense'}">${escapeHtml(t('dashboard.expense'))}</button>
          <button class="seg" type="button" data-clip-type="income" aria-pressed="${direction === 'income'}">${escapeHtml(t('dashboard.income'))}</button>
        </div>

        <div class="clip-amount-row">
          <label class="field clip-amount-field">
            <span class="label">${escapeHtml(t('common.amount'))} <span class="field-hint" data-clip-currency>${escapeHtml(initialCurrency)}</span></span>
            <input class="input" id="clip-amount" inputmode="decimal" autocomplete="off"
              value="${escapeHtml(typeFieldText(state.initialAmountText))}" />
          </label>
          <div class="field">
            <label class="label" for="clip-wallet">${escapeHtml(t('entry.wallet'))}</label>
            <select class="select" id="clip-wallet">
              ${wallets.length
                ? wallets.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === selectedWalletId ? 'selected' : ''}>${escapeHtml(translateWalletName(wallet))}</option>`).join('')
                : `<option value="">${escapeHtml(t('entry.noWallet'))}</option>`}
            </select>
          </div>
        </div>

        ${state.feeMinor > 0 ? `
        <label class="clip-check-row" data-clip-fee-row>
          <input type="checkbox" id="clip-include-fee" ${state.includeFee ? 'checked' : ''} />
          <span>${escapeHtml(t('clipboardTx.includeFee', { fee: fmtWalletMoney(state.feeMinor, parsedCurrency) }))}</span>
        </label>` : ''}

        <p class="clip-total" data-clip-total></p>
        <p class="field-error" id="clip-balance-error" role="alert" hidden></p>

        <div class="field">
          <label class="label" for="clip-datetime">${escapeHtml(t('clipboardTx.dateTime'))}</label>
          <input class="input" id="clip-datetime" type="datetime-local" max="2999-12-31T23:59"
            value="${escapeHtml(dateTimeValue(candidate.transactionAt))}" />
        </div>

        <div class="field clip-purpose-field" data-clip-purpose-field>
          <div class="clip-purpose-head">
            <span class="label">${escapeHtml(t('entry.category'))}</span>
            ${candidate.purposeDetected
              ? `<span class="clip-badge">${icon('sparkles', 12)} ${escapeHtml(t('clipboardTx.purposeAuto'))}</span>`
              : `<span class="clip-badge is-warn">${icon('alert', 12)} ${escapeHtml(t('clipboardTx.purposeNeeded'))}</span>`}
          </div>
          <div class="clip-purpose-banner ${candidate.purposeDetected ? 'is-ok' : 'is-warn'}" data-clip-banner>
            ${escapeHtml(t(candidate.purposeDetected ? 'clipboardTx.purposeAutoHint' : 'clipboardTx.purposeMissing'))}
          </div>
          <div class="chips" id="clip-category-chips" role="group" aria-label="${escapeHtml(t('entry.category'))}">
            ${categoryChipsHtml(categoryListFor(data.categories, direction, selectedCategoryId), selectedCategoryId)}
          </div>
          <p class="field-error" id="clip-category-error" role="alert" hidden>${escapeHtml(t('entry.pickCategory'))}</p>
        </div>

        <div class="field">
          <label class="label" for="clip-note">${escapeHtml(t('clipboardTx.purposeLabel'))}</label>
          <input class="input" id="clip-note" maxlength="120" autocomplete="off"
            placeholder="${escapeHtml(t('clipboardTx.purposePlaceholder'))}"
            value="${escapeHtml(state.note)}" />
        </div>

        ${candidate.isInternalTransferHint ? `
        <div class="clip-internal" data-clip-internal>
          <label class="clip-check-row">
            <input type="checkbox" id="clip-transfer-mode" />
            <span>${escapeHtml(t('clipboardTx.internalHint'))}</span>
          </label>
          <div class="field" id="clip-other-wallet-field" hidden>
            <label class="label" for="clip-other-wallet">${escapeHtml(t('clipboardTx.otherWallet'))}</label>
            <select class="select" id="clip-other-wallet"></select>
          </div>
        </div>` : ''}

        ${candidate.balanceAfterMinor != null ? `<p class="clip-drift" id="clip-drift" hidden></p>` : ''}
        <p class="field-error" id="clip-save-error" role="alert" hidden></p>

        <div class="sheet-actions">
          <button class="btn" type="button" data-act="ignore">${escapeHtml(t('clipboardTx.ignore'))}</button>
          <button class="btn primary" type="button" data-act="save" id="clip-save" ${selectedCategoryId ? '' : 'disabled'}>${escapeHtml(t('clipboardTx.addTransaction'))}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      const amountInput = sheet.querySelector('#clip-amount');
      const walletSelect = sheet.querySelector('#clip-wallet');
      const feeToggle = sheet.querySelector('#clip-include-fee');
      const totalEl = sheet.querySelector('[data-clip-total]');
      const balanceError = sheet.querySelector('#clip-balance-error');
      const categoryError = sheet.querySelector('#clip-category-error');
      const saveError = sheet.querySelector('#clip-save-error');
      const chipsEl = sheet.querySelector('#clip-category-chips');
      const saveButton = sheet.querySelector('#clip-save');
      const noteInput = sheet.querySelector('#clip-note');
      const driftEl = sheet.querySelector('#clip-drift');
      const transferToggle = sheet.querySelector('#clip-transfer-mode');
      const otherField = sheet.querySelector('#clip-other-wallet-field');
      const otherSelect = sheet.querySelector('#clip-other-wallet');
      const currencyLabel = sheet.querySelector('[data-clip-currency]');

      const currentWallet = () => wallets.find((wallet) => wallet.id === selectedWalletId) || null;
      const currentCurrency = () => currencyFor(selectedWalletId);
      const currentAmountMinor = () => parseAmountToMinor(amountInput.value, currentCurrency());
      const includeFee = () => Boolean(feeToggle?.checked && state.feeMinor > 0);
      const totalMinor = () => {
        const amount = currentAmountMinor();
        if (!amount || amount <= 0) return 0;
        return state.transferMode ? amount : amount + (includeFee() ? state.feeMinor : 0);
      };
      const showError = (el, message) => {
        el.textContent = message || '';
        el.hidden = !message;
      };
      const paintTotals = () => {
        balanceError.hidden = true;
        const currency = currentCurrency();
        const total = totalMinor();
        if (total > 0 && feeToggle) {
          totalEl.hidden = false;
          totalEl.textContent = t('clipboardTx.totalWithFee', {
            amount: fmtWalletMoney(total, currency),
            fee: fmtWalletMoney(state.feeMinor, currency),
          });
        } else if (state.feeMinor > 0 && feeToggle && !includeFee()) {
          totalEl.hidden = false;
          totalEl.textContent = t('clipboardTx.feeSeparate', { fee: fmtWalletMoney(state.feeMinor, currency) });
        } else {
          totalEl.hidden = true;
        }
        currencyLabel.textContent = currency;
        paintDrift();
      };
      const paintDrift = () => {
        if (!driftEl || candidate.balanceAfterMinor == null || !selectedWalletId) return;
        const balance = Number(balances.get(selectedWalletId) || 0);
        const amount = currentAmountMinor();
        const fee = state.transferMode ? (includeFee() ? state.feeMinor : 0) : (includeFee() ? state.feeMinor : 0);
        const after = Number(candidate.balanceAfterMinor);
        const expectedBefore = direction === 'expense'
          ? after + amount + fee
          : after - amount;
        const drift = Math.abs(balance - expectedBefore);
        if (drift <= 100) {
          driftEl.hidden = true;
          return;
        }
        driftEl.hidden = false;
        driftEl.textContent = t('clipboardTx.balanceDrift', {
          sms: fmtWalletMoney(after, parsedCurrency),
          wallet: fmtWalletMoney(balance, currentCurrency()),
        });
      };
      const paintOtherWallets = () => {
        if (!otherSelect) return;
        const currency = currentCurrency();
        const options = wallets.filter((wallet) => (
          wallet.id !== selectedWalletId && walletCurrency(wallet) === currency
        ));
        if (!options.some((wallet) => wallet.id === state.otherWalletId)) {
          const preferred = options.find((wallet) => Number(wallet.is_default) === 1)
            || options.find((wallet) => String(wallet.type).toLowerCase() === 'cash')
            || options[0];
          state.otherWalletId = preferred?.id || '';
        }
        otherSelect.innerHTML = options.length
          ? options.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === state.otherWalletId ? 'selected' : ''}>${escapeHtml(translateWalletName(wallet))}</option>`).join('')
          : `<option value="">${escapeHtml(t('entry.noOtherWallet'))}</option>`;
      };
      const paintCategories = () => {
        const list = categoryListFor(data.categories, direction, selectedCategoryId);
        if (!list.some((category) => category.id === selectedCategoryId)) selectedCategoryId = '';
        chipsEl.innerHTML = categoryChipsHtml(list, selectedCategoryId);
        saveButton.disabled = !selectedCategoryId;
        categoryError.hidden = true;
        paintTotals();
      };
      const paintPurpose = () => {
        const banner = sheet.querySelector('[data-clip-banner]');
        const badge = sheet.querySelector('.clip-purpose-head .clip-badge');
        if (!banner || !badge) return;
        // Direction changes keep the same parsed purpose evidence; the banner
        // reflects whether a category was detected at all.
        const detected = Boolean(candidate.purposeDetected && selectedCategoryId);
        banner.classList.toggle('is-ok', detected);
        banner.classList.toggle('is-warn', !detected);
        banner.textContent = t(detected ? 'clipboardTx.purposeAutoHint' : 'clipboardTx.purposeMissing');
        badge.classList.toggle('is-warn', !detected);
        badge.innerHTML = `${icon(detected ? 'sparkles' : 'alert', 12)} ${escapeHtml(t(detected ? 'clipboardTx.purposeAuto' : 'clipboardTx.purposeNeeded'))}`;
      };

      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelectorAll('[data-clip-type]').forEach((button) => {
        button.addEventListener('click', () => {
          direction = button.dataset.clipType === 'income' ? 'income' : 'expense';
          sheet.querySelectorAll('[data-clip-type]').forEach((b) => {
            b.setAttribute('aria-pressed', String(b === button));
          });
          if (!categoryListFor(data.categories, direction, selectedCategoryId).some((category) => category.id === selectedCategoryId)) {
            selectedCategoryId = '';
          }
          paintCategories();
          paintPurpose();
        });
      });
      walletSelect.addEventListener('change', () => {
        selectedWalletId = walletSelect.value;
        paintOtherWallets();
        paintTotals();
      });
      amountInput.addEventListener('input', paintTotals);
      feeToggle?.addEventListener('change', paintTotals);
      chipsEl.addEventListener('click', (event) => {
        const button = event.target.closest('[data-clip-category]');
        if (!button) return;
        selectedCategoryId = button.dataset.clipCategory;
        chipsEl.querySelectorAll('[data-clip-category]').forEach((b) => {
          b.setAttribute('aria-pressed', String(b === button));
        });
        categoryError.hidden = true;
        saveButton.disabled = false;
        paintPurpose();
      });
      otherSelect?.addEventListener('change', () => {
        state.otherWalletId = otherSelect.value;
        paintDrift();
      });
      transferToggle?.addEventListener('change', () => {
        state.transferMode = Boolean(transferToggle.checked);
        if (otherField) otherField.hidden = !state.transferMode;
        if (state.transferMode) paintOtherWallets();
        paintTotals();
      });

      if (!candidate.purposeDetected) {
        sheet.querySelector('[data-clip-purpose-field]')?.classList.add('is-missing');
        if (!window.matchMedia?.('(pointer: coarse)').matches) noteInput.focus({ preventScroll: true });
      }
      paintOtherWallets();
      paintTotals();

      sheet.querySelector('[data-act="ignore"]').addEventListener('click', () => {
        rememberClipHash(clipHash, userId);
        close();
        toast(t('clipboardTx.ignored'));
      });

      saveButton.addEventListener('click', async () => {
        showError(saveError, '');
        showError(balanceError, '');
        if (!selectedCategoryId) {
          categoryError.hidden = false;
          return;
        }
        const activeUser = getActiveUserId();
        if (activeUser !== userId) {
          close();
          return;
        }
        const wallet = currentWallet();
        if (!wallet) {
          showError(saveError, t('walletner.noWallet'));
          return;
        }
        const currency = walletCurrency(wallet);
        const amount = currentAmountMinor();
        if (!amount || amount <= 0) {
          showError(saveError, t('walletner.invalidAmount'));
          return;
        }
        const feeIncluded = includeFee();
        const available = Number(balances.get(wallet.id) || 0);
        const dateValue = sheet.querySelector('#clip-datetime').value;
        const txAt = Number.isFinite(txAtValue(dateValue)) ? txAtValue(dateValue) : Date.now();
        const note = noteInput.value.trim().slice(0, 120) || candidate.suggestedPurpose || candidate.refNote || null;
        const isMrtRecharge = direction === 'expense' && selectedCategoryId === MRT_RECHARGE_CATEGORY;
        setBusy(saveButton, true, t('walletner.saving'));
        try {
          if (!state.transferMode) {
            const fresh = await loadAll();
            const duplicate = findDuplicateSmsTransaction({
              ...candidate,
              direction,
              amountMinor: amount,
              feeMinor: feeIncluded ? state.feeMinor : 0,
              transactionAt: txAt,
              timestampParsed: true,
              suggestedCategoryId: selectedCategoryId,
              matchedWalletId: wallet.id,
            }, fresh.transactions || []);
            if (duplicate) {
              rememberClipHash(clipHash, userId);
              await clearClipboardIfEnabled();
              closeSheet();
              toast(t('clipboardTx.alreadyAdded'));
              return;
            }
          }
          if (state.transferMode) {
            const other = wallets.find((row) => row.id === state.otherWalletId);
            if (!other || other.id === wallet.id) {
              showError(saveError, t('entry.transferPickWallets'));
              if (saveButton.isConnected) setBusy(saveButton, false);
              return;
            }
            if (walletCurrency(other) !== currency) {
              showError(saveError, t('entry.transferSameCurrency'));
              if (saveButton.isConnected) setBusy(saveButton, false);
              return;
            }
            const feeMinor = feeIncluded ? state.feeMinor : 0;
            const fromWallet = direction === 'expense' ? wallet : other;
            const toWallet = direction === 'expense' ? other : wallet;
            const fromAvailable = fromWallet.id === wallet.id ? available : Number(balances.get(fromWallet.id) || 0);
            if (amount + feeMinor > fromAvailable) {
              showError(saveError, t('entry.notEnoughBalance', {
                wallet: translateWalletName(fromWallet),
                balance: fmtWalletMoney(fromAvailable, currency),
              }));
              if (saveButton.isConnected) setBusy(saveButton, false);
              return;
            }
            await putRow('transfers', {
              from_wallet_id: fromWallet.id,
              to_wallet_id: toWallet.id,
              amount_minor: amount,
              fee_minor: feeMinor,
              note,
              transfer_at: Number.isFinite(txAt) ? txAt : Date.now(),
            });
          } else {
            const total = direction === 'expense' ? amount + (feeIncluded ? state.feeMinor : 0) : amount;
            if (direction === 'expense' && total > available) {
              showError(balanceError, t('entry.notEnoughBalance', {
                wallet: translateWalletName(wallet),
                balance: fmtWalletMoney(available, currency),
              }));
              if (saveButton.isConnected) setBusy(saveButton, false);
              return;
            }
            if (isMrtRecharge) {
              // The Metro Card gets the top-up value only. A bKash fee stays
              // as a separate line so the card is not credited with the fee.
              const main = await putRow('transactions', {
                type: direction,
                category_id: selectedCategoryId,
                wallet_id: wallet.id,
                amount_minor: amount,
                note,
                receipt_key: null,
                transaction_at: txAt,
                is_pending: 0,
                external_ref: candidate.externalRef,
              });
              if (feeIncluded && state.feeMinor > 0) {
                await putRow('transactions', {
                  type: 'expense',
                  category_id: selectedCategoryId,
                  wallet_id: wallet.id,
                  amount_minor: state.feeMinor,
                  note: t('clipboardTx.feeNote'),
                  receipt_key: null,
                  transaction_at: txAt,
                  is_pending: 0,
                  external_ref: candidate.externalRef ? `mrt:fee:${candidate.externalRef}` : null,
                });
              }
              await syncMrtCard(null, main);
            } else {
              await putRow('transactions', {
                type: direction,
                category_id: selectedCategoryId,
                wallet_id: wallet.id,
                amount_minor: total,
                note,
                receipt_key: null,
                transaction_at: txAt,
                is_pending: 0,
                external_ref: candidate.externalRef,
              });
            }
          }
          rememberClipHash(clipHash, userId);
          await clearClipboardIfEnabled();
          closeSheet();
          toast(t('clipboardTx.saved'));
          window.dispatchEvent(new Event('wp:changed'));
        } catch (error) {
          showError(saveError, error?.message || t('walletner.errorGeneric'));
          if (saveButton.isConnected) setBusy(saveButton, false);
        }
      });
    },
  });
}

function typeFieldText(value) {
  return String(value ?? '').replace(/[^\d.]/g, '');
}

function txAtValue(dateValue) {
  if (!dateValue) return NaN;
  const value = new Date(dateValue).getTime();
  return Number.isFinite(value) ? value : NaN;
}
