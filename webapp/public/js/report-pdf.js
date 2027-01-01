/**
 * WalletPlanner personal PDF report.
 *
 * Layout follows the WalletTrip tour sheet in trip-report.js: a branded
 * header, budget overview cards, pool and category budget tables, side-by-side
 * income and expense ledgers, a summary block and fixed page headers/footers.
 * The page is A4 portrait and prints without browser margin headers.
 */

import { escapeHtml, currencyInfo, walletCurrency, monthKey } from './ui.js';
import { t, currentLanguage, localizeDigits, translateCategoryName } from './i18n.js';
import { isCardWallet, isCardTransaction } from './store.js';

function safeNumber(value) {
  return Number(value) || 0;
}

function decimalsFor(currency) {
  try { return currencyInfo(currency).decimals; } catch { return 2; }
}

function money(minor, currency) {
  const info = currencyInfo(currency || 'BDT');
  const value = safeNumber(minor) / 10 ** info.decimals;
  const digits = Number.isInteger(value) ? 0 : info.decimals;
  let body;
  try {
    body = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: info.decimals,
    }).format(Math.abs(value));
  } catch {
    body = Math.abs(value).toFixed(digits);
  }
  return `${value < 0 ? '-' : ''}${info.symbol}${localizeDigits(body)}`;
}

function rowMoney(row) {
  const minor = Math.round(safeNumber(row.amountNumber) * 10 ** decimalsFor(row.currency));
  return money(minor, row.currency);
}

function sum(rows, pick) {
  return rows.reduce((total, row) => total + safeNumber(pick(row)), 0);
}

function dateRange(rows) {
  const dates = rows.map((row) => row.date).filter(Boolean).sort();
  if (!dates.length) return '';
  const first = dates[0];
  const last = dates[dates.length - 1];
  const label = first === last ? first : `${first} — ${last}`;
  return localizeDigits(label);
}

function budgetInfo(data, base, wallets) {
  const transactions = data.transactions || [];
  const budgets = data.budgets || [];
  const details = data.budget_details || [];
  const months = new Set(transactions.map((tx) => monthKey(tx.transaction_at)).filter(Boolean));
  const coveredMonths = new Set();

  let overallTotal = 0;
  for (const key of months) {
    const [year, month] = key.split('-').map(Number);
    const cap = budgets.find((row) => Number(row.year) === year && Number(row.month) === month)
      || budgets.find((row) => Number(row.is_every_month) === 1);
    const amount = safeNumber(cap?.amount_minor);
    if (amount > 0) {
      overallTotal += amount;
      coveredMonths.add(key);
    }
  }

  const budgetByCategory = new Map();
  for (const detail of details) {
    const key = `${detail.year}-${String(detail.month).padStart(2, '0')}`;
    if (!months.has(key)) continue;
    const amount = safeNumber(detail.amount_minor);
    if (amount <= 0) continue;
    budgetByCategory.set(detail.category_id, (budgetByCategory.get(detail.category_id) || 0) + amount);
    coveredMonths.add(key);
  }

  const actualByCategory = new Map();
  for (const tx of transactions) {
    if (tx.type !== 'expense') continue;
    if (!months.has(monthKey(tx.transaction_at))) continue;
    const wallet = wallets.get(tx.wallet_id);
    if (!wallet || isCardWallet(wallet)) continue;
    if (walletCurrency(wallet) !== base) continue;
    actualByCategory.set(tx.category_id, (actualByCategory.get(tx.category_id) || 0) + safeNumber(tx.amount_minor));
  }

  const categories = new Map((data.categories || []).map((category) => [category.id, category]));
  const ids = new Set([...budgetByCategory.keys(), ...actualByCategory.keys()]);
  const rows = [...ids].map((id) => {
    const category = categories.get(id);
    const label = (category && (translateCategoryName(category) || category.name))
      || t('transactions.uncategorised');
    const budgetMinor = budgetByCategory.has(id) ? budgetByCategory.get(id) : null;
    const actualMinor = actualByCategory.get(id) || 0;
    return {
      label,
      budgetMinor,
      actualMinor,
      remainingMinor: budgetMinor === null ? null : budgetMinor - actualMinor,
    };
  }).sort((a, b) => (b.actualMinor - a.actualMinor)
    || (safeNumber(b.budgetMinor) - safeNumber(a.budgetMinor)));

  const categoryBudgetTotal = sum(rows, (row) => row.budgetMinor);
  const categoryActualTotal = sum(rows, (row) => row.actualMinor);
  return {
    monthsCovered: coveredMonths.size,
    overallTotal,
    categoryBudgetTotal,
    totalBudget: overallTotal > 0 ? overallTotal : categoryBudgetTotal,
    actualTotal: categoryActualTotal,
    rows,
  };
}

function kpiCards({ totalBudget, budgetMonths, main, incomeCount, expenseCount, variance, base }) {
  const cards = [
    {
      label: t('settings.reportTotalBudget'),
      value: totalBudget > 0 ? money(totalBudget, base) : '—',
      sub: budgetMonths > 0
        ? t('settings.reportBudgetMonths', { count: budgetMonths })
        : t('settings.reportNoBudget'),
    },
    {
      label: t('settings.reportTotalIncome'),
      value: money(main.income, base),
      sub: t('settings.reportEntries', { count: incomeCount }),
    },
    {
      label: t('settings.reportTotalExpense'),
      value: money(main.expense, base),
      sub: t('settings.reportEntries', { count: expenseCount }),
    },
    {
      label: t('settings.reportNetRemaining'),
      value: money(main.income - main.expense, base),
      sub: t('settings.reportNetFormula'),
    },
    {
      label: t('settings.reportBudgetVariance'),
      value: variance === null ? '—' : `${variance > 0 ? '+' : ''}${money(variance, base)}`,
      sub: variance === null
        ? t('settings.reportNoBudget')
        : variance >= 0 ? t('settings.reportUnderBudget') : t('settings.reportOverBudget'),
      accent: true,
      over: variance !== null && variance < 0,
    },
  ];
  return `<div class="kpi-grid">${cards.map((card) => `
    <div class="kpi-card${card.accent ? ' kpi-card--accent' : ''}${card.over ? ' kpi-card--over' : ''}">
      <div class="kpi-card__label">${escapeHtml(card.label)}</div>
      <div class="kpi-card__value">${escapeHtml(card.value)}</div>
      <div class="kpi-card__sub">${escapeHtml(card.sub)}</div>
    </div>`).join('')}</div>`;
}

function poolTable(walletSummaries, cardSummaries, base) {
  const mainBase = walletSummaries.filter((row) => row.currency === base);
  const cardBase = cardSummaries.filter((row) => row.currency === base);
  const cardOther = cardSummaries.filter((row) => row.currency !== base);
  const rows = [];

  for (const row of walletSummaries) {
    rows.push({
      name: row.name,
      inValue: money(row.income, row.currency),
      outValue: money(row.expense, row.currency),
      leftValue: money(row.balance, row.currency),
    });
  }
  if (cardBase.length) {
    rows.push({
      name: t('settings.reportCardPool'),
      inValue: money(sum(cardBase, (row) => row.income), base),
      outValue: money(sum(cardBase, (row) => row.expense), base),
      leftValue: money(sum(cardBase, (row) => row.balance), base),
    });
  }
  for (const row of cardOther) {
    rows.push({
      name: row.name,
      inValue: money(row.income, row.currency),
      outValue: money(row.expense, row.currency),
      leftValue: money(row.balance, row.currency),
    });
  }

  if (!rows.length) {
    return `<table class="meta-table pool-table">
      <thead><tr>
        <th>${escapeHtml(t('settings.reportPool'))}</th>
        <th class="num">${escapeHtml(t('settings.reportIn'))}</th>
        <th class="num">${escapeHtml(t('settings.reportOut'))}</th>
        <th class="num">${escapeHtml(t('settings.reportLeft'))}</th>
      </tr></thead>
      <tbody><tr><td colspan="4" class="empty-cell">${escapeHtml(t('settings.reportNoWallets'))}</td></tr></tbody>
    </table>`;
  }

  const totalIn = sum(mainBase, (row) => row.income) + sum(cardBase, (row) => row.income);
  const totalOut = sum(mainBase, (row) => row.expense) + sum(cardBase, (row) => row.expense);
  const totalLeft = sum(mainBase, (row) => row.balance) + sum(cardBase, (row) => row.balance);
  return `<table class="meta-table pool-table">
    <thead><tr>
      <th>${escapeHtml(t('settings.reportPool'))}</th>
      <th class="num">${escapeHtml(t('settings.reportIn'))}</th>
      <th class="num">${escapeHtml(t('settings.reportOut'))}</th>
      <th class="num">${escapeHtml(t('settings.reportLeft'))}</th>
    </tr></thead>
    <tbody>
      ${rows.map((row) => `<tr>
        <td>${escapeHtml(row.name)}</td>
        <td class="num">${escapeHtml(row.inValue)}</td>
        <td class="num">${escapeHtml(row.outValue)}</td>
        <td class="num">${escapeHtml(row.leftValue)}</td>
      </tr>`).join('')}
      <tr class="is-total">
        <td>${escapeHtml(t('settings.reportTotal'))} (${escapeHtml(base)})</td>
        <td class="num">${escapeHtml(money(totalIn, base))}</td>
        <td class="num">${escapeHtml(money(totalOut, base))}</td>
        <td class="num">${escapeHtml(money(totalLeft, base))}</td>
      </tr>
    </tbody>
  </table>`;
}

function categoryTable(info, base) {
  const rows = info.rows.map((row) => `<tr>
    <td>${escapeHtml(row.label)}</td>
    <td class="num">${escapeHtml(row.budgetMinor === null ? '—' : money(row.budgetMinor, base))}</td>
    <td class="num">${escapeHtml(money(row.actualMinor, base))}</td>
    <td class="num${row.remainingMinor !== null && row.remainingMinor < 0 ? ' is-over' : ''}">${escapeHtml(row.remainingMinor === null ? '—' : money(row.remainingMinor, base))}</td>
  </tr>`).join('');
  const totalBudget = info.categoryBudgetTotal;
  const totalRemaining = totalBudget > 0 ? totalBudget - info.actualTotal : null;
  const totalRow = `<tr class="is-total">
    <td>${escapeHtml(t('settings.reportTotal'))}</td>
    <td class="num">${escapeHtml(totalBudget > 0 ? money(totalBudget, base) : '—')}</td>
    <td class="num">${escapeHtml(money(info.actualTotal, base))}</td>
    <td class="num${totalRemaining !== null && totalRemaining < 0 ? ' is-over' : ''}">${escapeHtml(totalRemaining === null ? '—' : money(totalRemaining, base))}</td>
  </tr>`;
  return `<table class="meta-table budget-table">
    <thead><tr>
      <th>${escapeHtml(t('settings.reportCategory'))}</th>
      <th class="num">${escapeHtml(t('settings.reportBudget'))}</th>
      <th class="num">${escapeHtml(t('settings.reportActual'))}</th>
      <th class="num">${escapeHtml(t('settings.reportRemaining'))}</th>
    </tr></thead>
    <tbody>${rows || `<tr><td colspan="4" class="empty-cell">${escapeHtml(t('settings.reportNoBudgets'))}</td></tr>`}${rows ? totalRow : ''}</tbody>
  </table>`;
}

function rowsByDate(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = row.date || '';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
}

function ledgerMarkup(income, expense, totalIncomeMinor, totalExpenseMinor, base) {
  if (!income.length && !expense.length) {
    return `<div class="empty-box">${escapeHtml(t('settings.reportNoTransactions'))}</div>`;
  }
  const incomeByDate = rowsByDate(income);
  const expenseByDate = rowsByDate(expense);
  // One date on both sides: income and expenses for that date line up.
  const dates = [...new Set([...incomeByDate.keys(), ...expenseByDate.keys()])]
    .filter(Boolean)
    .sort();
  const body = [];
  let incomeSerial = 0;
  let expenseSerial = 0;
  for (const date of dates) {
    const incomeList = incomeByDate.get(date) || [];
    const expenseList = expenseByDate.get(date) || [];
    const count = Math.max(incomeList.length, expenseList.length);
    for (let index = 0; index < count; index += 1) {
      const inc = incomeList[index];
      const exp = expenseList[index];
      if (inc) incomeSerial += 1;
      if (exp) expenseSerial += 1;
      body.push(`<tr>
      ${inc ? `
      <td class="center">${escapeHtml(localizeDigits(String(incomeSerial)))}</td>
      <td class="nowrap">${escapeHtml(localizeDigits(inc.date))}</td>
      <td>${escapeHtml(inc.category)}</td>
      <td>${escapeHtml(inc.wallet)}</td>
      <td class="num">${escapeHtml(rowMoney(inc))}</td>` : '<td></td><td></td><td></td><td></td><td></td>'}
      <td class="spacer"></td>
      ${exp ? `
      <td class="center">${escapeHtml(localizeDigits(String(expenseSerial)))}</td>
      <td class="nowrap">${escapeHtml(localizeDigits(exp.date))}</td>
      <td>${escapeHtml(exp.category)}</td>
      <td>${escapeHtml(exp.note || '—')}</td>
      <td>${escapeHtml(exp.wallet)}</td>
      <td class="num">${escapeHtml(rowMoney(exp))}</td>` : '<td></td><td></td><td></td><td></td><td></td><td></td>'}
    </tr>`);
    }
  }
  const totalLabel = `${t('settings.reportTotal')} (${base})`;
  return `<table class="ledger-table">
    <colgroup>
      <col class="w-6" /><col class="w-16" /><col class="w-23" /><col class="w-21" /><col class="w-14" />
      <col class="w-2" />
      <col class="w-6" /><col class="w-16" /><col class="w-23" /><col class="w-28" /><col class="w-21" /><col class="w-14" />
    </colgroup>
    <thead>
      <tr class="band-title">
        <th colspan="5">${escapeHtml(t('settings.reportIncome'))}</th>
        <th class="spacer"></th>
        <th colspan="6">${escapeHtml(t('settings.reportExpense'))}</th>
      </tr>
      <tr class="col-head">
        <th class="center">SI</th>
        <th>${escapeHtml(t('settings.reportDate'))}</th>
        <th>${escapeHtml(t('settings.reportCategory'))}</th>
        <th>${escapeHtml(t('settings.reportWallet'))}</th>
        <th class="num">${escapeHtml(t('settings.reportAmount'))}</th>
        <th class="spacer"></th>
        <th class="center">SI</th>
        <th>${escapeHtml(t('settings.reportDate'))}</th>
        <th>${escapeHtml(t('settings.reportCategory'))}</th>
        <th>${escapeHtml(t('settings.reportNote'))}</th>
        <th>${escapeHtml(t('settings.reportWallet'))}</th>
        <th class="num">${escapeHtml(t('settings.reportAmount'))}</th>
      </tr>
    </thead>
    <tbody>
      ${body.join('')}
      <tr class="total-row">
        <td colspan="4">${escapeHtml(totalLabel)}</td>
        <td class="num">${escapeHtml(money(totalIncomeMinor, base))}</td>
        <td class="spacer"></td>
        <td colspan="5">${escapeHtml(totalLabel)}</td>
        <td class="num">${escapeHtml(money(totalExpenseMinor, base))}</td>
      </tr>
    </tbody>
  </table>`;
}

function summaryMarkup({ main, mainNet, savingsRate, walletBalance, cardBalance, totalBudget, budgetUsedPercent, base, insights }) {
  const insightItems = insights.length
    ? `<ul>${insights.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`
    : `<div>${escapeHtml(t('settings.reportInsightsEmpty'))}</div>`;
  const budgetUsedValue = budgetUsedPercent === null ? '—' : `${localizeDigits(String(budgetUsedPercent))}%`;
  const budgetUsedSub = totalBudget > 0
    ? `${money(main.expense, base)} / ${money(totalBudget, base)}`
    : t('settings.reportNoBudget');
  return `<div class="summary-row">
    <div class="settlement-note">
      <div class="settlement-note__title">${escapeHtml(t('settings.reportInsights'))}</div>
      ${insightItems}
    </div>
    <table class="summary-table">
      <tr class="is-net${mainNet < 0 ? ' is-negative' : ''}">
        <td class="label">${escapeHtml(t('settings.reportNetRemaining'))}<span class="summary-sub">${escapeHtml(t('settings.reportNetFormula'))}</span></td>
        <td class="num">${escapeHtml(money(mainNet, base))}</td>
      </tr>
      <tr>
        <td class="label">${escapeHtml(t('settings.reportSavingsRate'))}<span class="summary-sub">${escapeHtml(t('settings.reportNetFormula'))} ÷ ${escapeHtml(t('settings.reportTotalIncome'))}</span></td>
        <td class="num">${escapeHtml(savingsRate === null ? '—' : `${localizeDigits(String(savingsRate))}%`)}</td>
      </tr>
      <tr>
        <td class="label">${escapeHtml(t('settings.reportWalletBalance'))}<span class="summary-sub">${escapeHtml(t('settings.reportMainWallets'))}</span></td>
        <td class="num">${escapeHtml(money(walletBalance, base))}</td>
      </tr>
      <tr>
        <td class="label">${escapeHtml(t('settings.reportCardBalance'))}<span class="summary-sub">${escapeHtml(t('settings.reportCardOutside'))}</span></td>
        <td class="num">${escapeHtml(money(cardBalance, base))}</td>
      </tr>
      <tr>
        <td class="label">${escapeHtml(t('settings.reportBudgetUsed'))}<span class="summary-sub">${escapeHtml(budgetUsedSub)}</span></td>
        <td class="num">${escapeHtml(budgetUsedValue)}</td>
      </tr>
    </table>
  </div>`;
}

/**
 * Build the printable HTML for the personal PDF report.
 * `report` carries the already-built sections from settings.js:
 * rows, walletSummaries, cardSummaries, walletRows, cardRows and insights.
 */
export function buildReportPdfHtml(data, report = {}) {
  const base = data.settings?.currency || 'BDT';
  const baseInfo = currencyInfo(base);
  const rows = report.rows || [];
  const walletSummaries = report.walletSummaries || [];
  const cardSummaries = report.cardSummaries || [];
  const walletRows = report.walletRows || [];
  const cardRows = report.cardRows || [];
  const insights = report.insights || [];
  const accountName = report.accountName || '';
  const today = localizeDigits(new Date().toISOString().slice(0, 10));
  const wallets = new Map((data.wallets || []).map((wallet) => [wallet.id, wallet]));

  // Main totals exclude card wallets, matching the app balance.
  const mainRows = (data.transactions || []).filter((tx) => {
    const wallet = wallets.get(tx.wallet_id);
    return Boolean(wallet) && !isCardWallet(wallet) && walletCurrency(wallet) === base;
  });
  const cardBaseRows = (data.transactions || []).filter((tx) => {
    const wallet = wallets.get(tx.wallet_id);
    if (wallet) return isCardWallet(wallet) && walletCurrency(wallet) === base;
    return isCardTransaction(tx, wallets);
  });
  const main = { income: 0, expense: 0 };
  for (const tx of mainRows) {
    if (tx.type === 'income') main.income += safeNumber(tx.amount_minor);
    else main.expense += safeNumber(tx.amount_minor);
  }
  const cardTotals = { income: 0, expense: 0 };
  for (const tx of cardBaseRows) {
    if (tx.type === 'income') cardTotals.income += safeNumber(tx.amount_minor);
    else cardTotals.expense += safeNumber(tx.amount_minor);
  }

  const budget = budgetInfo(data, base, wallets);
  const totalBudget = budget.totalBudget;
  const variance = totalBudget > 0 ? totalBudget - main.expense : null;
  const incomeRows = walletRows.filter((row) => row.rawType === 'income');
  const expenseRows = walletRows.filter((row) => row.rawType === 'expense');
  const cardIncomeRows = cardRows.filter((row) => row.rawType === 'income');
  const cardExpenseRows = cardRows.filter((row) => row.rawType === 'expense');
  const mainNet = main.income - main.expense;
  const savingsRate = main.income > 0 ? Math.round((mainNet / main.income) * 100) : null;
  const walletBalance = sum(walletSummaries.filter((row) => row.currency === base), (row) => row.balance);
  const cardBalance = sum(cardSummaries.filter((row) => row.currency === base), (row) => row.balance);
  const budgetUsedPercent = totalBudget > 0 ? Math.round((main.expense / totalBudget) * 100) : null;
  const span = dateRange(rows);
  const meta = t('settings.reportMeta', {
    name: accountName,
    count: rows.length,
    date: today,
  });

  const html = `<!doctype html>
<html lang="${escapeHtml(currentLanguage())}"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(t('settings.reportTitleWithDate', { date: today }))}</title>
<style>
@page { size: A4 portrait; margin: 0; }
:root {
  --ink: #1e2422; --muted: #52605b; --accent: #078a6e; --accent-soft: #e8f6f2;
  --accent-line: #b7ddd2; --border: #cbd5d1; --border-strong: #8fa39c;
  --stripe: #f7faf9; --total-bg: #eef4f2; --warn: #b45309;
  --danger: #c62828; --font: 'Manrope', 'Plus Jakarta Sans', 'Hind Siliguri',
    'Noto Sans Bengali', 'Nirmala UI', 'Kalpurush', system-ui, sans-serif;
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; font-family: var(--font); color: var(--ink);
  background: #eef2f0; font-size: 8.5pt; line-height: 1.25;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.print-wrap { width: 210mm; margin: 0 auto; border-collapse: collapse; table-layout: fixed;
  background: #fff; }
.print-wrap > thead > tr > td { padding: 7mm 10mm 2.5mm; }
.print-wrap > tbody > tr > td { padding: 0 10mm; vertical-align: top; }
.print-wrap > tfoot > tr > td { padding: 2.5mm 10mm 7mm; }
.running-head { display: flex; justify-content: space-between; align-items: center; gap: 4mm;
  padding-bottom: 2mm; border-bottom: 1.4pt solid var(--accent);
  font-size: 7.2pt; color: var(--muted); }
.running-head strong { color: var(--accent); font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; }
.running-head__right { text-align: right; white-space: nowrap; }
.running-foot { display: flex; justify-content: space-between; align-items: center; gap: 4mm;
  padding-top: 2mm; border-top: 0.6pt dashed var(--border-strong);
  font-size: 7.2pt; color: var(--muted); }
.running-foot strong { color: var(--ink); }
.sheet { padding-bottom: 1mm; }
.num { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.center { text-align: center; white-space: nowrap; }
.nowrap { white-space: nowrap; }
.report-header { display: flex; justify-content: space-between; align-items: flex-end;
  padding-bottom: 2.8mm; margin-bottom: 3.2mm; border-bottom: 1.6pt solid var(--accent);
  break-inside: avoid; page-break-inside: avoid; }
.report-header h1 { margin: 0; font-size: 17pt; line-height: 1.15; font-weight: 800; letter-spacing: -0.02em; }
.report-header__date { margin-top: 1.2mm; font-size: 9.2pt; font-weight: 600; color: var(--muted); }
.report-header__meta { margin-top: 0.8mm; font-size: 7pt; color: var(--muted); }
.report-header__right { text-align: right; font-size: 7.2pt; color: var(--muted); line-height: 1.45; }
.brand-tag { display: inline-block; padding: 0.7mm 2.2mm; margin-bottom: 0.8mm; border-radius: 999px;
  background: var(--accent-soft); border: 0.6pt solid var(--accent-line); color: var(--accent);
  font-weight: 700; font-size: 7pt; letter-spacing: 0.03em; text-transform: uppercase; }
.budget-section { margin-bottom: 3.2mm; break-inside: avoid; page-break-inside: avoid; }
.section-label { display: flex; justify-content: space-between; align-items: center; font-size: 7.2pt;
  font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent); margin-bottom: 1.2mm; }
.kpi-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 2mm; margin-bottom: 2.2mm; }
.kpi-card { padding: 1.8mm 2.2mm; border: 0.6pt solid var(--border); border-radius: 1.4mm; background: #fff; }
.kpi-card--accent { background: var(--accent-soft); border-color: var(--accent-line); }
.kpi-card--over { background: #fdecec; border-color: #f3b9b9; }
.kpi-card__label { font-size: 6.2pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em; color: var(--muted); }
.kpi-card__value { margin-top: 0.5mm; font-size: 10.2pt; font-weight: 800; font-variant-numeric: tabular-nums; }
.kpi-card--accent .kpi-card__value { color: var(--accent); }
.kpi-card--over .kpi-card__value { color: var(--danger); }
.kpi-card__sub { margin-top: 0.3mm; font-size: 6pt; color: var(--muted); }
.split-meta { display: grid; grid-template-columns: 76mm 1fr; gap: 3mm; align-items: start; }
.meta-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 7pt; margin-bottom: 1.5mm; }
.meta-table th, .meta-table td { border: 0.5pt solid var(--border); padding: 1mm 1.6mm; }
.meta-table th { background: var(--total-bg); font-weight: 700; text-align: left; font-size: 6.5pt; }
.meta-table th.num { text-align: right; }
.meta-table tr { break-inside: avoid; page-break-inside: avoid; }
.meta-table tr.is-total td { background: var(--total-bg); font-weight: 800; border-top: 0.9pt solid var(--accent); }
.meta-table td.is-over { color: var(--danger); }
.empty-cell { color: var(--muted); text-align: center; padding: 2.2mm 1.6mm; }
.ledger-section { margin-top: 2mm; }
.ledger-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 6.8pt; line-height: 1.2; }
.ledger-table col.w-2 { width: 2mm; } .ledger-table col.w-6 { width: 6mm; }
.ledger-table col.w-14 { width: 14mm; } .ledger-table col.w-16 { width: 16mm; }
.ledger-table col.w-21 { width: 21mm; } .ledger-table col.w-23 { width: 23mm; }
.ledger-table col.w-28 { width: 28mm; }
.ledger-table thead { display: table-header-group; }
.ledger-table tr { break-inside: avoid; page-break-inside: avoid; }
.ledger-table th, .ledger-table td { border: 0.5pt solid var(--border); padding: 0.9mm 1.2mm; vertical-align: middle; overflow: hidden; text-overflow: ellipsis; }
.ledger-table .band-title th { background: var(--accent); color: #fff; font-size: 8.4pt; font-weight: 800;
  letter-spacing: 0.04em; text-transform: uppercase; text-align: center; padding: 1.25mm 1.5mm; border: 0.6pt solid var(--accent); }
.ledger-table .col-head th { background: var(--accent-soft); font-size: 6.6pt; font-weight: 800;
  padding: 1.1mm 1.2mm; border: 0.6pt solid var(--border-strong); }
.ledger-table .col-head th.num { text-align: right; }
.ledger-table tbody td { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ledger-table tbody tr:nth-child(even) td { background: var(--stripe); }
.ledger-table tbody tr.total-row td { background: var(--total-bg); border-top: 1.2pt solid var(--accent);
  font-size: 7.6pt; font-weight: 800; padding: 1.2mm 1.3mm; }
.ledger-table .spacer { border: none !important; background: transparent !important; padding: 0 !important; }
.empty-box { border: 0.6pt dashed var(--border-strong); border-radius: 1.2mm; padding: 3mm;
  text-align: center; color: var(--muted); font-size: 7.4pt; }
.summary-row { display: grid; grid-template-columns: 68mm 1fr; column-gap: 4mm; margin-top: 3.5mm;
  align-items: start; break-inside: avoid; page-break-inside: avoid; }
.settlement-note { padding: 2mm 2.4mm; border: 0.6pt solid var(--border); border-left: 2.2pt solid var(--accent);
  border-radius: 1mm; background: var(--stripe); font-size: 6.9pt; line-height: 1.35; }
.settlement-note__title { font-size: 6.8pt; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em;
  color: var(--accent); margin-bottom: 0.9mm; }
.settlement-note ul { margin: 0; padding-left: 3.5mm; }
.settlement-note li { margin: 0.5mm 0; }
.summary-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.summary-table td { padding: 1.25mm 2.4mm; border: 0.6pt solid var(--border-strong); font-size: 8.2pt; }
.summary-table tr.is-net td { background: var(--accent-soft); border-top: 1.3pt solid var(--accent); font-weight: 800; font-size: 9.2pt; }
.summary-table tr.is-net td.num { color: var(--accent); }
.summary-table tr.is-net.is-negative td { background: #fdecec; border-top-color: var(--danger); }
.summary-table tr.is-net.is-negative td.num { color: var(--danger); }
.summary-table td.label { width: 72%; font-weight: 700; }
.summary-table td.num { width: 28%; font-weight: 800; }
.summary-sub { display: block; font-size: 6pt; font-weight: 500; color: var(--muted); }
@media screen {
  body { padding: 16px 0 36px; }
  .print-wrap { box-shadow: 0 8px 30px rgba(15, 23, 20, 0.12); }
}
@media print {
  html, body { background: #fff; }
  .print-wrap { margin: 0; box-shadow: none; }
}
</style></head>
<body>
<table class="print-wrap">
  <thead><tr><td>
    <div class="running-head">
      <span><strong>WalletPlanner</strong></span>
      <span class="running-head__right">${escapeHtml(accountName)}${span ? ` · ${escapeHtml(span)}` : ''}</span>
    </div>
  </td></tr></thead>
  <tbody><tr><td>
    <div class="sheet">
      <div class="report-header">
        <div class="report-header__left">
          <h1>${escapeHtml(t('settings.reportTitle'))}</h1>
          ${span ? `<div class="report-header__date">${escapeHtml(span)}</div>` : ''}
          <div class="report-header__meta">${escapeHtml(meta)}</div>
        </div>
        <div class="report-header__right">
          <span class="brand-tag">WalletPlanner · Personal</span><br />
          ${escapeHtml(t('settings.reportCurrency'))}: ${escapeHtml(base)} (${escapeHtml(baseInfo.symbol)})<br />
          ${escapeHtml(t('settings.reportExported'))}: ${escapeHtml(today)}
        </div>
      </div>

      <section class="budget-section">
        <div class="section-label">
          <span>${escapeHtml(t('settings.reportBudgetOverview'))}</span>
          <span>${escapeHtml(base)}</span>
        </div>
        ${kpiCards({
          totalBudget,
          budgetMonths: budget.monthsCovered,
          main,
          incomeCount: incomeRows.length,
          expenseCount: expenseRows.length,
          variance,
          base,
        })}
        <div class="split-meta">
          ${poolTable(walletSummaries, cardSummaries, base)}
          ${categoryTable(budget, base)}
        </div>
      </section>

      <section class="ledger-section">
        <div class="section-label">
          <span>${escapeHtml(t('settings.reportLedger'))}</span>
          <span>${escapeHtml(t('settings.reportEntries', { count: walletRows.length }))}</span>
        </div>
        ${ledgerMarkup(incomeRows, expenseRows, main.income, main.expense, base)}
      </section>

      ${cardRows.length ? `<section class="ledger-section">
        <div class="section-label">
          <span>${escapeHtml(t('settings.reportCardLedger'))}</span>
          <span>${escapeHtml(t('settings.reportEntries', { count: cardRows.length }))}</span>
        </div>
        ${ledgerMarkup(cardIncomeRows, cardExpenseRows, cardTotals.income, cardTotals.expense, base)}
      </section>` : ''}

      ${summaryMarkup({
        main,
        mainNet,
        savingsRate,
        walletBalance,
        cardBalance,
        totalBudget,
        budgetUsedPercent,
        base,
        insights,
      })}
    </div>
  </td></tr></tbody>
  <tfoot><tr><td>
    <div class="running-foot">
      <span>${escapeHtml(t('settings.reportTitle'))}${accountName ? ` · ${escapeHtml(accountName)}` : ''}</span>
      <span><strong>${escapeHtml(t('settings.reportGeneratedBy'))}</strong> · ${escapeHtml(today)}</span>
    </div>
  </td></tr></tfoot>
</table>
</body></html>`;
  return html;
}
