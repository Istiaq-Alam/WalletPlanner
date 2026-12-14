/**
 * Home: gradient balance hero, monthly budget strip, goals and recent
 * activity for the selected month.
 */

import {
  loadAll, totalBalance, budgetProgress, transactionsBetween, totals, goalProgress, safeToSpend,
} from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMoneyShort, fmtMonth, fmtDate, icon, monthBounds, currencySymbol,
  currentMonth, shiftMonth, openSheet, closeSheet, toast, setBusy, parseAmountToMinor,
  currencyInfo,
} from '../ui.js';
import { putRow, softDeleteRow, getSettings } from '../db-offline.js';
import { openEntrySheet, openTransactionDetail } from './entry-sheet.js';
import { animateMoneyIn, animateBars, staggerIn } from '../animate.js';

let month = currentMonth();
const HIDE_KEY = 'wp_hide_balance';

/** Name of the category that holds most of the money for one side of the ledger. */
function topCategoryName(list, categoryMap) {
  const byCategory = new Map();
  for (const tx of list) {
    const key = tx.category_id || '';
    byCategory.set(key, (byCategory.get(key) || 0) + Number(tx.amount_minor || 0));
  }
  let bestId = '';
  let best = -1;
  for (const [id, total] of byCategory) {
    if (total > best) { best = total; bestId = id; }
  }
  return categoryMap.get(bestId)?.name || '';
}

function withCategory(label, categoryName) {
  return categoryName ? `${label} (${escapeHtml(categoryName)})` : label;
}

export async function render(root) {
  const data = await loadAll();
  const { start, end } = monthBounds(month.year, month.month);
  const monthTx = transactionsBetween(data.transactions, start, end)
    .sort((a, b) => b.transaction_at - a.transaction_at);
  const stats = totals(monthTx);
  const budgets = budgetProgress(data, month.year, month.month);
  const safe = safeToSpend(data, month.year, month.month);
  const goals = goalProgress(data);
  const categories = new Map(data.categories.map((category) => [category.id, category]));
  const topIncome = topCategoryName(monthTx.filter((tx) => tx.type === 'income'), categories);
  const topExpense = topCategoryName(monthTx.filter((tx) => tx.type === 'expense'), categories);
  const recent = monthTx.slice(0, 6);
  const now = new Date();
  const isCurrent = now.getFullYear() === month.year && now.getMonth() + 1 === month.month;
  const hidden = localStorage.getItem(HIDE_KEY) === '1';
  const install = !localStorage.getItem('wp_install_dismissed') && window.__wpInstallPrompt;
  const firstRun = data.transactions.length === 0;
  const total = totalBalance(data);
  const symbol = currencySymbol();

  root.className = 'view view-home';
  root.innerHTML = `
    <div class="col-main">
      ${install ? `
        <div class="install-banner">
          <div class="main">
            <strong>Keep WalletPlanner on your home screen</strong>
            <span>Opens full screen and works with no connection.</span>
          </div>
          <button class="btn sm primary" type="button" data-install>Install</button>
          <button class="icon-btn" type="button" data-install-dismiss aria-label="Not now">${icon('close', 18)}</button>
        </div>` : ''}

      <section class="hero" aria-labelledby="balance-label">
        <div class="hero-top">
          <div class="month-pill" role="group" aria-label="Change month">
            <button type="button" data-month="-1" aria-label="Previous month">${icon('arrowLeft', 14)}</button>
            <span>${escapeHtml(fmtMonth(month.year, month.month))}</span>
            <button type="button" data-month="1" aria-label="Next month" ${isCurrent ? 'disabled' : ''}>${icon('arrowRight', 14)}</button>
          </div>
          <button class="glass-btn pressable" type="button" data-toggle-balance aria-pressed="${hidden}"
            aria-label="${hidden ? 'Show balance' : 'Hide balance'}">${icon(hidden ? 'eyeOff' : 'eye', 18)}</button>
        </div>
        <p class="hero-label" id="balance-label">Your balance</p>
        <p class="hero-amount ${hidden ? 'is-masked' : ''}">
          <span class="balance-real" data-money-minor="${total}">${escapeHtml(fmtMoney(total))}</span>
          <span class="balance-mask" aria-hidden="true">${escapeHtml(symbol)}••••••</span>
        </p>
        <p class="hero-note">${data.wallets.length} ${data.wallets.length === 1 ? 'wallet' : 'wallets'} · ${monthTx.length} ${monthTx.length === 1 ? 'entry' : 'entries'} this month</p>
        <div class="hero-split ${hidden ? 'is-masked' : ''}">
          <div class="hero-half">
            <span class="glass-circle">${icon('arrowDown', 16)}</span>
            <div>
              <p class="hero-sub">${withCategory('Income', topIncome)}</p>
              <p class="hero-sub-amount" data-money-minor="${stats.income}">${escapeHtml(fmtMoney(stats.income))}</p>
            </div>
          </div>
          <div class="hero-half">
            <span class="glass-circle">${icon('arrowUp', 16)}</span>
            <div>
              <p class="hero-sub">${withCategory('Expense', topExpense)}</p>
              <p class="hero-sub-amount" data-money-minor="${stats.expense}">${escapeHtml(fmtMoney(stats.expense))}</p>
            </div>
          </div>
        </div>
      </section>

      <a class="budget-strip card pressable" href="/budgets" data-route="/budgets" aria-label="Open budgets">
        <span class="tile tile-teal">${icon('budget', 22)}</span>
        <span class="strip-main">
          <span class="strip-title">Monthly Budget</span>
          <span class="strip-sub">
            ${budgets.overall
              ? `Spent: <span class="text-expense">${escapeHtml(fmtMoneyShort(budgets.overall.spent))}</span> / ${escapeHtml(fmtMoneyShort(budgets.overall.amount))}`
              : `Spent: ${escapeHtml(fmtMoneyShort(stats.expense))} · no cap set`}
          </span>
        </span>
        <span class="strip-end">
          ${budgets.overall
            ? `<span class="${budgets.overall.over ? 'over' : 'strip-left'}">${budgets.overall.over ? `Over by ${escapeHtml(fmtMoneyShort(-budgets.overall.remaining))}` : `${escapeHtml(fmtMoneyShort(Math.max(budgets.overall.remaining, 0)))} left`}</span>`
            : `<span class="strip-left">Set a cap</span>`}
          ${icon('chevronRight', 16)}
        </span>
      </a>

      <div class="section-head">
        <h2 class="section-title">My Goals</h2>
        ${goals.length ? `<button class="pill-action" type="button" data-add-goal>${icon('plus', 14)} Add Goal</button>` : ''}
      </div>
      ${goals.length ? `
        <div class="goal-list">
          ${goals.map((item) => goalCard(item)).join('')}
        </div>` : `
        <div class="card empty-goal">
          <span class="empty-goal-icon" role="img" aria-label="Goal"></span>
          <h3 class="empty-goal-title">Add your first goal</h3>
          <p class="empty-goal-sub">Save for something meaningful</p>
          <button class="btn mint block" type="button" data-add-goal>${icon('plus', 16)} Add Goal</button>
        </div>`}

      <div class="section-head">
        <h2 class="section-title">Recent Transaction</h2>
        <a class="link-btn" href="/transactions" data-route="/transactions">View All ${icon('chevronRight', 14)}</a>
      </div>
      ${firstRun ? firstRunCard() : recent.length ? `
        <div class="tx-list">
          ${recent.map((tx) => transactionRow(tx, categories)).join('')}
        </div>` : `
        <div class="empty">
          <div class="empty-icon">${icon('inbox', 24)}</div>
          <h3>Nothing recorded in ${escapeHtml(fmtMonth(month.year, month.month))}</h3>
          <p>Add one small expense. A single entry is enough to see how the month tracks.</p>
          <button class="btn primary" type="button" data-add="expense">Add an expense</button>
        </div>`}
    </div>

    <aside class="col-side">
      <section class="card safe-card" aria-labelledby="safe-title">
        <p class="card-title" id="safe-title">Safe to spend</p>
        <p class="safe-amount">${escapeHtml(fmtMoney(Math.max(safe.daily, 0)))}<span class="field-hint"> / day</span></p>
        <p class="safe-hint ${safe.over ? 'bad' : ''}">${escapeHtml(safeCopy(safe, isCurrent))}</p>
        ${safe.plan > 0 ? `
          <div class="bar" role="img" aria-label="${Math.round(safe.percent)} percent of the plan used">
            <div class="bar-fill ${safe.over ? 'bad' : safe.percent > 85 ? 'warn' : ''}" data-fill="${Math.min(safe.percent, 100) / 100}"></div>
          </div>` : `<a class="btn sm block" href="/settings" data-route="/settings">Set monthly income</a>`}
      </section>

      <section class="card">
        <p class="card-title">Wallets</p>
        <div class="stack-sm">${walletLines(data)}</div>
        <a class="link-btn" href="/settings" data-route="/settings">Manage wallets ${icon('chevronRight', 14)}</a>
      </section>

      ${budgets.categories.length ? `
        <section class="card">
          <p class="card-title">Category caps</p>
          ${budgets.categories.slice(0, 4).map((row) => `
            <div class="budget-row">
              <div class="budget-line">
                <span class="budget-name"><span class="dot" style="background:${escapeHtml(row.category.color_hex)}"></span>${escapeHtml(row.category.name)}</span>
                <span class="budget-values">${escapeHtml(fmtMoney(row.spent))} / ${escapeHtml(fmtMoney(row.amount))}</span>
              </div>
              <div class="bar" role="img" aria-label="${escapeHtml(row.category.name)}: ${Math.round(row.percent)} percent used">
                <div class="bar-fill ${row.over ? 'bad' : row.percent > 85 ? 'warn' : ''}" data-fill="${Math.min(row.percent, 100) / 100}"></div>
              </div>
            </div>`).join('')}
        </section>` : ''}
    </aside>`;

  staggerIn(root.querySelector('.col-main'), ':scope > *');
  animateMoneyIn(root, (value) => fmtMoney(value));
  animateBars(root);
  wire(root, data);
}

function wire(root, data) {
  root.querySelectorAll('[data-month]').forEach((button) => {
    button.addEventListener('click', () => {
      month = shiftMonth(month, Number(button.dataset.month));
      render(root);
    });
  });

  root.querySelector('[data-toggle-balance]')?.addEventListener('click', (event) => {
    const button = event.currentTarget;
    const hidden = localStorage.getItem(HIDE_KEY) !== '1';
    localStorage.setItem(HIDE_KEY, hidden ? '1' : '0');
    button.setAttribute('aria-pressed', String(hidden));
    button.setAttribute('aria-label', hidden ? 'Show balance' : 'Hide balance');
    button.innerHTML = icon(hidden ? 'eyeOff' : 'eye', 18);
    root.querySelector('.hero-split')?.classList.toggle('is-masked', hidden);
    root.querySelector('.hero-amount')?.classList.toggle('is-masked', hidden);
  });

  root.querySelectorAll('[data-add]').forEach((button) => {
    button.addEventListener('click', () => openEntrySheet({ type: button.dataset.add }));
  });
  root.querySelectorAll('[data-add-goal]').forEach((button) => {
    button.addEventListener('click', () => openGoalSheet({ root }));
  });
  root.querySelectorAll('[data-edit-goal]').forEach((button) => {
    button.addEventListener('click', () => {
      const item = goalProgress(data).find((row) => row.goal.id === button.dataset.editGoal);
      if (item) openGoalSheet({ item, root });
    });
  });
  root.querySelectorAll('[data-fund-goal]').forEach((button) => {
    button.addEventListener('click', () => {
      const item = goalProgress(data).find((row) => row.goal.id === button.dataset.fundGoal);
      if (item) openFundSheet({ item, root });
    });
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
    const prompt = window.__wpInstallPrompt;
    if (!prompt) return;
    prompt.prompt();
    await prompt.userChoice;
    window.__wpInstallPrompt = null;
    render(root);
  });
  root.querySelector('[data-install-dismiss]')?.addEventListener('click', () => {
    localStorage.setItem('wp_install_dismissed', '1');
    render(root);
  });
}

function goalCard({ goal, saved, target, ratio, done }) {
  return `
    <article class="card goal-card">
      <div class="goal-top">
        <span class="tile tile-${escapeHtml(goal.color_key || 'teal')}">${icon(goal.icon_key || 'target', 20)}</span>
        <div class="goal-main">
          <p class="card-title">${escapeHtml(goal.name)}</p>
          <p class="budget-values">${escapeHtml(fmtMoney(saved))} of ${escapeHtml(fmtMoney(target))}${done ? ' · <span class="text-income">Reached</span>' : ''}</p>
        </div>
        <button class="icon-btn" type="button" data-edit-goal="${escapeHtml(goal.id)}" aria-label="Edit ${escapeHtml(goal.name)}">${icon('edit', 16)}</button>
      </div>
      <div class="bar" role="img" aria-label="${Math.round(ratio * 100)} percent saved">
        <div class="bar-fill ${done ? 'good' : ''}" data-fill="${ratio}"></div>
      </div>
      <button class="btn mint sm block" type="button" data-fund-goal="${escapeHtml(goal.id)}" ${done ? 'disabled' : ''}>${icon('plus', 14)} Add Funds</button>
    </article>`;
}

function openGoalSheet({ item, root }) {
  const goal = item?.goal || null;
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  openSheet({
    title: goal ? 'Edit goal' : 'Add goal',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${goal ? 'Edit goal' : 'Add goal'}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="g-name">Name</label>
          <input class="input" id="g-name" maxlength="60" autocomplete="off" placeholder="New laptop" value="${escapeHtml(goal?.name || '')}" />
          <p class="field-error" id="g-name-error" hidden>Give the goal a name.</p>
        </div>
        <div class="field">
          <label class="label" for="g-target">Target amount</label>
          <input class="input" id="g-target" inputmode="decimal" autocomplete="off" placeholder="0.00"
            value="${goal ? (Number(goal.target_amount_minor) / decimals).toFixed(2) : ''}" />
          <p class="field-error" id="g-target-error" hidden>Enter an amount greater than zero.</p>
        </div>
        <div class="sheet-actions">
          ${goal ? '<button class="btn danger" type="button" data-act="delete">Remove</button>' : ''}
          <button class="btn primary" type="button" data-act="save">Save goal</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const name = sheet.querySelector('#g-name').value.trim();
        const target = parseAmountToMinor(sheet.querySelector('#g-target').value);
        sheet.querySelector('#g-name-error').hidden = Boolean(name);
        sheet.querySelector('#g-target-error').hidden = Boolean(target && target > 0);
        if (!name || !target || target <= 0) return;
        const saved = item ? item.saved : 0;
        const save = event.currentTarget;
        setBusy(save, true, 'Saving');
        try {
          await putRow('goals', {
            ...(goal || {}),
            name,
            target_amount_minor: target,
            saved_amount_minor: saved,
            icon_key: goal?.icon_key || 'target',
            color_key: goal?.color_key || 'teal',
            is_completed: saved >= target ? 1 : 0,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Goal saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('goals', goal.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast('Goal removed.');
        render(root);
      });
    },
  });
}

function openFundSheet({ item, root }) {
  const { goal, saved, target } = item;
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  const remaining = Math.max(target - saved, 0);
  openSheet({
    title: 'Add funds',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">Add funds to ${escapeHtml(goal.name)}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="f-amount">Amount</label>
          <input class="input" id="f-amount" inputmode="decimal" autocomplete="off" placeholder="0.00"
            value="${remaining ? (remaining / decimals).toFixed(2) : ''}" />
          <p class="field-hint">${escapeHtml(fmtMoney(remaining))} left to reach the target.</p>
          <p class="field-error" id="f-error" hidden>Enter an amount greater than zero.</p>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">Cancel</button>
          <button class="btn primary" type="button" data-act="save">Add funds</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const amount = parseAmountToMinor(sheet.querySelector('#f-amount').value);
        if (!amount || amount <= 0) {
          sheet.querySelector('#f-error').hidden = false;
          return;
        }
        const save = event.currentTarget;
        setBusy(save, true, 'Saving');
        try {
          const nextSaved = saved + amount;
          await putRow('goal_details', {
            goal_id: goal.id,
            amount_minor: amount,
            type: 'contribution',
            created_at: Date.now(),
          });
          await putRow('goals', {
            ...goal,
            saved_amount_minor: nextSaved,
            is_completed: nextSaved >= target ? 1 : 0,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Funds added.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
    },
  });
}

function safeCopy(safe, isCurrent) {
  if (safe.over) return `Short by ${fmtMoney(-safe.remaining)}.`;
  if (safe.remaining <= 0) return 'Add money to a wallet, or set a budget, to see a daily figure.';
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
      <span class="setting-value">${escapeHtml(fmtMoney(total))}</span>
    </div>`).join('');
}

function transactionRow(tx, categories) {
  const category = categories.get(tx.category_id);
  const color = category?.color_hex || '#7b857f';
  return `
    <button class="tx-row pressable" type="button" data-tx="${escapeHtml(tx.id)}">
      <span class="tile tile-sm" style="background:${escapeHtml(color)}">${icon(category?.icon_key || 'tag', 20)}</span>
      <span class="tx-main">
        <span class="tx-title">${escapeHtml(tx.note || category?.name || 'Transaction')}</span>
        <span class="tx-meta">${escapeHtml(fmtDate(tx.transaction_at))}</span>
      </span>
      <span class="tx-amount ${tx.type}">${tx.type === 'income' ? '+' : '−'}${escapeHtml(fmtMoney(tx.amount_minor))}</span>
    </button>`;
}

function firstRunCard() {
  return `
    <div class="card empty-goal">
      <span class="tile tile-teal tile-lg">${icon('sparkles', 24)}</span>
      <h3 class="card-title">One entry is enough to begin</h3>
      <p class="page-sub">Record what you spent today. WalletPlanner keeps it on this device and shows where the month is heading.</p>
      <button class="btn primary block" type="button" data-add="expense">Add your first expense</button>
      <p class="field-hint">Set a monthly income in Settings, then a budget, and the daily figure appears here.</p>
    </div>`;
}
