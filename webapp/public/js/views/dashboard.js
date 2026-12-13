/**
 * Home: balance, safe-to-spend, month totals, budget progress and recent
 * activity for the selected month.
 */

import {
  loadAll, totalBalance, safeToSpend, budgetProgress, transactionsBetween, totals,
} from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMonth, fmtDate, fmtDayLabel, icon, monthBounds,
  currentMonth, shiftMonth, sumBy,
} from '../ui.js';
import { openEntrySheet, openTransactionDetail } from './entry-sheet.js';

let month = currentMonth();

export async function render(root) {
  const data = await loadAll();
  const { start, end } = monthBounds(month.year, month.month);
  const monthTx = transactionsBetween(data.transactions, start, end)
    .sort((a, b) => b.transaction_at - a.transaction_at);
  const stats = totals(monthTx);
  const safe = safeToSpend(data, month.year, month.month);
  const budgets = budgetProgress(data, month.year, month.month);
  const categories = new Map(data.categories.map((category) => [category.id, category]));
  const recent = monthTx.slice(0, 6);
  const now = new Date();
  const isCurrent = now.getFullYear() === month.year && now.getMonth() + 1 === month.month;
  const install = !localStorage.getItem('pl_install_dismissed') && window.__plInstallPrompt;
  const firstRun = data.transactions.length === 0;

  const safeTone = safe.plan === 0 ? '' : safe.over ? 'bad' : safe.percent > 85 ? 'warn' : '';
  const ringOffset = 2 * Math.PI * 34 * (1 - Math.min(safe.percent, 100) / 100);

  root.className = 'view view-home';
  root.innerHTML = `
    <div class="col-main">
      <div class="page-head">
        <div>
          <p class="page-sub">${isCurrent ? 'This month' : 'Reviewing'}</p>
          <h1 class="page-title">${escapeHtml(fmtMonth(month.year, month.month))}</h1>
        </div>
        <div class="segmented" role="group" aria-label="Change month">
          <button type="button" data-month="-1" aria-label="Previous month">${icon('arrowLeft', 18)}</button>
          <button type="button" data-month="1" aria-label="Next month" ${isCurrent ? 'disabled' : ''}>${icon('arrowRight', 18)}</button>
        </div>
      </div>

      <section class="hero" aria-labelledby="balance-label">
        <div class="hero-row">
          <div>
            <p class="hero-label" id="balance-label">Total balance</p>
            <p class="hero-amount">${fmtMoney(totalBalance(data))}</p>
            <p class="hero-note">${data.wallets.length} ${data.wallets.length === 1 ? 'wallet' : 'wallets'} · ${monthTx.length} ${monthTx.length === 1 ? 'entry' : 'entries'} this month</p>
          </div>
        </div>
        <div class="hero-actions">
          <button class="btn btn-ghost" type="button" data-add="expense">${icon('minus', 18)} Expense</button>
          <button class="btn btn-ghost" type="button" data-add="income">${icon('plus', 18)} Income</button>
        </div>
      </section>

      <div class="stat-grid">
        <div class="stat">
          <p class="stat-label">${icon('arrowDown', 14)} Income</p>
          <p class="stat-value income">${fmtMoney(stats.income)}</p>
        </div>
        <div class="stat">
          <p class="stat-label">${icon('arrowUp', 14)} Expenses</p>
          <p class="stat-value expense">${fmtMoney(stats.expense)}</p>
        </div>
      </div>

      ${firstRun ? firstRunCard() : `
        <div class="section-head">
          <h2 class="section-title">Recent activity</h2>
          <a class="link-btn" href="/transactions" data-route="/transactions">See all ${icon('chevronRight', 14)}</a>
        </div>
        ${recent.length ? `
          <div class="tx-list">
            ${recent.map((tx) => transactionRow(tx, categories)).join('')}
          </div>` : `
          <div class="empty">
            <div class="empty-icon">${icon('inbox', 24)}</div>
            <h3>Nothing recorded in ${escapeHtml(fmtMonth(month.year, month.month))}</h3>
            <p>Add one small expense. A single entry is enough to see how the month tracks.</p>
            <button class="btn primary" type="button" data-add="expense">Add an expense</button>
          </div>`}
      `}

      <div class="section-head">
        <h2 class="section-title">Budget check</h2>
        <a class="link-btn" href="/budgets" data-route="/budgets">Manage ${icon('chevronRight', 14)}</a>
      </div>
      ${budgets.overall || budgets.categories.length ? `
        <div class="card">
          ${budgets.overall ? `
            <div class="budget-line">
              <p class="budget-name">Month total</p>
              <p class="budget-values">${fmtMoney(budgets.overall.spent)} of ${fmtMoney(budgets.overall.amount)}</p>
            </div>
            <div class="progress" style="margin-top:6px" role="img"
              aria-label="${Math.round(budgets.overall.percent)} percent of the month budget used">
              <div class="progress-bar ${budgets.overall.percent > 100 ? 'bad' : budgets.overall.percent > 85 ? 'warn' : ''}"
                style="transform:scaleX(${Math.min(budgets.overall.percent, 100) / 100})"></div>
            </div>
            ${budgets.overall.over ? `<p class="budget-values" style="margin-top:6px"><span class="over">Over by ${fmtMoney(-budgets.overall.remaining)}</span></p>` : ''}
          ` : ''}
          ${budgets.categories.slice(0, 3).map((row) => `
            <div class="budget-row">
              <div class="budget-line">
                <p class="budget-name">
                  <span class="dot" style="background:${escapeHtml(row.category.color_hex)}"></span>
                  ${escapeHtml(row.category.name)}
                </p>
                <p class="budget-values">${fmtMoney(row.spent)} / ${fmtMoney(row.amount)}</p>
              </div>
              <div class="progress" role="img" aria-label="${escapeHtml(row.category.name)}: ${Math.round(row.percent)} percent used">
                <div class="progress-bar ${row.over ? 'bad' : row.percent > 85 ? 'warn' : ''}"
                  style="transform:scaleX(${Math.min(row.percent, 100) / 100})"></div>
              </div>
            </div>`).join('')}
        </div>` : `
        <div class="card card-flat" style="border-style:dashed">
          <p class="card-title">No budget for this month yet</p>
          <p class="page-sub" style="margin-top:4px">Set one monthly cap and PocketLedger works out a daily figure to live by.</p>
          <a class="btn primary sm" href="/budgets" data-route="/budgets" style="margin-top:12px;display:inline-flex">Set a budget</a>
        </div>`}
    </div>

    <aside class="col-side">
      ${install ? `
        <div class="install-banner" style="margin-bottom:16px">
          <div class="main">
            <strong>Keep PocketLedger on your home screen</strong>
            <span>Opens full screen and works with no connection.</span>
          </div>
          <button class="btn sm primary" type="button" data-install>Install</button>
          <button class="icon-btn" type="button" data-install-dismiss aria-label="Not now">${icon('close', 18)}</button>
        </div>` : ''}

      <section class="card" aria-labelledby="safe-title" style="margin-top:16px">
        <div class="safe-card">
          <div class="safe-ring" aria-hidden="true">
            <svg viewBox="0 0 84 84">
              <circle cx="42" cy="42" r="34" fill="none" stroke="var(--surface-muted)" stroke-width="10" />
              <circle cx="42" cy="42" r="34" fill="none" stroke="${safeTone === 'bad' ? 'var(--expense-color)' : safeTone === 'warn' ? 'var(--warning-color)' : 'var(--accent-primary)'}"
                stroke-width="10" stroke-linecap="round"
                stroke-dasharray="${2 * Math.PI * 34}" stroke-dashoffset="${ringOffset}" />
            </svg>
            <span class="safe-ring-label">${Math.round(Math.min(safe.percent, 100))}%</span>
          </div>
          <div class="safe-copy">
            <p class="card-title" id="safe-title">Safe to spend</p>
            <p class="safe-amount">${fmtMoney(Math.max(safe.daily, 0))}<span class="field-hint"> / day</span></p>
            <p class="safe-hint ${safeTone}">${safeCopy(safe, isCurrent)}</p>
          </div>
        </div>
        ${safe.plan > 0 ? `
          <div class="progress" style="margin-top:16px" role="img" aria-label="${Math.round(safe.percent)} percent of the plan used">
            <div class="progress-bar ${safeTone}" style="transform:scaleX(${Math.min(safe.percent, 100) / 100})"></div>
          </div>
          <p class="budget-values" style="margin-top:8px">${fmtMoney(safe.spent)} of ${fmtMoney(safe.plan)} ${safe.planSource === 'budget' ? 'budget' : 'expected income'} used</p>
        ` : `<a class="btn sm block" href="/settings" data-route="/settings" style="margin-top:16px">Set monthly income</a>`}
      </section>

      <section class="card" style="margin-top:16px">
        <p class="card-title">Where the money sits</p>
        <div style="margin-top:12px" class="stack-sm">
          ${walletLines(data)}
        </div>
        <a class="link-btn" href="/settings" data-route="/settings" style="margin-top:4px">Manage wallets ${icon('chevronRight', 14)}</a>
      </section>

      <div class="card" style="margin-top:16px">
        <p class="card-title">This month at a glance</p>
        <ul style="margin-top:12px" class="stack-xs">
          <li class="budget-line"><span class="setting-title">Entries</span><span class="setting-value">${monthTx.length}</span></li>
          <li class="budget-line"><span class="setting-title">Average day</span><span class="setting-value">${fmtMoney(monthTx.length ? Math.round(stats.expense / Math.max(new Date(month.year, month.month, 0).getDate(), 1)) : 0)}</span></li>
          <li class="budget-line"><span class="setting-title">Largest expense</span><span class="setting-value">${fmtMoney(sumBy(monthTx.filter((t) => t.type === 'expense'), (t) => t.amount_minor) ? Math.max(...monthTx.filter((t) => t.type === 'expense').map((t) => t.amount_minor)) : 0)}</span></li>
        </ul>
      </div>
    </aside>`;

  root.querySelectorAll('[data-month]').forEach((button) => {
    button.addEventListener('click', () => {
      month = shiftMonth(month, Number(button.dataset.month));
      render(root);
    });
  });
  root.querySelectorAll('[data-add]').forEach((button) => {
    button.addEventListener('click', () => openEntrySheet({ type: button.dataset.add }));
  });
  root.querySelectorAll('[data-route]').forEach((link) => {
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      import('../router.js').then(({ navigate }) => navigate(link.getAttribute('data-route')));
    });
  });
  root.querySelectorAll('[data-tx]').forEach((button) => {
    button.addEventListener('click', async () => {
      const tx = data.transactions.find((row) => row.id === button.dataset.tx);
      if (tx) await openTransactionDetail(tx);
    });
  });
  root.querySelector('[data-install]')?.addEventListener('click', async () => {
    const prompt = window.__plInstallPrompt;
    if (!prompt) return;
    prompt.prompt();
    await prompt.userChoice;
    window.__plInstallPrompt = null;
    render(root);
  });
  root.querySelector('[data-install-dismiss]')?.addEventListener('click', () => {
    localStorage.setItem('pl_install_dismissed', '1');
    render(root);
  });
}

function safeCopy(safe, isCurrent) {
  if (safe.plan <= 0) return 'Add income or a budget to see a daily figure.';
  if (safe.over) return `Over the plan by ${fmtMoney(-safe.remaining)}.`;
  if (!isCurrent) return `${fmtMoney(safe.remaining)} was left at the end of the month.`;
  return `${fmtMoney(safe.remaining)} left for ${safe.daysLeft} ${safe.daysLeft === 1 ? 'day' : 'days'}.`;
}

function walletLines(data) {
  const byWallet = new Map(data.wallets.map((wallet) => [wallet.id, { wallet, total: Number(wallet.opening_balance_minor) || 0 }]));
  for (const tx of data.transactions) {
    const bucket = byWallet.get(tx.wallet_id);
    if (!bucket) continue;
    bucket.total += (tx.type === 'income' ? 1 : -1) * (Number(tx.amount_minor) || 0);
  }
  return [...byWallet.values()].map(({ wallet, total }) => `
    <div class="budget-line">
      <span class="budget-name"><span class="dot" style="background:${escapeHtml(wallet.color_hex)}"></span>${escapeHtml(wallet.name)}</span>
      <span class="setting-value">${fmtMoney(total)}</span>
    </div>`).join('');
}

function transactionRow(tx, categories) {
  const category = categories.get(tx.category_id);
  return `
    <button class="tx-row" type="button" data-tx="${escapeHtml(tx.id)}">
      <span class="avatar" style="background:${escapeHtml(category?.color_hex || '#7b857f')}22;color:${escapeHtml(category?.color_hex || '#7b857f')}">
        ${icon(category?.icon_key || 'tag', 20)}
      </span>
      <span class="tx-main">
        <span class="tx-title">${escapeHtml(tx.note || category?.name || 'Transaction')}</span>
        <span class="tx-meta">${escapeHtml(category?.name || 'Uncategorised')} · ${escapeHtml(fmtDate(tx.transaction_at))}</span>
      </span>
      <span class="tx-amount ${tx.type}">${tx.type === 'income' ? '+' : '−'}${fmtMoney(tx.amount_minor)}</span>
    </button>`;
}

function firstRunCard() {
  return `
    <div class="section-head"><h2 class="section-title">Start here</h2><span class="field-hint">Takes 20 seconds</span></div>
    <div class="card" style="display:grid;gap:16px">
      <div class="empty" style="border:0;padding:8px 0;background:none;text-align:left">
        <div class="empty-icon" style="margin:0 0 12px">${icon('sparkles', 24)}</div>
        <h3>One entry is enough to begin</h3>
        <p style="margin:4px 0 16px">Record what you spent today. PocketLedger keeps it on this device and shows where the month is heading.</p>
        <button class="btn primary" type="button" data-add="expense">Add your first expense</button>
      </div>
      <div class="tx-meta">Tips: set a monthly income in Settings, then a budget, and the daily figure appears here.</div>
    </div>`;
}
