/**
 * WalletTrip PDF and Excel report exporters.
 * Layout follows the Shitakundu-Tour tour sheet: budget summary first,
 * side-by-side Income and Expense ledgers, then the settlement block.
 */

import { escapeHtml, currencyInfo, todayInputValue } from './ui.js';
import { t, localizeDigits } from './i18n.js';
import { tripSummary, tripCategoryLabel, tripMembers, sortTripMessages } from './trip-store.js';
import { downloadBlobFile, exportHtmlReport } from './export-utils.js';

function decimalsFor(currency) {
  try { return currencyInfo(currency).decimals; } catch { return 2; }
}

function money(minor, currency, { symbol = true } = {}) {
  const decimals = decimalsFor(currency);
  const value = (Number(minor) || 0) / 10 ** decimals;
  const text = value.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : decimals,
    maximumFractionDigits: decimals,
  });
  return symbol ? `${currency} ${text}` : text;
}

function units(minor, currency) {
  return (Number(minor) || 0) / 10 ** decimalsFor(currency);
}

function dateLabel(trip) {
  const start = trip.start_date || '';
  const end = trip.end_date || '';
  if (!start && !end) return '';
  if (!end || start === end) return start;
  return `${start} — ${end}`;
}

async function downloadFile(filename, content, type) {
  return downloadBlobFile(filename, content, type);
}

function fileName(trip, ext) {
  const safe = String(trip.name || 'WalletTrip').replace(/[^\w\-\u0980-\u09FF]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'WalletTrip';
  return `${safe}-${todayInputValue()}.${ext}`;
}

function settlementRows(summary, currency) {
  return summary.settlements.map((row) => {
    const diff = row.balanceMinor;
    const note = diff > 0
      ? `${t('trip.reportRefund')}: ${money(diff, currency)}`
      : diff < 0 ? `${t('trip.reportDue')}: ${money(-diff, currency)}` : t('trip.reportSettled');
    return { ...row, note };
  });
}

/* ---------------------------------- PDF ----------------------------------- */

export async function exportTripPdf(trip, members, categoryBudgets, transactions) {
  const summary = tripSummary(trip, members, categoryBudgets, transactions);
  const currency = trip.currency || 'BDT';
  const rows = summary.income.length + summary.expense.length;
  const compact = rows > 24;
  const settlements = settlementRows(summary, currency);

  const memberOptions = tripMembers(trip.id, members);
  const memberName = (tx) => {
    if (tx.member_name_snapshot) return tx.member_name_snapshot;
    const member = memberOptions.find((row) => row.id === tx.member_id);
    return member?.display_name || tx.title;
  };
  // When no income entries are recorded, the total comes from confirmed
  // member fees. Show those members so the income ledger is not blank.
  const fallbackIncome = summary.income.length ? [] : summary.settlements
    .filter((row) => row.paidMinor > 0)
    .map((row) => ({ name: row.displayName, amountMinor: row.paidMinor, paymentMode: 'cash', pending: row.paymentStatus === 'pending' }));
  const incomeRows = summary.income.length
    ? summary.income.map((tx, index) => `
    <tr>
      <td class="center">${index + 1}</td>
      <td>${escapeHtml(memberName(tx))}${tx.payment_mode === 'card' ? ` <span class="badge-inline badge-card">${escapeHtml(t('trip.card'))}</span>` : ''}${memberOptions.find((m) => m.id === tx.member_id)?.payment_status === 'pending' ? ` <span class="badge-inline badge-pending">${escapeHtml(t('trip.pending'))}</span>` : ''}</td>
      <td class="num">${escapeHtml(money(Number(tx.total_amount_minor) || 0, currency))}</td>
    </tr>`).join('')
    : fallbackIncome.map((row, index) => `
    <tr>
      <td class="center">${index + 1}</td>
      <td>${escapeHtml(row.name)}${row.pending ? ` <span class="badge-inline badge-pending">${escapeHtml(t('trip.pending'))}</span>` : ''}</td>
      <td class="num">${escapeHtml(money(row.amountMinor, currency))}</td>
    </tr>`).join('');
  const expenseRows = summary.expense.map((tx, index) => {
    const qty = Number(tx.quantity || 1);
    return `
    <tr${tx.payment_mode === 'card' ? '' : ''}>
      <td class="center">${index + 1}</td>
      <td>${escapeHtml(tx.title)}${tx.payment_mode === 'card' ? ` <span class="badge-inline badge-card">${escapeHtml(t('trip.card'))}</span>` : ''}</td>
      <td class="num">${escapeHtml(money(Number(tx.unit_amount_minor) || 0, currency))}</td>
      <td class="center">${escapeHtml(localizeDigits(String(qty))) }</td>
      <td class="num">${escapeHtml(money(Number(tx.total_amount_minor) || 0, currency))}</td>
    </tr>`;
  }).join('');
  const blankIncome = Math.max(0, 10 - (summary.income.length || fallbackIncome.length));
  const blankExpense = Math.max(0, 14 - summary.expense.length);
  const blankRow = (cols) => `<tr class="is-blank">${'<td>&nbsp;</td>'.repeat(cols)}</tr>`;
  const categoryRows = summary.categoryBreakdown.length ? `
    <table class="meta-table">
      <thead><tr><th>${escapeHtml(t('trip.reportCategory'))}</th><th class="num">${escapeHtml(t('trip.reportBudget'))}</th><th class="num">${escapeHtml(t('trip.reportActual'))}</th><th class="num">${escapeHtml(t('trip.reportRemaining'))}</th></tr></thead>
      <tbody>${summary.categoryBreakdown.map((row) => `
        <tr><td>${escapeHtml(row.label)}</td><td class="num">${escapeHtml(money(row.budgetMinor, currency))}</td><td class="num">${escapeHtml(money(row.actualMinor, currency))}</td><td class="num">${escapeHtml(money(row.remainingMinor, currency))}</td></tr>`).join('')}
      </tbody>
    </table>` : '';
  const sideNote = summary.sideBySide;
  const cashCardTable = `
    <table class="meta-table">
      <thead><tr><th>${escapeHtml(t('trip.reportPool'))}</th><th class="num">${escapeHtml(t('trip.reportIn'))}</th><th class="num">${escapeHtml(t('trip.reportOut'))}</th><th class="num">${escapeHtml(t('trip.reportRemaining'))}</th></tr></thead>
      <tbody>
        <tr><td>${escapeHtml(t('trip.cash'))}</td><td class="num">${escapeHtml(money(summary.cashSummary.in, currency))}</td><td class="num">${escapeHtml(money(summary.cashSummary.out, currency))}</td><td class="num">${escapeHtml(money(summary.cashSummary.remaining, currency))}</td></tr>
        <tr><td>${escapeHtml(t('trip.card'))}</td><td class="num">${escapeHtml(money(summary.cardSummary.in, currency))}</td><td class="num">${escapeHtml(money(summary.cardSummary.out, currency))}</td><td class="num">${escapeHtml(money(summary.cardSummary.remaining, currency))}</td></tr>
      </tbody>
    </table>`;

  const adjustmentItems = summary.adjustments.map((row) => {
    const diff = row.paidExtraMinor;
    return `<li>${escapeHtml(row.displayName)}: ${escapeHtml(diff > 0 ? `${t('trip.paid')} ${money(row.paidMinor, currency)} (+${money(diff, currency)}) → ${t('trip.reportRefund')} ${money(row.refundDueMinor, currency)}` : `${t('trip.paid')} ${money(row.paidMinor, currency)} (${money(diff, currency)})`)}</li>`;
  }).join('');

  const footer = trip.report_footer_note || 'অবশিষ্ট টাকা চাহিয়া লজ্জা দিবেন না';

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(trip.name)} — ${escapeHtml(t('trip.reportTitle'))}</title>
<style>
@page { size: A4 portrait; margin: 10mm; }
:root {
  --ink: #1e2422; --muted: #52605b; --accent: #078a6e; --accent-soft: #e8f6f2;
  --accent-line: #b7ddd2; --border: #cbd5d1; --border-strong: #8fa39c;
  --stripe: #f7faf9; --total-bg: #eef4f2; --warn: #b45309; --warn-bg: #fff7ed;
  --danger: #c62828; --font: 'Manrope', 'Plus Jakarta Sans', 'Hind Siliguri',
    'Noto Sans Bengali', 'Nirmala UI', 'Kalpurush', system-ui, sans-serif;
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; font-family: var(--font); color: var(--ink);
  background: #f6f8f7; font-size: 8.5pt; line-height: 1.25;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sheet { width: 210mm; min-height: 297mm; margin: 14px auto 28px; padding: 10mm; background: #fff;
  box-shadow: 0 8px 30px rgba(15, 23, 20, 0.12); }
.num { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.center { text-align: center; white-space: nowrap; }
.report-header { display: flex; justify-content: space-between; align-items: flex-end;
  padding-bottom: 2.8mm; margin-bottom: 3mm; border-bottom: 1.6pt solid var(--accent); }
.report-header h1 { margin: 0; font-size: 17pt; line-height: 1.15; font-weight: 800; letter-spacing: -0.02em; }
.report-header__date { margin-top: 1.2mm; font-size: 9.2pt; font-weight: 600; color: var(--muted); }
.report-header__right { text-align: right; font-size: 7.4pt; color: var(--muted); line-height: 1.4; }
.brand-tag { display: inline-block; padding: 0.7mm 2.2mm; margin-bottom: 0.8mm; border-radius: 999px;
  background: var(--accent-soft); border: 0.6pt solid var(--accent-line); color: var(--accent);
  font-weight: 700; font-size: 7pt; letter-spacing: 0.03em; text-transform: uppercase; }
.budget-section { margin-bottom: 3.2mm; break-inside: avoid; page-break-inside: avoid; }
.section-label { display: flex; justify-content: space-between; align-items: center; font-size: 7.2pt;
  font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent); margin-bottom: 1.2mm; }
.kpi-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 2mm; margin-bottom: 2.2mm; }
.kpi-card { padding: 1.8mm 2.2mm; border: 0.6pt solid var(--border); border-radius: 1.4mm; background: #fff; }
.kpi-card--accent { background: var(--accent-soft); border-color: var(--accent-line); }
.kpi-card__label { font-size: 6.4pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em; color: var(--muted); }
.kpi-card__value { margin-top: 0.5mm; font-size: 10.5pt; font-weight: 800; font-variant-numeric: tabular-nums; }
.kpi-card--accent .kpi-card__value { color: var(--accent); }
.kpi-card__sub { margin-top: 0.3mm; font-size: 6.2pt; color: var(--muted); }
.split-meta { display: grid; grid-template-columns: 76mm 1fr; gap: 3mm; align-items: start; }
.meta-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 7pt; margin-bottom: 1.5mm; }
.meta-table th, .meta-table td { border: 0.5pt solid var(--border); padding: 1mm 1.6mm; }
.meta-table th { background: var(--total-bg); font-weight: 700; text-align: left; font-size: 6.6pt; }
.meta-table th.num { text-align: right; }
.ledger-grid { display: grid; grid-template-columns: 68mm 118mm; column-gap: 4mm; align-items: start; }
.ledger-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 7.7pt; line-height: 1.2; }
.ledger-table thead { display: table-header-group; }
.ledger-table tr { break-inside: avoid; page-break-inside: avoid; }
.ledger-table .band-title th { background: var(--accent); color: #fff; font-size: 8.6pt; font-weight: 800;
  letter-spacing: 0.04em; text-transform: uppercase; text-align: center; padding: 1.3mm 1.6mm; border: 0.6pt solid var(--accent); }
.ledger-table .col-head th { background: var(--accent-soft); font-size: 7.2pt; font-weight: 800;
  padding: 1.15mm 1.5mm; border: 0.6pt solid var(--border-strong); }
.ledger-table tbody td { padding: 0.95mm 1.5mm; border: 0.5pt solid var(--border); vertical-align: middle; overflow: hidden; text-overflow: ellipsis; }
.ledger-table tbody tr:nth-child(even) td { background: var(--stripe); }
.ledger-table tbody tr.is-blank td { color: var(--muted); height: 4.55mm; }
.badge-inline { display: inline-block; margin-left: 1mm; padding: 0 1mm; font-size: 5.5pt; font-weight: 700; border-radius: 2px; text-transform: uppercase; }
.badge-card { background: #e0f2fe; color: #0369a1; }
.badge-pending { background: #ffedd5; color: var(--warn); }
.ledger-table tfoot td { padding: 1.25mm 1.5mm; background: var(--total-bg); border: 0.7pt solid var(--border-strong);
  border-top: 1.3pt solid var(--accent); font-size: 8.2pt; font-weight: 800; }
.is-compact .ledger-table { font-size: 7.2pt; }
.is-compact .ledger-table tbody td { padding: 0.72mm 1.35mm; }
.col-inc-si { width: 8mm; } .col-inc-name { width: 39mm; } .col-inc-amt { width: 21mm; }
.col-exp-si { width: 8mm; } .col-exp-name { width: 52mm; } .col-exp-amt { width: 20mm; }
.col-exp-qn { width: 12mm; } .col-exp-tot { width: 26mm; }
.summary-row { display: grid; grid-template-columns: 68mm 118mm; column-gap: 4mm; margin-top: 3.5mm; align-items: start; break-inside: avoid; }
.settlement-note { padding: 2mm 2.4mm; border: 0.6pt solid var(--border); border-left: 2.2pt solid var(--accent);
  border-radius: 1mm; background: var(--stripe); font-size: 7pt; line-height: 1.35; }
.settlement-note__title { font-size: 6.8pt; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; color: var(--accent); margin-bottom: 0.9mm; }
.settlement-note ul { margin: 0; padding-left: 3.5mm; }
.summary-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.summary-table td { padding: 1.45mm 2.4mm; border: 0.6pt solid var(--border-strong); font-size: 8.6pt; }
.summary-table tr.is-net td { background: var(--accent-soft); border-top: 1.3pt solid var(--accent); font-weight: 800; font-size: 9.4pt; }
.summary-table tr.is-net td.num { color: var(--accent); }
.summary-table td.label { width: 72%; font-weight: 700; }
.summary-table td.num { width: 28%; font-weight: 800; }
.summary-sub { display: block; font-size: 6.3pt; font-weight: 500; color: var(--muted); }
.report-footer { margin-top: 3.5mm; padding-top: 2mm; border-top: 0.5pt dashed var(--border-strong);
  display: flex; justify-content: space-between; align-items: center; font-size: 7.6pt; color: var(--muted); }
.report-footer strong { color: var(--ink); }
@media print {
  html, body { background: #fff; }
  .sheet { width: auto; min-height: 0; margin: 0; padding: 0; box-shadow: none; }
}
</style></head>
<body>
  <div class="sheet${compact ? ' is-compact' : ''}">
    <div class="report-header">
      <div class="report-header__left">
        <h1>${escapeHtml(trip.name)}</h1>
        <div class="report-header__date">${escapeHtml(dateLabel(trip))}</div>
      </div>
      <div class="report-header__right">
        <span class="brand-tag">WalletTrip</span><br />
        ${escapeHtml(t('trip.reportExported'))}: ${escapeHtml(new Date().toLocaleString())}<br />
        ${escapeHtml(t('trip.reportPlanned'))}: ${localizeDigits(String(summary.plannedMembers))} · ${escapeHtml(t('trip.reportActualMembers'))}: ${localizeDigits(String(summary.actualMembers))}
      </div>
    </div>

    <section class="budget-section">
      <div class="section-label"><span>${escapeHtml(t('trip.reportBudgetSummary'))}</span><span>${escapeHtml(currency)}</span></div>
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-card__label">${escapeHtml(t('trip.reportTotalBudget'))}</div><div class="kpi-card__value">${escapeHtml(money(summary.totalBudgetMinor, currency))}</div></div>
        <div class="kpi-card"><div class="kpi-card__label">${escapeHtml(t('trip.reportPerHead'))}</div><div class="kpi-card__value">${escapeHtml(money(summary.perHeadBudgetMinor, currency))}</div></div>
        <div class="kpi-card"><div class="kpi-card__label">${escapeHtml(t('trip.reportTotalIncome'))}</div><div class="kpi-card__value">${escapeHtml(money(summary.totalIncomeMinor, currency))}</div></div>
        <div class="kpi-card"><div class="kpi-card__label">${escapeHtml(t('trip.reportTotalExpense'))}</div><div class="kpi-card__value">${escapeHtml(money(summary.totalExpenseMinor, currency))}</div></div>
        <div class="kpi-card kpi-card--accent"><div class="kpi-card__label">${escapeHtml(t('trip.reportVariance'))}</div><div class="kpi-card__value">${escapeHtml(money(summary.budgetVarianceMinor, currency))}</div><div class="kpi-card__sub">${escapeHtml(t('trip.reportActualMembers'))}: ${localizeDigits(String(summary.actualMembers))}</div></div>
      </div>
      <div class="split-meta">
        ${cashCardTable}
        ${categoryRows}
      </div>
    </section>

    <div class="ledger-grid">
      <table class="ledger-table">
        <thead>
          <tr class="band-title"><th colspan="3">${escapeHtml(t('trip.income'))}</th></tr>
          <tr class="col-head"><th class="col-inc-si center">SI</th><th class="col-inc-name">${escapeHtml(t('trip.reportName'))}</th><th class="col-inc-amt num">${escapeHtml(t('trip.reportAmount'))}</th></tr>
        </thead>
        <tbody>${incomeRows}${blankRow(3).repeat(blankIncome)}</tbody>
        <tfoot><tr><td colspan="2">${escapeHtml(t('trip.reportTotal'))}</td><td class="num">${escapeHtml(money(summary.totalIncomeMinor, currency))}</td></tr></tfoot>
      </table>
      <table class="ledger-table">
        <thead>
          <tr class="band-title"><th colspan="5">${escapeHtml(t('trip.expense'))}</th></tr>
          <tr class="col-head"><th class="col-exp-si center">SI</th><th class="col-exp-name">${escapeHtml(t('trip.reportName'))}</th><th class="col-exp-amt num">${escapeHtml(t('trip.reportAmount'))}</th><th class="col-exp-qn center">${escapeHtml(t('trip.qty'))}</th><th class="col-exp-tot num">${escapeHtml(t('trip.reportTotal'))}</th></tr>
        </thead>
        <tbody>${expenseRows}${blankRow(5).repeat(blankExpense)}</tbody>
        <tfoot><tr><td colspan="4">${escapeHtml(t('trip.reportTotal'))}</td><td class="num">${escapeHtml(money(summary.totalExpenseMinor, currency))}</td></tr></tfoot>
      </table>
    </div>

    <div class="summary-row">
      <div class="settlement-note">
        ${adjustmentItems ? `<div class="settlement-note__title">${escapeHtml(t('trip.reportAdjustments'))}</div><ul>${adjustmentItems}</ul>`
          : `<div class="settlement-note__title">${escapeHtml(t('trip.reportSettlement'))}</div><div>${escapeHtml(t('trip.reportEqualSplit'))}</div>`}
      </div>
      <table class="summary-table">
        <tr class="is-net"><td class="label">${escapeHtml(t('trip.reportNetRemaining'))}<span class="summary-sub">${escapeHtml(t('trip.reportNetFormula'))}</span></td><td class="num">${escapeHtml(money(summary.netRemainingMinor, currency))}</td></tr>
        <tr><td class="label">${escapeHtml(t('trip.reportPerPersonCost'))}<span class="summary-sub">${escapeHtml(money(summary.totalExpenseMinor, currency))} ÷ ${localizeDigits(String(summary.activeHeadcount))} = ${escapeHtml(money(summary.perPersonCostMinor, currency))}</span></td><td class="num">${escapeHtml(money(summary.perPersonCostMinor, currency))}</td></tr>
        <tr><td class="label">${escapeHtml(t('trip.reportPerPersonRemaining'))}<span class="summary-sub">${escapeHtml(t('trip.reportStandardFee'))}: ${escapeHtml(money(summary.standardFeeMinor, currency))}</span></td><td class="num">${escapeHtml(money(summary.perPersonRemainingStandardMinor, currency))}</td></tr>
      </table>
    </div>

    <div class="report-footer">
      <span>${escapeHtml(trip.name)} · ${escapeHtml(t('trip.reportTitle'))}</span>
      <strong>${escapeHtml(footer)}</strong>
    </div>
  </div>
</body></html>`;
  const mode = await exportHtmlReport(html, fileName(trip, 'pdf'));
  return mode === 'printed' ? 'printed' : mode === 'downloaded' ? 'downloaded' : 'blocked';
}

/* --------------------------------- Excel ---------------------------------- */

function xmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  }[char]));
}

function sheetXml(name, rowsXml) {
  return ` <Worksheet ss:Name="${xmlEscape(name)}">
  <Table>
${rowsXml}
  </Table>
 </Worksheet>`;
}

export async function exportTripExcel(trip, members, categoryBudgets, transactions) {
  const summary = tripSummary(trip, members, categoryBudgets, transactions);
  const currency = trip.currency || 'BDT';
  const cell = (value, style = 'body', type = 'String', formula = null) => {
    const formulaAttr = formula ? ` ss:Formula="${xmlEscape(formula)}"` : '';
    return `<Cell ss:StyleID="${style}"${formulaAttr}><Data ss:Type="${type}">${xmlEscape(value)}</Data></Cell>`;
  };
  const row = (cells) => `   <Row>${cells.join('')}</Row>`;
  const blank = (count) => Array.from({ length: count }, () => cell('')).join('');
  const titleRow = (text) => row([cell(text, 'title')]);
  const sectionRow = (text) => row([cell(text, 'section')]);

  const memberOptions = tripMembers(trip.id, members);
  const memberName = (tx) => {
    if (tx.member_name_snapshot) return tx.member_name_snapshot;
    const member = memberOptions.find((m) => m.id === tx.member_id);
    return member?.display_name || tx.title;
  };

  const rows = [];
  rows.push(titleRow(trip.name));
  rows.push(row([cell(dateLabel(trip), 'muted'), cell(''), cell(''), cell(''), cell(`${t('trip.reportExported')}: ${new Date().toLocaleString()}`, 'muted')]));
  rows.push(row([]));

  // Budget overview first.
  rows.push(sectionRow(t('trip.reportBudgetSummary')));
  rows.push(row([
    cell(t('trip.reportTotalBudget'), 'head'), cell(units(summary.totalBudgetMinor, currency), 'num', 'Number'),
    cell(t('trip.reportPerHead'), 'head'), cell(units(summary.perHeadBudgetMinor, currency), 'num', 'Number'),
    cell(t('trip.reportTotalIncome'), 'head'), cell(units(summary.totalIncomeMinor, currency), 'num', 'Number'),
    cell(t('trip.reportTotalExpense'), 'head'), cell(units(summary.totalExpenseMinor, currency), 'num', 'Number'),
    cell(t('trip.reportVariance'), 'head'), cell(units(summary.budgetVarianceMinor, currency), 'num', 'Number'),
  ]));
  rows.push(row([
    cell(t('trip.cash'), 'head'), cell(units(summary.cashSummary.in, currency), 'num', 'Number'),
    cell(`${t('trip.reportOut')}`, 'head'), cell(units(summary.cashSummary.out, currency), 'num', 'Number'),
    cell(`${t('trip.reportRemaining')}`, 'head'), cell(units(summary.cashSummary.remaining, currency), 'num', 'Number'),
    cell(t('trip.card'), 'head'), cell(units(summary.cardSummary.in, currency), 'num', 'Number'),
    cell(`${t('trip.reportOut')}`, 'head'), cell(units(summary.cardSummary.out, currency), 'num', 'Number'),
  ]));
  if (summary.categoryBreakdown.length) {
    rows.push(row([
      cell(t('trip.reportCategory'), 'head'), cell(t('trip.reportBudget'), 'head'), cell(t('trip.reportActual'), 'head'), cell(t('trip.reportRemaining'), 'head'),
    ]));
    for (const cat of summary.categoryBreakdown) {
      rows.push(row([
        cell(cat.label), cell(units(cat.budgetMinor, currency), 'num', 'Number'),
        cell(units(cat.actualMinor, currency), 'num', 'Number'), cell(units(cat.remainingMinor, currency), 'num', 'Number'),
      ]));
    }
  }
  rows.push(row([]));

  // Side-by-side ledger, matching the PDF structure.
  rows.push(sectionRow(`${t('trip.income')}  |  ${t('trip.expense')}`));
  const tableHeader = row([
    cell('SI', 'head'), cell(t('trip.reportName'), 'head'), cell(t('trip.reportAmount'), 'head'),
    cell(''), cell('SI', 'head'), cell(t('trip.reportName'), 'head'), cell(t('trip.reportAmount'), 'head'),
    cell(t('trip.qty'), 'head'), cell(t('trip.reportTotal'), 'head'),
  ]);
  rows.push(tableHeader);
  const dataStart = rows.length + 1;
  const count = Math.max(summary.income.length, summary.expense.length, 1);
  for (let index = 0; index < count; index += 1) {
    const inc = summary.income[index];
    const exp = summary.expense[index];
    rows.push(row([
      cell(inc ? index + 1 : '', 'num', inc ? 'Number' : 'String'),
      cell(inc ? memberName(inc) : ''),
      inc ? cell(units(inc.total_amount_minor, currency), 'num', 'Number') : cell(''),
      cell(''),
      cell(exp ? index + 1 : '', 'num', exp ? 'Number' : 'String'),
      cell(exp ? exp.title : ''),
      exp ? cell(units(exp.unit_amount_minor, currency), 'num', 'Number') : cell(''),
      exp ? cell(Number(exp.quantity || 1), 'num', 'Number') : cell(''),
      exp ? cell(units(exp.total_amount_minor, currency), 'total', 'Number', '=RC[-2]*RC[-1]') : cell(''),
    ]));
  }
  const dataEnd = rows.length;
  rows.push(row([
    cell(t('trip.reportTotal'), 'head'), cell('', 'head'),
    cell(units(summary.totalIncomeMinor, currency), 'total', 'Number', dataEnd >= dataStart ? `=SUM(R[-${dataEnd - dataStart + 1}]C:R[-1]C)` : '=0'),
    cell(''), cell(t('trip.reportTotal'), 'head'), cell('', 'head'), cell('', 'head'), cell('', 'head'),
    cell(units(summary.totalExpenseMinor, currency), 'total', 'Number', dataEnd >= dataStart ? `=SUM(R[-${dataEnd - dataStart + 1}]C:R[-1]C)` : '=0'),
  ]));
  rows.push(row([]));

  rows.push(sectionRow(t('trip.reportSettlement')));
  rows.push(row([
    cell(t('trip.reportNetRemaining'), 'head'), cell(units(summary.netRemainingMinor, currency), 'total', 'Number'),
  ]));
  rows.push(row([
    cell(t('trip.reportPerPersonCost'), 'head'), cell(units(summary.perPersonCostMinor, currency), 'num', 'Number'),
    cell(t('trip.reportPerPersonRemaining'), 'head'), cell(units(summary.perPersonRemainingStandardMinor, currency), 'num', 'Number'),
  ]));
  rows.push(row([cell(t('trip.reportStandardFee'), 'head'), cell(units(summary.standardFeeMinor, currency), 'num', 'Number')]));
  rows.push(row([cell(trip.report_footer_note || 'অবশিষ্ট টাকা চাহিয়া লজ্জা দিবেন না', 'footer')]));

  const reportSheet = sheetXml('Tour Report', rows.join('\n'));

  // Sheet 2: settlement, cash/card and category detail.
  const rows2 = [];
  rows2.push(titleRow(`${trip.name} — ${t('trip.reportSettlement')}`));
  rows2.push(row([]));
  rows2.push(sectionRow(t('trip.reportPool')));
  rows2.push(row([cell(t('trip.reportPool'), 'head'), cell(t('trip.reportIn'), 'head'), cell(t('trip.reportOut'), 'head'), cell(t('trip.reportRemaining'), 'head')]));
  rows2.push(row([cell(t('trip.cash')), cell(units(summary.cashSummary.in, currency), 'num', 'Number'), cell(units(summary.cashSummary.out, currency), 'num', 'Number'), cell(units(summary.cashSummary.remaining, currency), 'num', 'Number')]));
  rows2.push(row([cell(t('trip.card')), cell(units(summary.cardSummary.in, currency), 'num', 'Number'), cell(units(summary.cardSummary.out, currency), 'num', 'Number'), cell(units(summary.cardSummary.remaining, currency), 'num', 'Number')]));
  rows2.push(row([]));
  rows2.push(sectionRow(t('trip.reportCategory')));
  rows2.push(row([cell(t('trip.reportCategory'), 'head'), cell(t('trip.reportBudget'), 'head'), cell(t('trip.reportActual'), 'head'), cell(t('trip.reportRemaining'), 'head'), cell('%', 'head')]));
  for (const cat of summary.categoryBreakdown) {
    rows2.push(row([
      cell(cat.label || tripCategoryLabel(cat.key)),
      cell(units(cat.budgetMinor, currency), 'num', 'Number'),
      cell(units(cat.actualMinor, currency), 'num', 'Number'),
      cell(units(cat.remainingMinor, currency), 'num', 'Number'),
      cell(cat.percent === null ? '' : cat.percent / 100, 'num', cat.percent === null ? 'String' : 'Number'),
    ]));
  }
  rows2.push(row([]));
  rows2.push(sectionRow(t('trip.reportMembers')));
  rows2.push(row([
    cell(t('trip.reportName'), 'head'), cell(t('trip.paid'), 'head'), cell('Cash', 'head'), cell('Card', 'head'),
    cell(t('trip.paymentStatus'), 'head'), cell(t('trip.reportPerPersonCost'), 'head'), cell(t('trip.reportRefund'), 'head'), cell(t('trip.reportDue'), 'head'),
  ]));
  for (const member of settlementRows(summary, currency)) {
    rows2.push(row([
      cell(member.displayName),
      cell(units(member.paidMinor, currency), 'num', 'Number'),
      cell(units(member.cashPaidMinor, currency), 'num', 'Number'),
      cell(units(member.cardPaidMinor, currency), 'num', 'Number'),
      cell(member.paymentStatus),
      cell(units(member.expectedMinor, currency), 'num', 'Number'),
      cell(units(member.refundDueMinor, currency), 'num', 'Number'),
      cell(units(member.extraDueMinor, currency), 'num', 'Number'),
    ]));
  }
  rows2.push(row([]));
  rows2.push(row([cell(trip.report_footer_note || 'অবশিষ্ট টাকা চাহিয়া লজ্জা দিবেন না', 'footer')]));
  const settleSheet = sheetXml('Settlement & Modes', rows2.join('\n'));

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Default" ss:Name="Normal"><Font ss:FontName="Calibri" ss:Size="10"/></Style>
  <Style ss:ID="title"><Font ss:Bold="1" ss:Size="15"/></Style>
  <Style ss:ID="section"><Font ss:Bold="1" ss:Color="#078A6E"/><Interior ss:Color="#E8F6F2" ss:Pattern="Solid"/></Style>
  <Style ss:ID="head"><Font ss:Bold="1"/><Interior ss:Color="#EEF4F2" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="body"><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="num"><Alignment ss:Horizontal="Right"/><NumberFormat ss:Format="#,##0.##"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="total"><Font ss:Bold="1" ss:Color="#078A6E"/><Alignment ss:Horizontal="Right"/><NumberFormat ss:Format="#,##0.##"/><Interior ss:Color="#E8F6F2" ss:Pattern="Solid"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="2"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="muted"><Font ss:Color="#52605B"/></Style>
  <Style ss:ID="footer"><Font ss:Bold="1" ss:Italic="1"/></Style>
 </Styles>
${reportSheet}
${settleSheet}
</Workbook>`;
  await downloadFile(fileName(trip, 'xls'), xml, 'application/vnd.ms-excel');
  return true;
}
