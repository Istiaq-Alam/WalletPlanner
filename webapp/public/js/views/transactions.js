/**
 * Activity: searchable, filterable history grouped by day.
 */

import { loadAll, totals, transactionCurrency } from '../store.js';
import {
  escapeHtml, fmtMoney, fmtDate, fmtDayLabel, icon, openSheet, closeSheet, toast, sumBy,
} from '../ui.js';
import { openEntrySheet, openTransactionDetail } from './entry-sheet.js';
import { transactionIconKey } from '../mrt.js';
import { t, localizeDigits, translateCategoryName, translateWalletName } from '../i18n.js';

const state = {
  query: '',
  type: 'all',
  wallet: 'all',
  category: 'all',
  from: '',
  to: '',
};

export async function render(root) {
  const data = await loadAll();
  const categories = new Map(data.categories.map((category) => [category.id, category]));
  const wallets = new Map(data.wallets.map((wallet) => [wallet.id, wallet]));
  const base = data.settings.currency;
  const rowCurrency = (tx) => transactionCurrency(tx, wallets, base);
  const filtered = filterRows(data.transactions, state);
  const groups = groupByDay(filtered);
  const sums = totals(filtered, wallets);
  const income = sums.income;
  const expense = sums.expense;
  const activeFilters = [state.wallet !== 'all', state.category !== 'all', Boolean(state.from || state.to)].filter(Boolean).length;

  root.className = 'view';
  root.innerHTML = `
    <div class="page-head">
      <div class="page-head-main">
        <h1 class="page-title">${t('transactions.title')}</h1>
        <p class="page-sub">${escapeHtml(t('transactions.summary', {
          count: `${localizeDigits(filtered.length)} ${t(filtered.length === 1 ? 'common.entry' : 'common.entries')}`,
          income: fmtMoney(income),
          expense: fmtMoney(expense),
        }))}</p>
      </div>
      <button class="btn primary" type="button" data-add>${icon('plus', 18)} ${t('transactions.add')}</button>
    </div>

    <div class="activity-ledger" data-tour="activity-ledger">
    <div class="search-wrap">
      ${icon('search', 18)}
      <input class="input" type="search" id="tx-search" placeholder="${t('transactions.searchPlaceholder')}"
        value="${escapeHtml(state.query)}" aria-label="${t('transactions.searchAria')}" autocomplete="off" />
    </div>

    <div class="chips" role="group" aria-label="${t('transactions.filterByType')}">
      ${[['all', t('transactions.all')], ['expense', t('transactions.expenses')], ['income', t('dashboard.income')]].map(([value, label]) => `
        <button class="chip" type="button" data-type="${value}" aria-pressed="${state.type === value}">${label}</button>`).join('')}
      <button class="chip" type="button" data-filters aria-pressed="${activeFilters > 0}">
        ${icon('filter', 16)} ${t('transactions.filters')}${activeFilters ? ` (${localizeDigits(activeFilters)})` : ''}
      </button>
    </div>

    <div class="tx-results" id="tx-results">
      ${filtered.length ? groups : emptyState(data.transactions.length === 0)}
    </div>
    </div>`;

  const search = root.querySelector('#tx-search');
  search.addEventListener('input', () => {
    state.query = search.value;
    const position = search.selectionStart;
    render(root).then(() => {
      const next = root.querySelector('#tx-search');
      next.focus({ preventScroll: true });
      next.setSelectionRange(position, position);
    });
  });

  root.querySelectorAll('[data-type]').forEach((button) => {
    button.addEventListener('click', () => {
      state.type = button.dataset.type;
      render(root);
    });
  });

  root.querySelector('[data-add]').addEventListener('click', () => openEntrySheet({ type: 'expense' }));

  root.querySelector('[data-filters]').addEventListener('click', () => openFilters(data, root));

  root.querySelectorAll('[data-tx]').forEach((button) => {
    button.addEventListener('click', async () => {
      const tx = data.transactions.find((row) => row.id === button.dataset.tx);
      if (tx) await openTransactionDetail(tx);
    });
  });

  root.querySelectorAll('[data-route]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      import('../router.js').then(({ navigate }) => navigate(link.getAttribute('data-route')));
    });
  });

  function emptyState(noData) {
    return `<div class="empty">
      <div class="empty-icon">${icon(noData ? 'inbox' : 'search', 24)}</div>
      <h3>${noData ? t('transactions.noTransactions') : t('transactions.noMatches')}</h3>
      <p>${noData ? t('transactions.noTransactionsSub') : t('transactions.noMatchesSub')}</p>
      ${noData
        ? `<button class="btn primary" type="button" data-add>${t('transactions.addExpense')}</button>`
        : `<button class="btn" type="button" data-clear>${t('transactions.clearFilters')}</button>`}
    </div>`;
  }

  root.querySelectorAll('[data-clear]').forEach((button) => {
    button.addEventListener('click', () => {
      Object.assign(state, { query: '', type: 'all', wallet: 'all', category: 'all', from: '', to: '' });
      render(root);
    });
  });

  function groupByDay(rows) {
    const sorted = rows.slice().sort((a, b) => b.transaction_at - a.transaction_at);
    const map = new Map();
    for (const tx of sorted) {
      const key = new Date(tx.transaction_at).toDateString();
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(tx);
    }
    return [...map.entries()].map(([key, list]) => {
      // Only base-currency rows add into one net figure.
      const counted = list.filter((tx) => rowCurrency(tx) === base);
      const net = sumBy(counted, (tx) => (tx.type === 'income' ? tx.amount_minor : -tx.amount_minor));
      return `
        <div>
          <div class="tx-group-label">
            <span>${escapeHtml(fmtDayLabel(list[0].transaction_at))}</span>
            ${counted.length ? `<span>${net >= 0 ? '+' : '−'}${fmtMoney(Math.abs(net))}</span>` : ''}
          </div>
          <div class="tx-list">
            ${list.map((tx) => row(tx)).join('')}
          </div>
        </div>`;
    }).join('');
  }

  function row(tx) {
    const category = categories.get(tx.category_id);
    const wallet = wallets.get(tx.wallet_id);
    const color = category?.color_hex || '#7b857f';
    const categoryName = category ? translateCategoryName(category) : t('transactions.uncategorised');
    // The title already shows the category when there is no note, so the meta
    // line keeps only the wallet then.
    const meta = [tx.note ? categoryName : null, wallet ? translateWalletName(wallet) : null].filter(Boolean).join(' · ');
    return `
      <button class="tx-row pressable" type="button" data-tx="${escapeHtml(tx.id)}">
        <span class="tile tile-sm" style="background:${escapeHtml(color)}">${icon(transactionIconKey(tx, wallet, category), 20)}</span>
        <span class="tx-main">
          <span class="tx-title">${escapeHtml(tx.note || categoryName)}</span>
          <span class="tx-meta">${escapeHtml(meta)}${tx.receipt_key ? `${meta ? ' · ' : ''}${icon('receipt', 12)}` : ''}</span>
        </span>
        <span class="tx-amount ${tx.type}">${tx.type === 'income' ? '+' : '−'}${fmtMoney(tx.amount_minor, { currency: rowCurrency(tx) })}</span>
      </button>`;
  }
}

function filterRows(rows, filters) {
  const query = filters.query.trim().toLowerCase();
  const from = filters.from ? new Date(`${filters.from}T00:00:00`).getTime() : null;
  const to = filters.to ? new Date(`${filters.to}T23:59:59`).getTime() : null;
  return rows.filter((tx) => {
    if (filters.type !== 'all' && tx.type !== filters.type) return false;
    if (filters.wallet !== 'all' && tx.wallet_id !== filters.wallet) return false;
    if (filters.category !== 'all' && tx.category_id !== filters.category) return false;
    if (from && tx.transaction_at < from) return false;
    if (to && tx.transaction_at > to) return false;
    if (query) {
      const haystack = `${tx.note || ''}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function openFilters(data, root) {
  const draft = { ...state };
  openSheet({
    title: t('transactions.filterTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('transactions.filterTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="f-wallet">${t('transactions.wallet')}</label>
          <select class="select" id="f-wallet">
            <option value="all">${t('transactions.allWallets')}</option>
            ${data.wallets.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${draft.wallet === wallet.id ? 'selected' : ''}>${escapeHtml(translateWalletName(wallet))}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="label" for="f-category">${t('transactions.category')}</label>
          <select class="select" id="f-category">
            <option value="all">${t('transactions.allCategories')}</option>
            ${data.categories.map((category) => `<option value="${escapeHtml(category.id)}" ${draft.category === category.id ? 'selected' : ''}>${escapeHtml(translateCategoryName(category))}</option>`).join('')}
          </select>
        </div>
        <div class="form-row">
          <div class="field">
            <label class="label" for="f-from">${t('transactions.from')}</label>
            <input class="input" id="f-from" type="date" value="${escapeHtml(draft.from)}" />
          </div>
          <div class="field">
            <label class="label" for="f-to">${t('transactions.to')}</label>
            <input class="input" id="f-to" type="date" value="${escapeHtml(draft.to)}" />
          </div>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="reset">${t('transactions.reset')}</button>
          <button class="btn primary" type="button" data-act="apply">${t('transactions.applyFilters')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelector('[data-act="apply"]').addEventListener('click', () => {
        const from = sheet.querySelector('#f-from').value;
        const to = sheet.querySelector('#f-to').value;
        if (from && to && from > to) {
          toast(t('transactions.dateOrderError'), 'error');
          return;
        }
        state.wallet = sheet.querySelector('#f-wallet').value;
        state.category = sheet.querySelector('#f-category').value;
        state.from = from;
        state.to = to;
        closeSheet();
        render(root);
      });
      sheet.querySelector('[data-act="reset"]').addEventListener('click', () => {
        Object.assign(state, { wallet: 'all', category: 'all', from: '', to: '' });
        closeSheet();
        render(root);
      });
    },
  });
}
