/**
 * Budgets: one cap for the month plus optional caps per category.
 */

import { loadAll, budgetProgress } from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMonth, icon, openSheet, closeSheet, toast, setBusy, progressRing,
  currentMonth, shiftMonth, parseAmountToMinor, currencySymbol, currencyInfo,
} from '../ui.js';
import { putRow, softDeleteRow, getSettings } from '../db-offline.js';
import { t, localizeDigits, dateLocale, translateCategoryName } from '../i18n.js';
import { animateRings, animateMoneyIn, animateBars, staggerIn } from '../animate.js';
import { categoryIconKey } from '../mrt.js';

let month = currentMonth();

export async function render(root) {
  const data = await loadAll();
  const progress = budgetProgress(data, month.year, month.month);
  const overall = progress.overall;
  const overallRow = overall?.row || null;
  const capByCategory = new Map(progress.categories.map((row) => [row.category.id, row]));
  const expenseCategories = data.categories.filter((category) => category.type === 'expense');
  const now = new Date();
  const isCurrent = now.getFullYear() === month.year && now.getMonth() + 1 === month.month;
  const monthLabel = shortMonth(month);
  const monthSpent = progress.spent || 0;
  // Without a month cap the ring still shows real spending, measured against
  // the income from settings when one is set.
  const plan = overall ? overall.amount : Number(data.settings.monthly_income_minor) || 0;
  const remaining = overall ? Math.max(overall.remaining, 0) : Math.max(plan - monthSpent, 0);
  const ratio = plan > 0 ? Math.min(monthSpent / plan, 1) : 0;
  const isOver = plan > 0 && monthSpent > plan;
  const ringColor = isOver ? '#E53935' : 'url(#ring-gradient)';
  const availableCount = expenseCategories.filter((category) => !capByCategory.has(category.id)).length;

  root.className = 'view view-budgets';
  root.innerHTML = `
    <svg width="0" height="0" class="svg-defs" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="ring-gradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--accent-bright)" />
          <stop offset="100%" stop-color="var(--accent-primary)" />
        </linearGradient>
      </defs>
    </svg>

    <section class="card ring-card" aria-labelledby="ring-title" data-tour="budget-ring">
      <div class="ring-card-head">
        <div class="month-pill month-pill-light" role="group" aria-label="${t('dashboard.changeMonth')}">
          <button type="button" data-month="-1" aria-label="${t('dashboard.previousMonth')}">${icon('arrowLeft', 14)}</button>
          <span id="ring-title">${escapeHtml(monthLabel)}</span>
          <button type="button" data-month="1" aria-label="${t('dashboard.nextMonth')}" ${isCurrent ? 'disabled' : ''}>${icon('arrowRight', 14)}</button>
        </div>
        <button class="icon-btn icon-btn-mint pressable" type="button" data-edit-overall aria-label="${t('budgets.editMonthBudget')}">${icon('edit', 16)}</button>
      </div>

      <div class="ring-wrap">
        ${progressRing(ratio, {
          size: 210,
          stroke: 22,
          color: ringColor,
          track: 'var(--ring-track)',
          label: `
            <span class="ring-icon">${icon('wallet', 26)}</span>
            <span class="ring-amount tnum" data-money-minor="${overallRow ? remaining : monthSpent}">${escapeHtml(fmtMoney(overallRow ? remaining : monthSpent))}</span>
            <span class="ring-sub">${overallRow ? (overall.over ? t('budgets.overBudget') : t('budgets.leftToSpend')) : t('budgets.spentNoCap')}</span>`,
        })}
      </div>

      <div class="ring-footer">
        <div>
          <p class="ring-foot-label">${t('budgets.spent')}</p>
          <p class="ring-foot-value text-expense tnum">${escapeHtml(fmtMoney(monthSpent))}</p>
        </div>
        <div class="ring-foot-right">
          <p class="ring-foot-label">${t('budgets.monthly')}</p>
          <p class="ring-foot-value tnum">${escapeHtml(overallRow ? fmtMoney(overall.amount) : '—')}</p>
        </div>
      </div>

      ${overallRow ? `
        <p class="ring-meta">${escapeHtml(t('budgets.usedPercent', { percent: Math.round(overall.percent) }))}${overallRow.is_every_month ? t('budgets.repeats') : ''}${overall.over ? t('budgets.overBySpan', { amount: fmtMoney(-overall.remaining) }) : ''}</p>
        <button class="btn ghost block" type="button" data-delete-overall>${t('budgets.removeMonthBudget')}</button>
      ` : `
        <button class="btn mint block" type="button" data-edit-overall>${icon('plus', 16)} ${t('budgets.setMonthBudget')}</button>
      `}
    </section>

    <div class="section-head" data-tour="budget-categories">
      <h2 class="section-title">${t('budgets.categories')}</h2>
      <button class="split-pill pressable" type="button" data-add-category ${availableCount ? '' : 'disabled'}>
        <span class="split-plus">${icon('plus', 16)}</span>
        <span class="split-label">${t('budgets.addNew')}</span>
      </button>
    </div>

    <div class="category-list">
      ${expenseCategories.length ? expenseCategories.map((category) => categoryCard(
        category,
        capByCategory.get(category.id),
        (progress.spentByCategory && progress.spentByCategory.get(category.id)) || 0,
      )).join('') : `
        <div class="empty">
          <div class="empty-icon">${icon('budget', 24)}</div>
          <h3>${t('budgets.noExpenseCategories')}</h3>
          <p>${t('budgets.noExpenseCategoriesSub')}</p>
        </div>`}
    </div>

    <p class="card-foot-note">${t('budgets.footNote')}</p>`;

  staggerIn(root, '.category-list > *', 50);
  animateRings(root);
  animateMoneyIn(root, (value) => fmtMoney(value));
  animateBars(root);
  wire(root, { data, progress, capByCategory, expenseCategories, available: expenseCategories.filter((c) => !capByCategory.has(c.id)) });
}

function wire(root, ctx) {
  const { progress, capByCategory, available } = ctx;
  const overallRow = progress.overall?.row || null;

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
    const { confirmSheet } = await import('../ui.js');
    const ok = await confirmSheet({ title: t('common.deleteConfirmTitle'), message: t('common.deleteConfirmMessage'), confirmLabel: t('common.remove'), danger: true });
    if (!ok) return;
    await softDeleteRow('budgets', overallRow.id);
    window.dispatchEvent(new Event('wp:changed'));
    toast(t('budgets.monthBudgetRemoved'));
    render(root);
  });
  root.querySelectorAll('[data-add-category]').forEach((button) => {
    button.addEventListener('click', () => openCategorySheet({ categories: available, root }));
  });
  root.querySelectorAll('[data-set-category]').forEach((button) => {
    button.addEventListener('click', () => {
      const categoryId = button.dataset.setCategory;
      const row = capByCategory.get(categoryId);
      if (row) {
        openCategorySheet({ row, root });
      } else {
        const category = available.find((c) => c.id === categoryId);
        if (category) openCategorySheet({ categories: [category], root });
      }
    });
  });
}

function categoryCard(category, row, monthSpent = 0) {
  const color = escapeHtml(category.color_hex || '#078A6E');
  // Spending shows even when the category has no cap yet.
  const spent = row ? row.spent : monthSpent;
  const percent = row ? Math.min(row.percent, 100) / 100 : 0;
  const tone = row?.over ? 'bad' : row && row.percent > 85 ? 'warn' : '';
  return `
    <article class="card cat-card">
      <div class="cat-top">
        <span class="tile" style="background:${color}">${icon(categoryIconKey(category), 22)}</span>
        <div class="cat-main">
          <p class="cat-name">${escapeHtml(translateCategoryName(category))}</p>
          <p class="budget-values tnum">${row ? escapeHtml(t('budgets.capValue', { amount: fmtMoney(row.amount) })) : t('budgets.noCapSet')}</p>
        </div>
        <button class="pill-mint pressable" type="button" data-set-category="${escapeHtml(category.id)}"
          aria-label="${escapeHtml(t(row ? 'budgets.editBudgetAria' : 'budgets.setBudgetAria', { name: translateCategoryName(category) }))}">
          ${row ? t('budgets.editBudget') : t('budgets.setBudget')}
        </button>
      </div>
      <div class="cat-foot">
        <span class="budget-values">${t('dashboard.spent')} <span class="text-expense tnum">${escapeHtml(fmtMoney(spent))}</span></span>
        ${row ? `<span class="budget-values ${row.over ? 'over' : ''}">${row.over ? escapeHtml(t('budgets.overBy', { amount: fmtMoney(-row.remaining) })) : escapeHtml(t('dashboard.left', { amount: fmtMoney(row.remaining) }))}</span>` : ''}
      </div>
      ${row ? `
        <div class="bar" role="img" aria-label="${escapeHtml(t('dashboard.categoryUsed', { name: translateCategoryName(category), percent: Math.round(row.percent) }))}">
          <div class="bar-fill ${tone}" data-fill="${percent}"></div>
        </div>` : ''}
    </article>`;
}

function shortMonth({ year, month }) {
  const date = new Date(year, month - 1, 1);
  try {
    return localizeDigits(new Intl.DateTimeFormat(dateLocale(getSettings().locale), { month: 'short' }).format(date));
  } catch {
    return fmtMonth(year, month);
  }
}

function openOverallSheet(existing, root) {
  const settingsMinor = existing?.amount_minor ?? 0;
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  openSheet({
    title: t('budgets.monthBudget'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('budgets.monthBudget')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="b-amount">${t('budgets.capFor', { month: fmtMonth(month.year, month.month) })}</label>
          <div class="amount-box amount-box-compact">
            <div class="amount-type"><span>${escapeHtml(currencySymbol())}</span><span>${escapeHtml(fmtMonth(month.year, month.month))}</span></div>
            <input class="input amount-input" id="b-amount" inputmode="decimal" autocomplete="off"
              value="${settingsMinor ? localizeDigits((settingsMinor / decimals).toFixed(2)) : ''}" placeholder="0.00" aria-describedby="b-amount-hint" />
          </div>
          <p class="field-hint" id="b-amount-hint">${t('budgets.capHint')}</p>
          <p class="field-error" id="b-error" hidden>${t('dashboard.amountPositiveError')}</p>
        </div>
        <label class="setting-row setting-row-plain">
          <span class="setting-main">
            <span class="setting-title">${t('budgets.repeatEveryMonth')}</span>
            <span class="setting-sub">${t('budgets.repeatSub')}</span>
          </span>
          <button class="switch" type="button" role="switch" aria-checked="${existing?.is_every_month ? 'true' : 'false'}" data-repeat></button>
        </label>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('budgets.saveBudget')}</button>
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
        setBusy(save, true);
        try {
          await putRow('budgets', {
            ...(existing || {}),
            amount_minor: minor,
            month: month.month,
            year: month.year,
            is_every_month: toggle.getAttribute('aria-checked') === 'true' ? 1 : 0,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('budgets.monthBudgetSaved'));
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(t('common.couldNotSave', { message: error.message }), 'error');
        }
      });
    },
  });
}

function openCategorySheet({ row, categories = [], root }) {
  const isEdit = Boolean(row);
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  openSheet({
    title: isEdit ? t('budgets.editCategoryCap') : t('budgets.addCategoryCap'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${isEdit ? t('budgets.editCategoryCap') : t('budgets.addCategoryCap')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        ${isEdit ? `
          <div class="field"><span class="label">${t('budgets.category')}</span>
            <p class="cat-name cat-name-row">${icon(categoryIconKey(row.category), 18)} ${escapeHtml(translateCategoryName(row.category))}</p>
          </div>` : `
          <div class="field">
            <label class="label" for="c-category">${t('budgets.category')}</label>
            <select class="select" id="c-category">
              ${categories.map((category) => `<option value="${escapeHtml(category.id)}">${escapeHtml(translateCategoryName(category))}</option>`).join('')}
            </select>
          </div>`}
        <div class="field">
          <label class="label" for="c-amount">${t('budgets.capAmount')}</label>
          <input class="input" id="c-amount" inputmode="decimal" autocomplete="off"
            value="${row ? localizeDigits((row.detail.amount_minor / decimals).toFixed(2)) : ''}" placeholder="0.00" />
          <p class="field-error" id="c-error" hidden>${t('dashboard.amountPositiveError')}</p>
        </div>
        <div class="sheet-actions">
          ${isEdit ? `<button class="btn danger" type="button" data-act="delete">${t('common.remove')}</button>` : ''}
          <button class="btn primary" type="button" data-act="save">${t('common.save')}</button>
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
        setBusy(save, true);
        try {
          const categoryId = isEdit ? row.category.id : sheet.querySelector('#c-category').value;
          await putRow('budget_details', {
            ...(isEdit ? row.detail : {}),
            category_id: categoryId,
            amount_minor: minor,
            month: month.month,
            year: month.year,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('budgets.categoryCapSaved'));
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(t('common.couldNotSave', { message: error.message }), 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        const { confirmSheet } = await import('../ui.js');
        const ok = await confirmSheet({ title: t('common.deleteConfirmTitle'), message: t('common.deleteConfirmMessage'), confirmLabel: t('common.remove'), danger: true });
        if (!ok) return;
        await softDeleteRow('budget_details', row.detail.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast(t('budgets.categoryCapRemoved'));
        render(root);
      });
    },
  });
}
