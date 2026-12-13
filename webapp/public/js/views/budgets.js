/**
 * Budgets: one cap for the month plus optional caps per category.
 */

import { loadAll, budgetProgress } from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMonth, icon, openSheet, closeSheet, toast, setBusy,
  currentMonth, shiftMonth, parseAmountToMinor, currencySymbol, currencyInfo,
} from '../ui.js';
import { putRow, softDeleteRow } from '../db-offline.js';

let month = currentMonth();

export async function render(root) {
  const data = await loadAll();
  const progress = budgetProgress(data, month.year, month.month);
  const existingOverall = progress.overall;
  const overallRow = existingOverall?.row || null;
  const usedCategories = new Set(progress.categories.map((row) => row.category.id));
  const available = data.categories.filter((category) => category.type === 'expense' && !usedCategories.has(category.id));
  const now = new Date();
  const isCurrent = now.getFullYear() === month.year && now.getMonth() + 1 === month.month;

  root.className = 'view';
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Budgets</h1>
        <p class="page-sub">${escapeHtml(fmtMonth(month.year, month.month))}${existingOverall?.repeats && !isCurrent ? ' · repeats monthly' : ''}</p>
      </div>
      <div class="segmented" role="group" aria-label="Change month">
        <button type="button" data-month="-1" aria-label="Previous month">${icon('arrowLeft', 18)}</button>
        <button type="button" data-month="1" aria-label="Next month" ${isCurrent ? 'disabled' : ''}>${icon('arrowRight', 18)}</button>
      </div>
    </div>

    <section class="card">
      <div class="budget-line">
        <p class="card-title">Month total</p>
        ${overallRow ? `<p class="budget-values">${fmtMoney(existingOverall.spent)} of ${fmtMoney(existingOverall.amount)}</p>` : ''}
      </div>
      ${overallRow ? `
        <p class="safe-amount" style="margin-top:6px">${fmtMoney(Math.max(existingOverall.remaining, 0))} <span class="field-hint">left</span></p>
        <div class="progress" style="margin-top:12px" role="img"
          aria-label="${Math.round(existingOverall.percent)} percent of the month budget used">
          <div class="progress-bar ${existingOverall.over ? 'bad' : existingOverall.percent > 85 ? 'warn' : ''}"
            style="transform:scaleX(${Math.min(existingOverall.percent, 100) / 100})"></div>
        </div>
        <div class="budget-line" style="margin-top:8px">
          <span class="budget-values">${Math.round(existingOverall.percent)}% used${existingOverall.repeats ? ' · repeats every month' : ''}</span>
          <span class="budget-values">${existingOverall.over ? `<span class="over">Over by ${fmtMoney(-existingOverall.remaining)}</span>` : `${fmtMoney(existingOverall.remaining)} remaining`}</span>
        </div>
        ${existingOverall.over ? `<div class="notice" style="margin-top:12px">${icon('alert', 18)}<span>This month is over the cap. Lower a category cap or add income to rebalance.</span></div>` : ''}
        <div style="display:flex;gap:8px;margin-top:16px">
          <button class="btn" type="button" data-edit-overall>Edit cap</button>
          <button class="btn danger" type="button" data-delete-overall>Remove</button>
        </div>
      ` : `
        <p class="page-sub" style="margin-top:4px">No cap for this month. One number is enough to get a daily spending figure.</p>
        <button class="btn primary" type="button" data-edit-overall style="margin-top:12px">${icon('plus', 18)} Set month budget</button>
      `}
    </section>

    <div class="section-head">
      <h2 class="section-title">Category caps <span class="muted">${progress.categories.length}</span></h2>
      <button class="btn sm" type="button" data-add-category ${available.length ? '' : 'disabled'}>${icon('plus', 16)} Add</button>
    </div>

    ${progress.categories.length ? `
      <div class="card">
        ${progress.categories.map((row) => `
          <div class="budget-row">
            <div class="budget-line">
              <p class="budget-name">
                <span class="dot" style="background:${escapeHtml(row.category.color_hex)}"></span>
                ${escapeHtml(row.category.name)}
              </p>
              <div style="display:flex;align-items:center;gap:4px">
                <p class="budget-values">${fmtMoney(row.spent)} / ${fmtMoney(row.amount)}</p>
                <button class="icon-btn" type="button" data-edit-category="${escapeHtml(row.detail.id)}"
                  aria-label="Edit ${escapeHtml(row.category.name)} cap" style="width:36px;height:36px">${icon('edit', 16)}</button>
              </div>
            </div>
            <div class="progress" role="img" aria-label="${escapeHtml(row.category.name)}: ${Math.round(row.percent)} percent used">
              <div class="progress-bar ${row.over ? 'bad' : row.percent > 85 ? 'warn' : ''}"
                style="transform:scaleX(${Math.min(row.percent, 100) / 100})"></div>
            </div>
            ${row.over
              ? `<p class="budget-values"><span class="over">Over by ${fmtMoney(-row.remaining)}</span></p>`
              : `<p class="budget-values">${fmtMoney(row.remaining)} left</p>`}
          </div>`).join('')}
      </div>` : `
      <div class="empty">
        <div class="empty-icon">${icon('budget', 24)}</div>
        <h3>No category caps yet</h3>
        <p>Cap the categories that tend to drift, like food or fun. The rest stay uncapped.</p>
        <button class="btn primary" type="button" data-add-category ${available.length ? '' : 'disabled'}>Add a category cap</button>
      </div>`}

    <div class="card" style="margin-top:24px">
      <p class="card-title">How the daily figure works</p>
      <p class="page-sub" style="margin-top:6px">Safe to spend takes the month cap (or your expected income when no cap is set), subtracts what you have spent, and divides the rest by the days left. It updates after every entry.</p>
    </div>`;

  root.querySelectorAll('[data-month]').forEach((button) => {
    button.addEventListener('click', () => {
      month = shiftMonth(month, Number(button.dataset.month));
      render(root);
    });
  });

  root.querySelectorAll('[data-edit-overall]').forEach((button) => {
    button.addEventListener('click', () => openOverallSheet(overallRow, root));
  });
  root.querySelector('[data-delete-overall]')?.addEventListener('click', async () => {
    if (!overallRow) return;
    await softDeleteRow('budgets', overallRow.id);
    window.dispatchEvent(new Event('pl:changed'));
    toast('Month budget removed.');
    render(root);
  });
  root.querySelectorAll('[data-add-category]').forEach((button) => {
    button.addEventListener('click', () => openCategorySheet({ categories: available, root }));
  });
  root.querySelectorAll('[data-edit-category]').forEach((button) => {
    button.addEventListener('click', () => {
      const row = progress.categories.find((item) => item.detail.id === button.dataset.editCategory);
      if (row) openCategorySheet({ row, root });
    });
  });
}

function openOverallSheet(existing, root) {
  const settingsMinor = existing?.amount_minor ?? 0;
  const decimals = 10 ** currencyInfo().decimals;
  openSheet({
    title: 'Month budget',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">Month budget</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="b-amount">Cap for ${escapeHtml(fmtMonth(month.year, month.month))}</label>
          <div class="amount-box" style="padding:12px">
            <div class="amount-type"><span>${escapeHtml(currencySymbol())}</span><span>${escapeHtml(fmtMonth(month.year, month.month))}</span></div>
            <input class="input" id="b-amount" inputmode="decimal" autocomplete="off"
              style="border:0;background:transparent;padding:0;font-size:32px;font-weight:800;text-align:right;min-height:44px"
              value="${settingsMinor ? (settingsMinor / decimals).toFixed(2) : ''}" placeholder="0.00" aria-describedby="b-amount-hint" />
          </div>
          <p class="field-hint" id="b-amount-hint">Spending above this cap shows as over budget.</p>
          <p class="field-error" id="b-error" hidden>Enter an amount greater than zero.</p>
        </div>
        <label class="setting-row" style="border:0;padding:8px 0;gap:12px;min-height:44px">
          <span class="setting-main">
            <span class="setting-title">Repeat every month</span>
            <span class="setting-sub">Applies to new months too.</span>
          </span>
          <button class="switch" type="button" role="switch" aria-checked="${existing?.is_every_month ? 'true' : 'false'}" data-repeat></button>
        </label>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">Cancel</button>
          <button class="btn primary" type="button" data-act="save">Save budget</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      const toggle = sheet.querySelector('[data-repeat]');
      toggle.addEventListener('click', () => toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true')));
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const minor = parseAmountToMinor(sheet.querySelector('#b-amount').value);
        if (!minor || minor <= 0) {
          sheet.querySelector('#b-error').hidden = false;
          return;
        }
        setBusy(save, true, 'Saving');
        try {
          await putRow('budgets', {
            ...(existing || {}),
            amount_minor: minor,
            month: month.month,
            year: month.year,
            is_every_month: toggle.getAttribute('aria-checked') === 'true' ? 1 : 0,
          });
          window.dispatchEvent(new Event('pl:changed'));
          closeSheet();
          toast('Month budget saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
    },
  });
}

function openCategorySheet({ row, categories = [], root }) {
  const isEdit = Boolean(row);
  openSheet({
    title: isEdit ? 'Edit category cap' : 'Add category cap',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${isEdit ? 'Edit category cap' : 'Add category cap'}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        ${isEdit ? `
          <div class="field"><span class="label">Category</span>
            <p class="budget-name" style="min-height:32px">${icon(row.category.icon_key, 18)} ${escapeHtml(row.category.name)}</p>
          </div>` : `
          <div class="field">
            <label class="label" for="c-category">Category</label>
            <select class="select" id="c-category">
              ${categories.map((category) => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`).join('')}
            </select>
          </div>`}
        <div class="field">
          <label class="label" for="c-amount">Cap amount</label>
          <input class="input" id="c-amount" inputmode="decimal" autocomplete="off"
            value="${row ? (row.detail.amount_minor / 10 ** currencyInfo().decimals).toFixed(2) : ''}" placeholder="0.00" />
          <p class="field-error" id="c-error" hidden>Enter an amount greater than zero.</p>
        </div>
        <div class="sheet-actions">
          ${isEdit ? '<button class="btn danger" type="button" data-act="delete">Remove</button>' : ''}
          <button class="btn primary" type="button" data-act="save">Save</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const minor = parseAmountToMinor(sheet.querySelector('#c-amount').value);
        if (!minor || minor <= 0) {
          sheet.querySelector('#c-error').hidden = false;
          return;
        }
        setBusy(save, true, 'Saving');
        try {
          const categoryId = isEdit ? row.category.id : sheet.querySelector('#c-category').value;
          await putRow('budget_details', {
            ...(isEdit ? row.detail : {}),
            category_id: categoryId,
            amount_minor: minor,
            month: month.month,
            year: month.year,
          });
          window.dispatchEvent(new Event('pl:changed'));
          closeSheet();
          toast('Category cap saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('budget_details', row.detail.id);
        window.dispatchEvent(new Event('pl:changed'));
        closeSheet();
        toast('Category cap removed.');
        render(root);
      });
    },
  });
}
