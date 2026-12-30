/**
 * Insights: compact balance hero, income and expense totals, a scrubbable
 * spline chart, category split and plain-language observations.
 * Charts are hand-written SVG; no chart library is loaded.
 */

import { loadAll, budgetProgress, spendingByCategory, transactionsBetween, totals, totalBalance, walletMap, inBaseCurrency, isCardTransaction } from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMonth, fmtDate, icon, donutChart, monthBounds, currentMonth,
  sumBy,
} from '../ui.js';
import { animateMoneyIn, animateRings, staggerIn } from '../animate.js';
import { t, localizeDigits, translateCategoryName } from '../i18n.js';

const PERIODS = ['month', 'last', 'quarter', 'year'];

const CHART_W = 300;
const CHART_H = 160;
const MAX_POINTS = 60;

let period = 'month';
let series = 'expense';
let cardSeries = 'expense';
let last = null;

export async function render(root) {
  const data = await loadAll();
  const range = periodRange(period);
  const wallets = walletMap(data);
  const rows = transactionsBetween(data.transactions, range.start, range.end)
    .sort((a, b) => b.transaction_at - a.transaction_at);
  const stats = totals(rows, wallets, { scope: 'main' });
  // The main trend counts money in the base currency outside card wallets.
  // Cards get their own trend below, so the two never mix.
  const baseRows = rows.filter((tx) => wallets.has(tx.wallet_id) && inBaseCurrency(tx, wallets) && !isCardTransaction(tx, wallets));
  const cardRows = rows.filter((tx) => inBaseCurrency(tx, wallets) && isCardTransaction(tx, wallets));
  const split = spendingByCategory(data, range.start, range.end);
  const previous = periodRange(period, true);
  const previousStats = totals(transactionsBetween(data.transactions, previous.start, previous.end), wallets, { scope: 'main' });
  const saved = stats.income - stats.expense;
  // Count only the days that have passed so a current month is not averaged
  // over future days.
  const effectiveEnd = Math.min(range.end, Date.now());
  const days = Math.max(Math.ceil((effectiveEnd - range.start + 1) / 86400000), 1);
  const balance = totalBalance(data);
  const categories = new Map(data.categories.map((category) => [category.id, category]));
  const now = currentMonth();
  // Budgets and the savings target are monthly. For the last-month view use
  // that month; for multi-month views use the current month.
  const focusMonth = period === 'last' ? shiftMonthBy(now, -1) : now;
  const focusMonthLabel = fmtMonth(focusMonth.year, focusMonth.month);
  const focusBounds = monthBounds(focusMonth.year, focusMonth.month);
  const focusStats = totals(
    transactionsBetween(data.transactions, focusBounds.start, focusBounds.end),
    wallets,
    { scope: 'main' },
  );
  const focusSaved = focusStats.income - focusStats.expense;
  const savingsTarget = Number(data.settings.monthly_savings_target_minor) || 0;
  const focusIsCurrent = focusMonth.year === now.year && focusMonth.month === now.month;
  const budget = budgetProgress(data, focusMonth.year, focusMonth.month);

  const insightLines = insights({ stats, previousStats, split, days, saved, rows: baseRows, categories, balance });
  const completedMonth = period === 'last';

  last = { range, rows: baseRows, cardRows, data };
  root.className = 'view view-insights';
  root.innerHTML = `
    <div class="insights-overview" data-tour="insights-overview">
    <section class="hero hero-compact" aria-labelledby="insight-balance">
      <div class="hero-top">
        <p class="hero-label" id="insight-balance">${t('dashboard.yourBalance')}</p>
        <span class="month-pill month-pill-static">${icon('calendar', 14)}<span>${escapeHtml(fmtMonth(now.year, now.month))}</span></span>
      </div>
      <p class="hero-amount hero-amount-sm"><span data-money-minor="${balance}">${escapeHtml(fmtMoney(balance))}</span></p>
    </section>

    <div class="chips chips-periods" role="group" aria-label="${t('analytics.choosePeriod')}">
      ${PERIODS.map((id) => `<button class="chip pressable" type="button" data-period="${id}" aria-pressed="${period === id}">${t(`analytics.periods.${id}`)}</button>`).join('')}
    </div>

    <div class="stat-grid">
      <div class="card stat">
        <span class="stat-icon stat-icon-income">${icon('arrowDown', 16)}</span>
        <p class="stat-label">${t('analytics.totalIncome')}</p>
        <p class="stat-value income" data-money-minor="${stats.income}">${escapeHtml(fmtMoney(stats.income))}</p>
      </div>
      <div class="card stat">
        <span class="stat-icon stat-icon-expense">${icon('arrowUp', 16)}</span>
        <p class="stat-label">${t('analytics.totalExpense')}</p>
        <p class="stat-value expense" data-money-minor="${stats.expense}">${escapeHtml(fmtMoney(stats.expense))}</p>
      </div>
    </div>
    </div>

    ${savingsTargetCard({ target: savingsTarget, saved: focusSaved, monthLabel: focusMonthLabel, isCurrent: focusIsCurrent })}

    ${rows.length ? `
      <section class="card chart-card" aria-labelledby="trend-title">
        <div class="chart-head">
          <p class="card-title" id="trend-title">${t('analytics.trend')}</p>
          <div class="segmented-pill" role="group" aria-label="${t('analytics.series')}">
            <button class="seg ${series === 'income' ? 'is-on seg-income' : ''}" type="button" data-series="income" aria-pressed="${series === 'income'}">${t('dashboard.income')}</button>
            <button class="seg ${series === 'expense' ? 'is-on seg-expense' : ''}" type="button" data-series="expense" aria-pressed="${series === 'expense'}">${t('dashboard.expense')}</button>
          </div>
        </div>
        <div class="spline" data-spline></div>
      </section>

      ${cardRows.length ? `
      <section class="card chart-card" aria-labelledby="card-trend-title">
        <div class="chart-head">
          <div class="chart-title-group">
            <p class="card-title" id="card-trend-title">${t('analytics.cardTrend')}</p>
            <p class="chart-sub">${t('analytics.cardTrendSub')}</p>
          </div>
          <div class="segmented-pill" role="group" aria-label="${t('analytics.cardSeries')}">
            <button class="seg ${cardSeries === 'income' ? 'is-on seg-income' : ''}" type="button" data-card-series="income" aria-pressed="${cardSeries === 'income'}">${t('dashboard.income')}</button>
            <button class="seg ${cardSeries === 'expense' ? 'is-on seg-expense' : ''}" type="button" data-card-series="expense" aria-pressed="${cardSeries === 'expense'}">${t('dashboard.expense')}</button>
          </div>
        </div>
        <div class="spline" data-card-spline></div>
      </section>` : ''}

      <section class="card chart-card">
        <p class="card-title">${t('analytics.categoryBreakdown')}</p>
        ${stats.expense > 0 ? `
          <div class="donut-wrap">
            ${donutChart(split.slice(0, 6).map((row) => ({ value: row.value, color: row.category.color_hex })), {
              centerLabel: t('common.spent'), centerValue: fmtMoney(stats.expense, { compact: true }),
            })}
            <div class="legend">
              ${split.slice(0, 6).map((row) => `
                <div class="legend-row">
                  <span class="legend-dot" style="background:${escapeHtml(row.category.color_hex)}"></span>
                  <span class="legend-name">${escapeHtml(translateCategoryName(row.category))}</span>
                  <span class="legend-value">${escapeHtml(fmtMoney(row.value))} · ${escapeHtml(localizeDigits(Math.round((row.value / stats.expense) * 100)))}%</span>
                </div>`).join('')}
            </div>
          </div>
          ${split.length > 6 ? `<p class="field-hint">${escapeHtml(t('analytics.topSix', { more: split.length - 6, amount: fmtMoney(sumBy(split.slice(6), (row) => row.value)) }))}</p>` : ''}
        ` : `<div class="empty"><div class="empty-icon">${icon('chart', 24)}</div><h3>${t('analytics.noSpending')}</h3><p>${t('analytics.noSpendingSub')}</p></div>`}
      </section>

      <section class="budget-alerts" aria-labelledby="budget-alerts-title">
        <div class="section-head">
          <div class="chart-title-group">
            <h2 class="section-title" id="budget-alerts-title">${t('analytics.budgetAlerts')}</h2>
            <p class="chart-sub">${escapeHtml(t('analytics.budgetMonthNote', { month: focusMonthLabel }))}</p>
          </div>
          <button class="pill-action" type="button" data-route="/budgets">${icon('budget', 14)} ${escapeHtml(t('analytics.openBudgets'))}</button>
        </div>
        <div class="stack-sm alert-list">
          ${budgetAlerts(budget).map((alert) => `
            <div class="card alert-card is-${alert.tone}">
              <span class="alert-icon">${icon(alert.tone === 'ok' ? 'check' : alert.tone === 'info' ? 'budget' : 'alert', 18)}</span>
              <div class="alert-main">
                <p class="alert-title">${alert.title}</p>
                <p class="alert-detail">${alert.detail}</p>
              </div>
              ${alert.value ? `<span class="alert-value">${escapeHtml(alert.value)}</span>` : ''}
            </div>`).join('')}
        </div>
      </section>

      <div class="section-head"><h2 class="section-title">${t('analytics.whatStandsOut')}</h2></div>
      ${completedMonth ? `
        <section class="card insight-total" aria-labelledby="insight-total-title">
          <div class="insight-total-head">
            <span class="insight-icon">${icon('sparkles', 18)}</span>
            <div>
              <p class="card-title" id="insight-total-title">${escapeHtml(t('analytics.totalStandout', { month: range.label }))}</p>
              <p class="chart-sub">${escapeHtml(t('analytics.totalStandoutSub'))}</p>
            </div>
          </div>
          <div class="insight-total-stats">
            <div class="insight-total-stat">
              <span>${t('analytics.totalIncome')}</span>
              <strong class="is-income">${escapeHtml(fmtMoney(stats.income))}</strong>
            </div>
            <div class="insight-total-stat">
              <span>${t('analytics.totalExpense')}</span>
              <strong class="is-expense">${escapeHtml(fmtMoney(stats.expense))}</strong>
            </div>
            <div class="insight-total-stat">
              <span>${t('analytics.netSaved')}</span>
              <strong class="${saved < 0 ? 'is-expense' : 'is-income'}">${escapeHtml(fmtMoney(saved))}</strong>
            </div>
          </div>
          <ul class="insight-total-list">
            ${insightLines.map((text) => `<li>${text}</li>`).join('')}
          </ul>
        </section>
      ` : `
        <div class="stack-sm insight-list">
          ${insightLines.map((text) => `
            <div class="card insight-row">
              <span class="insight-icon">${icon('sparkles', 18)}</span>
              <p class="insight-text">${text}</p>
            </div>`).join('')}
        </div>
      `}
    ` : `
      <div class="empty">
        <div class="empty-icon">${icon('chart', 24)}</div>
        <h3>${t('analytics.nothingToChart')}</h3>
        <p>${escapeHtml(t('analytics.nothingToChartSub', { range: range.label }))}</p>
        <a class="btn primary" href="/transactions" data-route="/transactions">${t('analytics.goToActivity')}</a>
      </div>`}`;

  staggerIn(root, ':scope > *', 60);
  animateMoneyIn(root, (value) => fmtMoney(value));
  animateRings(root);
  paintChart(root);

  root.querySelectorAll('[data-period]').forEach((button) => {
    button.addEventListener('click', () => {
      period = button.dataset.period;
      render(root);
    });
  });
  root.querySelectorAll('[data-series]').forEach((button) => {
    button.addEventListener('click', () => {
      series = button.dataset.series;
      root.querySelectorAll('[data-series]').forEach((other) => {
        const on = other.dataset.series === series;
        other.classList.toggle('is-on', on);
        other.classList.toggle('seg-income', on && series === 'income');
        other.classList.toggle('seg-expense', on && series === 'expense');
        other.setAttribute('aria-pressed', String(on));
      });
      paintChart(root);
    });
  });
  root.querySelectorAll('[data-card-series]').forEach((button) => {
    button.addEventListener('click', () => {
      cardSeries = button.dataset.cardSeries;
      root.querySelectorAll('[data-card-series]').forEach((other) => {
        const on = other.dataset.cardSeries === cardSeries;
        other.classList.toggle('is-on', on);
        other.classList.toggle('seg-income', on && cardSeries === 'income');
        other.classList.toggle('seg-expense', on && cardSeries === 'expense');
        other.setAttribute('aria-pressed', String(on));
      });
      paintChart(root);
    });
  });
  root.querySelectorAll('[data-route]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      import('../router.js').then(({ navigate }) => navigate(link.getAttribute('data-route')));
    });
  });
}

/** Draws the main spline and the separate Metro card spline. */
function paintChart(root) {
  if (!last) return;
  paintSpline(root.querySelector('[data-spline]'), {
    rows: last.rows,
    range: last.range,
    type: series,
    key: `main-${series}`,
    ariaSeries: series === 'income' ? t('dashboard.income') : t('analytics.spending'),
  });
  const cardHost = root.querySelector('[data-card-spline]');
  if (cardHost) {
    paintSpline(cardHost, {
      rows: last.cardRows,
      range: last.range,
      type: cardSeries,
      key: `card-${cardSeries}`,
      ariaSeries: `${t('mrt.cardLabel')} ${cardSeries === 'income' ? t('dashboard.income') : t('analytics.spending')}`,
    });
  }
}

/** Draws one spline series and wires scrubbing. */
function paintSpline(host, { rows, range, type, key, ariaSeries }) {
  if (!host) return;
  const buckets = bucketize(rows, range, type);
  const max = niceMax(Math.max(...buckets.values, 1));
  const points = buckets.values.map((value, index) => [
    buckets.values.length === 1 ? CHART_W / 2 : (index / (buckets.values.length - 1)) * CHART_W,
    CHART_H - (value / max) * (CHART_H - 12),
  ]);
  const line = smoothPath(points);
  const area = `${line} L${CHART_W},${CHART_H} L0,${CHART_H} Z`;
  // Income follows the accent color, spending stays red, so a theme change
  // also shows in the chart.
  const tone = type === 'income'
    ? { stroke: 'var(--accent-primary)', fill: 'var(--accent-bright)', tip: 'var(--accent-primary)' }
    : { stroke: '#E53935', fill: '#E53935', tip: '#E53935' };
  const ticks = [max, max / 2, 0];
  const labelEvery = Math.max(1, Math.ceil(points.length / 5));

  host.innerHTML = `
    <div class="spline-plot" tabindex="0" role="application" aria-label="${escapeHtml(t('analytics.chartAria', { series: ariaSeries }))}">
      <div class="spline-yaxis">${ticks.map((tick) => `<span>${escapeHtml(fmtMoney(tick, { compact: true }))}</span>`).join('')}</div>
      <div class="spline-area">
        <svg class="spline-svg" viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="spline-fill-${key}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${tone.fill}" stop-opacity="0.28" />
              <stop offset="100%" stop-color="${tone.fill}" stop-opacity="0" />
            </linearGradient>
          </defs>
          <path class="spline-area-fill" d="${area}" fill="url(#spline-fill-${key})" />
          <path class="spline-path" d="${line}" fill="none" stroke="${tone.stroke}" stroke-width="2.5" stroke-linecap="round" vector-effect="non-scaling-stroke" />
        </svg>
        <div class="spline-cursor" hidden></div>
        <div class="spline-dot" hidden style="border-color:${tone.stroke}"></div>
        <div class="spline-tip" hidden style="background:${tone.tip}"></div>
        <div class="spline-hit"></div>
      </div>
      <div class="spline-xaxis">
        ${buckets.starts.map((start, index) => (index % labelEvery === 0 ? `<span style="left:${(index / Math.max(points.length - 1, 1)) * 100}%">${escapeHtml(dayNumber(start))}</span>` : '')).join('')}
      </div>
    </div>`;

  const plot = host.querySelector('.spline-plot');
  const hit = host.querySelector('.spline-hit');
  const cursor = host.querySelector('.spline-cursor');
  const dot = host.querySelector('.spline-dot');
  const tip = host.querySelector('.spline-tip');
  const path = host.querySelector('.spline-path');
  const area2 = host.querySelector('.spline-area-fill');
  let active = -1;

  requestAnimationFrame(() => requestAnimationFrame(() => {
    path.classList.add('is-drawn');
    area2.classList.add('is-drawn');
  }));

  const setActive = (index) => {
    if (index < 0 || index >= points.length) return;
    if (index === active) return;
    active = index;
    const [px, py] = points[index];
    const left = (px / CHART_W) * 100;
    const top = (py / CHART_H) * 100;
    cursor.hidden = false;
    dot.hidden = false;
    tip.hidden = false;
    cursor.style.left = `${left}%`;
    dot.style.left = `${left}%`;
    dot.style.top = `${top}%`;
    tip.style.left = `${left}%`;
    tip.style.top = `${Math.max(top - 14, 0)}%`;
    tip.innerHTML = `<span class="tip-value">${escapeHtml(fmtMoney(buckets.values[index]))}</span><span class="tip-date">${escapeHtml(fmtDate(buckets.starts[index]))}</span>`;
  };
  const hide = () => {
    active = -1;
    cursor.hidden = true;
    dot.hidden = true;
    tip.hidden = true;
  };
  const indexFromEvent = (event) => {
    const rect = hit.getBoundingClientRect();
    const ratio = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1);
    return Math.round(ratio * (points.length - 1));
  };

  hit.addEventListener('pointerdown', (event) => {
    hit.setPointerCapture?.(event.pointerId);
    setActive(indexFromEvent(event));
  });
  hit.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'mouse' || event.buttons) setActive(indexFromEvent(event));
  });
  hit.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse') hide();
  });
  hit.addEventListener('pointerup', (event) => {
    if (event.pointerType !== 'mouse') hide();
  });
  plot.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const start = active < 0 ? points.length - 1 : active;
    setActive(Math.min(Math.max(start + (event.key === 'ArrowRight' ? 1 : -1), 0), points.length - 1));
  });
  plot.addEventListener('blur', hide);
}

/** Groups transactions of one type into up to MAX_POINTS evenly spaced buckets. */
function bucketize(rows, range, type) {
  const dayMs = 86400000;
  const days = Math.max(1, Math.round((range.end - range.start + 1) / dayMs));
  const size = Math.max(1, Math.ceil(days / MAX_POINTS));
  const count = Math.ceil(days / size);
  const values = new Array(count).fill(0);
  for (const tx of rows) {
    if (tx.type !== type) continue;
    const index = Math.floor((tx.transaction_at - range.start) / (size * dayMs));
    if (index < 0 || index >= count) continue;
    values[index] += Number(tx.amount_minor) || 0;
  }
  const starts = values.map((_, index) => range.start + index * size * dayMs);
  return { values, starts };
}

function niceMax(value) {
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((factor) => factor * magnitude >= value) * magnitude;
  return step;
}

function dayNumber(ms) {
  return localizeDigits(String(new Date(ms).getDate()));
}

/** Catmull-Rom through the points, converted to cubic Bezier segments. */
function smoothPath(points) {
  if (points.length === 0) return '';
  if (points.length === 1) return `M${points[0][0]},${points[0][1]}`;
  let d = `M${points[0][0].toFixed(2)},${points[0][1].toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = Math.min(Math.max(p1[1] + (p2[1] - p0[1]) / 6, 0), CHART_H);
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = Math.min(Math.max(p2[1] - (p3[1] - p1[1]) / 6, 0), CHART_H);
    d += ` C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
  }
  return d;
}

function periodRange(id, previous = false) {
  const now = new Date();
  const thisMonth = currentMonth();
  if (id === 'month') {
    const target = previous ? shiftMonthBy(thisMonth, -1) : thisMonth;
    const bounds = monthBounds(target.year, target.month);
    return { ...bounds, label: previous ? t('analytics.previousMonth') : fmtMonth(target.year, target.month) };
  }
  if (id === 'last') {
    const target = previous ? shiftMonthBy(thisMonth, -2) : shiftMonthBy(thisMonth, -1);
    const bounds = monthBounds(target.year, target.month);
    return { ...bounds, label: previous ? t('analytics.twoMonthsAgo') : fmtMonth(target.year, target.month) };
  }
  if (id === 'quarter') {
    const endMonth = previous ? -1 : 0;
    const endDate = new Date(now.getFullYear(), now.getMonth() + endMonth + 1, 0, 23, 59, 59, 999);
    const startDate = new Date(endDate.getFullYear(), endDate.getMonth() - 2, 1);
    return {
      start: startDate.getTime(),
      end: endDate.getTime(),
      label: previous ? t('analytics.previous3Months') : t('analytics.last3Months'),
    };
  }
  const targetYear = previous ? now.getFullYear() - 1 : now.getFullYear();
  return {
    start: new Date(targetYear, 0, 1).getTime(),
    end: new Date(targetYear, 11, 31, 23, 59, 59, 999).getTime(),
    label: localizeDigits(String(targetYear)),
  };
}

function shiftMonthBy({ year, month }, delta) {
  const date = new Date(year, month - 1 + delta, 1);
  return { year: date.getFullYear(), month: date.getMonth() + 1 };
}

function savingsTargetCard({ target, saved, monthLabel, isCurrent }) {
  const hasTarget = target > 0;
  const safeSaved = Math.max(saved, 0);
  const percent = hasTarget ? Math.max(0, Math.round((saved / target) * 100)) : 0;
  const ratio = hasTarget ? Math.min(Math.max(saved / target, 0), 1) : 0;
  const reached = hasTarget && saved >= target;
  const barTone = saved < 0 ? 'bad' : reached ? 'good' : percent >= 85 ? 'warn' : '';
  const advice = hasTarget ? savingsAdvice({ target, saved, isCurrent }) : '';
  const adviceClass = saved < 0 ? ' is-bad' : reached ? ' is-good' : '';
  return `
    <section class="card savings-card" aria-labelledby="savings-target-title">
      <div class="savings-head">
        <div class="chart-title-group">
          <p class="card-title" id="savings-target-title">${escapeHtml(t('analytics.savingsTargetTitle'))}</p>
          <p class="chart-sub">${escapeHtml(t('analytics.savingsTargetSub', { month: monthLabel }))}</p>
        </div>
        <button class="pill-mint pressable" type="button" data-route="/settings">
          ${icon(hasTarget ? 'edit' : 'plus', 14)} ${escapeHtml(t(hasTarget ? 'analytics.savingsTargetEdit' : 'analytics.savingsTargetSet'))}
        </button>
      </div>
      ${hasTarget ? `
        <div class="savings-figures">
          <span class="savings-amount">${escapeHtml(t('analytics.savingsTargetFigures', { saved: fmtMoney(safeSaved), target: fmtMoney(target) }))}</span>
          <span class="savings-target">${escapeHtml(t('analytics.savingsTargetPercent', { percent }))}</span>
        </div>
        <div class="bar" role="img" aria-label="${escapeHtml(t('analytics.savingsTargetAria', { percent }))}">
          <div class="bar-fill ${barTone}" data-fill="${ratio}"></div>
        </div>
        <p class="savings-advice${adviceClass}">${advice}</p>
      ` : `
        <p class="field-hint">${escapeHtml(t('analytics.savingsTargetEmpty'))}</p>
      `}
    </section>`;
}

function savingsAdvice({ target, saved, isCurrent }) {
  if (saved < 0) return t('analytics.savingsNegative', { amount: fmtMoney(-saved) });
  if (saved >= target) return t('analytics.savingsReached', { amount: fmtMoney(saved - target) });
  if (!isCurrent) return t('analytics.savingsMissed', { amount: fmtMoney(target - saved) });
  const now = new Date();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysLeft = Math.max(daysInMonth - now.getDate() + 1, 1);
  const remaining = target - saved;
  const daily = Math.ceil(remaining / daysLeft);
  const percent = target > 0 ? (saved / target) * 100 : 0;
  return t(percent >= 85 ? 'analytics.savingsClose' : 'analytics.savingsPlan', {
    amount: fmtMoney(remaining),
    daily: fmtMoney(daily),
    days: daysLeft,
  });
}

function budgetAlerts(progress) {
  const out = [];
  const overall = progress.overall;
  if (overall) {
    const percent = Math.round(overall.percent);
    const value = t('analytics.budgetSpentOf', { spent: fmtMoney(overall.spent), cap: fmtMoney(overall.amount) });
    if (overall.over) {
      out.push({
        tone: 'over',
        title: t('analytics.overallOver'),
        detail: t('analytics.overallOverDetail', { amount: fmtMoney(-overall.remaining), cap: fmtMoney(overall.amount) }),
        value,
      });
    } else if (percent >= 85) {
      out.push({
        tone: 'warn',
        title: t('analytics.overallNear'),
        detail: t('analytics.overallNearDetail', { percent, amount: fmtMoney(Math.max(overall.remaining, 0)) }),
        value,
      });
    } else {
      out.push({
        tone: 'ok',
        title: t('analytics.overallOk'),
        detail: t('analytics.overallOkDetail', { percent, amount: fmtMoney(Math.max(overall.remaining, 0)) }),
        value,
      });
    }
  } else {
    out.push({ tone: 'info', title: t('analytics.noBudgetSet'), detail: t('analytics.noBudgetSetDetail'), value: '' });
  }

  const rows = progress.categories || [];
  const over = rows.filter((row) => row.over);
  const near = rows.filter((row) => !row.over && row.percent >= 85);
  for (const row of [...over, ...near].slice(0, 4)) {
    const name = escapeHtml(translateCategoryName(row.category));
    const value = t('analytics.budgetSpentOf', { spent: fmtMoney(row.spent), cap: fmtMoney(row.amount) });
    if (row.over) {
      out.push({
        tone: 'over',
        title: t('analytics.categoryOver', { name }),
        detail: t('analytics.categoryOverDetail', { amount: fmtMoney(-row.remaining), cap: fmtMoney(row.amount) }),
        value,
      });
    } else {
      out.push({
        tone: 'warn',
        title: t('analytics.categoryNear', { name }),
        detail: t('analytics.categoryNearDetail', { percent: Math.round(row.percent), amount: fmtMoney(Math.max(row.remaining, 0)) }),
        value,
      });
    }
  }
  if (rows.length && !over.length && !near.length) {
    out.push({
      tone: 'ok',
      title: t('analytics.categoryOk'),
      detail: t('analytics.categoryOkDetail', { count: rows.length }),
      value: '',
    });
  }
  return out;
}

function insights({ stats, previousStats, split, days, saved, rows, categories, balance }) {
  const out = [];
  const expenses = rows.filter((tx) => tx.type === 'expense');
  const incomes = rows.filter((tx) => tx.type === 'income');
  const categoryName = (id) => translateCategoryName(categories.get(id)) || t('transactions.uncategorised');

  if (split.length && stats.expense > 0) {
    const top = split[0];
    out.push(t('analytics.topShare', {
      name: escapeHtml(translateCategoryName(top.category)),
      amount: fmtMoney(top.value),
      percent: Math.round((top.value / stats.expense) * 100),
    }));
  }
  if (previousStats.expense > 0) {
    const change = ((stats.expense - previousStats.expense) / previousStats.expense) * 100;
    out.push(comparisonLine(change));
  } else if (stats.expense > 0) {
    out.push(t('analytics.newSpending'));
  }
  if (saved >= 0 && stats.income > 0) {
    out.push(t('analytics.covered', { amount: fmtMoney(saved) }));
  } else if (saved < 0) {
    out.push(t('analytics.passed', { amount: fmtMoney(-saved) }));
  }
  if (stats.income > 0) {
    const percent = Math.round((Math.abs(saved) / stats.income) * 100);
    out.push(t(saved >= 0 ? 'analytics.savingsRate' : 'analytics.overspentRate', { percent }));
    const byIncome = new Map();
    for (const tx of incomes) {
      byIncome.set(tx.category_id, (byIncome.get(tx.category_id) || 0) + (Number(tx.amount_minor) || 0));
    }
    const topIncome = [...byIncome.entries()].sort((a, b) => b[1] - a[1])[0];
    if (topIncome) {
      out.push(t('analytics.topIncome', {
        name: escapeHtml(categoryName(topIncome[0])),
        amount: fmtMoney(topIncome[1]),
        percent: Math.round((topIncome[1] / stats.income) * 100),
      }));
    }
  }
  if (stats.expense > 0) {
    out.push(t('analytics.dailyAvg', { amount: fmtMoney(Math.round(stats.expense / days)) }));
    const biggest = expenses.reduce((best, tx) => (Number(tx.amount_minor) > Number(best.amount_minor) ? tx : best), expenses[0]);
    if (biggest) {
      const label = String(biggest.note || '').trim() || categoryName(biggest.category_id);
      out.push(t('analytics.biggestExpense', {
        name: escapeHtml(label),
        amount: fmtMoney(biggest.amount_minor),
      }));
    }
    const byDay = new Map();
    for (const tx of expenses) {
      const date = new Date(tx.transaction_at);
      const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
      const entry = byDay.get(key) || { at: date.getTime(), total: 0 };
      entry.total += Number(tx.amount_minor) || 0;
      byDay.set(key, entry);
    }
    const topDay = [...byDay.values()].sort((a, b) => b.total - a.total)[0];
    if (topDay) {
      out.push(t('analytics.topDay', { date: fmtDate(topDay.at), amount: fmtMoney(topDay.total) }));
    }
    out.push(t('analytics.noSpendDays', {
      count: localizeDigits(Math.max(days - byDay.size, 0)),
      days: localizeDigits(days),
    }));
    const daily = Math.round(stats.expense / days);
    if (daily > 0 && balance > 0) {
      const coverDays = Math.floor(balance / daily);
      if (coverDays >= 1) out.push(t('analytics.runway', { days: localizeDigits(coverDays) }));
    }
  }
  return out;
}

function comparisonLine(change) {
  if (!Number.isFinite(change) || Math.abs(change) < 3) return t('analytics.level');
  if (change > 0) return t('analytics.up', { percent: Math.round(change) });
  return t('analytics.down', { percent: Math.round(Math.abs(change)) });
}
