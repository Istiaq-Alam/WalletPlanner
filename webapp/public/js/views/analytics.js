/**
 * Insights: category split, six month trend and plain-language observations.
 * Charts are hand-written SVG; no chart library is loaded.
 */

import { loadAll, spendingByCategory, monthlySeries, transactionsBetween, totals } from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMonth, icon, donutChart, monthBounds, currentMonth, shiftMonth, sumBy,
} from '../ui.js';

const PERIODS = [
  { id: 'month', label: 'This month' },
  { id: 'last', label: 'Last month' },
  { id: 'quarter', label: '3 months' },
  { id: 'year', label: 'This year' },
];

let period = 'month';

export async function render(root) {
  const data = await loadAll();
  const range = periodRange(period);
  const rows = transactionsBetween(data.transactions, range.start, range.end)
    .sort((a, b) => b.transaction_at - a.transaction_at);
  const stats = totals(rows);
  const split = spendingByCategory(data, range.start, range.end);
  const top = split.slice(0, 6);
  const series = monthlySeries(data.transactions, 6);
  const maxSeries = Math.max(...series.map((m) => Math.max(m.income, m.expense)), 1);
  const previous = periodRange(period, true);
  const previousStats = totals(transactionsBetween(data.transactions, previous.start, previous.end));
  const saved = stats.income - stats.expense;
  const days = Math.max(Math.round((range.end - range.start) / 86400000), 1);

  root.className = 'view';
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Insights</h1>
        <p class="page-sub">${escapeHtml(range.label)}</p>
      </div>
    </div>

    <div class="chips wrap" role="group" aria-label="Choose period">
      ${PERIODS.map((item) => `<button class="chip" type="button" data-period="${item.id}" aria-pressed="${period === item.id}">${item.label}</button>`).join('')}
    </div>

    ${rows.length ? `
      <div class="stat-grid" style="margin-top:16px">
        <div class="stat">
          <p class="stat-label">${icon('arrowDown', 14)} Income</p>
          <p class="stat-value income">${fmtMoney(stats.income)}</p>
        </div>
        <div class="stat">
          <p class="stat-label">${icon('arrowUp', 14)} Spending</p>
          <p class="stat-value expense">${fmtMoney(stats.expense)}</p>
        </div>
        <div class="stat">
          <p class="stat-label">Kept</p>
          <p class="stat-value" style="color:${saved >= 0 ? 'var(--income-color)' : 'var(--expense-color)'}">${fmtMoney(saved)}</p>
        </div>
        <div class="stat">
          <p class="stat-label">Average day</p>
          <p class="stat-value">${fmtMoney(Math.round(stats.expense / days))}</p>
        </div>
      </div>

      <div class="section-head"><h2 class="section-title">Where it went</h2></div>
      <div class="card chart-card">
        ${stats.expense > 0 ? `
          <div class="donut-wrap">
            ${donutChart(split.slice(0, 6).map((row) => ({ value: row.value, color: row.category.color_hex })), {
              centerLabel: 'Spent', centerValue: fmtMoney(stats.expense, { compact: true }),
            })}
            <div class="legend">
              ${top.map((row) => `
                <div class="legend-row">
                  <span class="legend-dot" style="background:${escapeHtml(row.category.color_hex)}"></span>
                  <span class="legend-name">${escapeHtml(row.category.name)}</span>
                  <span class="legend-value">${fmtMoney(row.value)} · ${Math.round((row.value / stats.expense) * 100)}%</span>
                </div>`).join('')}
            </div>
          </div>
          ${split.length > 6 ? `<p class="field-hint">Top 6 categories shown. ${split.length - 6} more account for ${fmtMoney(sumBy(split.slice(6), (row) => row.value))}.</p>` : ''}
        ` : `<div class="empty"><div class="empty-icon">${icon('chart', 24)}</div><h3>No spending here</h3><p>Income came in but nothing went out in this period.</p></div>`}
      </div>

      <div class="section-head"><h2 class="section-title">Six month trend</h2></div>
      <div class="card chart-card">
        <div class="bars-legend">
          <span><i style="background:var(--income-color)"></i> Income</span>
          <span><i style="background:var(--expense-color)"></i> Spending</span>
        </div>
        <div class="bar-chart" role="img" aria-label="Income and spending for the last six months">
          ${series.map((month) => `
            <div class="bar-col">
              <div style="display:flex;align-items:flex-end;gap:2px;height:112px">
                <div class="bar income" style="height:${Math.max((month.income / maxSeries) * 100, month.income ? 2 : 0)}%" title="${escapeHtml(month.label)} income ${fmtMoney(month.income)}"></div>
                <div class="bar expense" style="height:${Math.max((month.expense / maxSeries) * 100, month.expense ? 2 : 0)}%" title="${escapeHtml(month.label)} spending ${fmtMoney(month.expense)}"></div>
              </div>
              <span class="bar-label">${escapeHtml(month.label)}</span>
            </div>`).join('')}
        </div>
        <div class="chart-axis"><span>${escapeHtml(fmtMonth(series[0].year, series[0].month))}</span><span>${escapeHtml(fmtMonth(series[series.length - 1].year, series[series.length - 1].month))}</span></div>
      </div>

      <div class="section-head"><h2 class="section-title">What stands out</h2></div>
      <div class="stack-sm">
        ${insights({ stats, previousStats, split, days, saved }).map((text) => `
          <div class="card" style="display:flex;gap:12px;align-items:flex-start;padding:14px 16px">
            <span style="color:var(--accent-primary);flex:none">${icon('sparkles', 18)}</span>
            <p class="muted-text" style="color:var(--text-primary)">${text}</p>
          </div>`).join('')}
      </div>
    ` : `
      <div class="empty" style="margin-top:16px">
        <div class="empty-icon">${icon('chart', 24)}</div>
        <h3>Nothing to chart yet</h3>
        <p>${escapeHtml(range.label)} has no entries. Add a transaction or switch the period.</p>
        <a class="btn primary" href="/transactions" data-route="/transactions">Go to activity</a>
      </div>`}`;

  root.querySelectorAll('[data-period]').forEach((button) => {
    button.addEventListener('click', () => {
      period = button.dataset.period;
      render(root);
    });
  });
  root.querySelectorAll('[data-route]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      import('../router.js').then(({ navigate }) => navigate(link.getAttribute('data-route')));
    });
  });
}

function periodRange(id, previous = false) {
  const now = new Date();
  const thisMonth = currentMonth();
  if (id === 'month') {
    const target = previous ? shiftMonth(thisMonth, -1) : thisMonth;
    const bounds = monthBounds(target.year, target.month);
    return { ...bounds, label: previous ? 'Previous month' : fmtMonth(target.year, target.month) };
  }
  if (id === 'last') {
    const target = previous ? shiftMonth(thisMonth, -2) : shiftMonth(thisMonth, -1);
    const bounds = monthBounds(target.year, target.month);
    return { ...bounds, label: previous ? 'Two months ago' : fmtMonth(target.year, target.month) };
  }
  if (id === 'quarter') {
    const endMonth = previous ? -1 : 0;
    const endDate = new Date(now.getFullYear(), now.getMonth() + endMonth + 1, 0, 23, 59, 59, 999);
    const startDate = new Date(endDate.getFullYear(), endDate.getMonth() - 2, 1);
    return {
      start: startDate.getTime(),
      end: endDate.getTime(),
      label: previous ? 'Previous 3 months' : 'Last 3 months',
    };
  }
  const targetYear = previous ? now.getFullYear() - 1 : now.getFullYear();
  return {
    start: new Date(targetYear, 0, 1).getTime(),
    end: new Date(targetYear, 11, 31, 23, 59, 59, 999).getTime(),
    label: String(targetYear),
  };
}

function insights({ stats, previousStats, split, days, saved }) {
  const out = [];
  if (split.length) {
    const top = split[0];
    out.push(`<strong>${escapeHtml(top.category.name)}</strong> takes the largest share: ${fmtMoney(top.value)}, or ${Math.round((top.value / stats.expense) * 100)}% of spending.`);
  }
  if (previousStats.expense > 0) {
    const change = ((stats.expense - previousStats.expense) / previousStats.expense) * 100;
    spinnerLine(out, change);
  }
  out.push(`You spend about <strong>${fmtMoney(Math.round(stats.expense / days))}</strong> a day across this period.`);
  if (saved >= 0 && stats.income > 0) {
    out.push(`Income covered spending with <strong>${fmtMoney(saved)}</strong> left over.`);
  } else if (saved < 0) {
    out.push(`Spending passed income by <strong>${fmtMoney(-saved)}</strong>. Check the caps in Budgets.`);
  }
  return out.slice(0, 3);
}

function spinnerLine(out, change) {
  if (!Number.isFinite(change)) return;
  if (Math.abs(change) < 3) {
    out.push('Spending is level with the previous period.');
  } else if (change > 0) {
    out.push(`Spending is up <strong>${Math.round(change)}%</strong> on the period before.`);
  } else {
    out.push(`Spending is down <strong>${Math.round(Math.abs(change))}%</strong> on the period before.`);
  }
}
