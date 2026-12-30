/**
 * WalletTrip PDF report builder for expiry emails.
 *
 * Pure JavaScript PDF writer with no browser or Node dependencies. It uses the
 * built-in Helvetica fonts and renders the same report sections as the web
 * exporter: summary, pools, categories, income, expense and settlement.
 */
import { tripSummary } from '../public/js/trip-store.js';

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 36;
const CONTENT_W = PAGE_W - MARGIN * 2;
const FOOTER_H = 30;

const TEAL = [0.027, 0.541, 0.431];
const INK = [0.118, 0.141, 0.133];
const MUTED = [0.39, 0.44, 0.42];
const BORDER = [0.78, 0.84, 0.82];
const SOFT = [0.91, 0.96, 0.95];
const STRIPE = [0.97, 0.98, 0.98];
const WHITE = [1, 1, 1];

function ascii(value) {
  return String(value ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2192/g, '->')
    .replace(/\u09F3/g, 'Tk')
    .replace(/[^\x20-\x7E]/g, '?');
}

function escapePdf(value) {
  return ascii(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function measure(value, size, bold = false) {
  const factor = bold ? 0.56 : 0.52;
  return ascii(value).length * size * factor;
}

function wrapText(value, size, bold, maxWidth) {
  const words = ascii(value).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate, size, bold) > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function fitText(value, size, bold, maxWidth) {
  let text = ascii(value);
  if (measure(text, size, bold) <= maxWidth) return text;
  while (text.length > 1 && measure(`${text}...`, size, bold) > maxWidth) {
    text = text.slice(0, -1);
  }
  return `${text}...`;
}

function num(value) {
  return Number(Number(value || 0).toFixed(2));
}

function colorOp(color, stroke = false) {
  return `${num(color[0])} ${num(color[1])} ${num(color[2])} ${stroke ? 'RG' : 'rg'}`;
}

function textOp(value, x, y, size, bold, color) {
  const font = bold ? 'F2' : 'F1';
  return `BT ${colorOp(color)} /${font} ${num(size)} Tf 1 0 0 1 ${num(x)} ${num(y)} Tm (${escapePdf(value)}) Tj ET`;
}

function rightTextOp(value, xRight, y, size, bold, color) {
  return textOp(value, xRight - measure(value, size, bold), y, size, bold, color);
}

function centerTextOp(value, centerX, y, size, bold, color) {
  return textOp(value, centerX - measure(value, size, bold) / 2, y, size, bold, color);
}

class PdfWriter {
  constructor() {
    this.pages = [];
    this.ops = [];
    this.y = PAGE_H - MARGIN;
    this.pageStarted = false;
  }

  newPage() {
    if (this.pageStarted) this.pages.push(this.ops);
    this.ops = [];
    this.pageStarted = true;
    this.y = PAGE_H - MARGIN;
  }

  ensure(height) {
    if (!this.pageStarted) this.newPage();
    if (this.y - height < MARGIN + FOOTER_H) this.newPage();
  }

  rect(x, y, width, height, { fill = null, stroke = null, lineWidth = 0.5 } = {}) {
    if (fill) this.ops.push(`${colorOp(fill)} ${num(x)} ${num(y)} ${num(width)} ${num(height)} re f`);
    if (stroke) this.ops.push(`${colorOp(stroke, true)} ${num(lineWidth)} w ${num(x)} ${num(y)} ${num(width)} ${num(height)} re S`);
  }

  line(x1, y1, x2, y2, { color = BORDER, width = 0.5 } = {}) {
    this.ops.push(`${colorOp(color, true)} ${num(width)} w ${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`);
  }

  text(value, x, y, { size = 9, bold = false, color = INK } = {}) {
    this.ops.push(textOp(value, x, y, size, bold, color));
  }

  textRight(value, xRight, y, { size = 9, bold = false, color = INK } = {}) {
    this.ops.push(rightTextOp(value, xRight, y, size, bold, color));
  }

  textCenter(value, xCenter, y, { size = 9, bold = false, color = INK } = {}) {
    this.ops.push(centerTextOp(value, xCenter, y, size, bold, color));
  }

  paragraph(value, { size = 8.5, bold = false, color = INK, x = MARGIN, maxWidth = CONTENT_W, lineHeight = 11 } = {}) {
    const lines = wrapText(value, size, bold, maxWidth);
    for (const line of lines) {
      this.ensure(lineHeight);
      this.text(line, x, this.y - size, { size, bold, color });
      this.y -= lineHeight;
    }
  }

  finish(footerLeft) {
    if (this.pageStarted) this.pages.push(this.ops);
    if (!this.pages.length) this.pages.push([]);
    const total = this.pages.length;
    this.pages.forEach((ops, index) => {
      ops.push(textOp(footerLeft, MARGIN, 18, 7, false, MUTED));
      ops.push(rightTextOp(`Page ${index + 1} / ${total}`, PAGE_W - MARGIN, 18, 7, false, MUTED));
    });
    return serializePdf(this.pages);
  }
}

function serializePdf(pages) {
  const objects = [];
  const pageIds = pages.map((_, index) => 5 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  pages.forEach((ops, index) => {
    const pageId = pageIds[index];
    const contentId = pageId + 1;
    const stream = ops.join('\n');
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });

  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefAt = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i += 1) bytes[i] = out.charCodeAt(i) & 0xFF;
  return bytes;
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function formatMoney(minor, currency) {
  const zeroDecimal = new Set(['JPY', 'KRW', 'IDR', 'VND', 'KHR', 'LAK', 'MMK']);
  const decimals = zeroDecimal.has(String(currency || 'BDT').toUpperCase()) ? 0 : 2;
  const value = Number(minor || 0) / 10 ** decimals;
  const text = value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
  return `${currency} ${text}`;
}

function dateRange(trip) {
  const start = trip.start_date || '';
  const end = trip.end_date || '';
  if (!start && !end) return '';
  return end && end !== start ? `${start} - ${end}` : start;
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(Number(value));
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

function safeFilename(trip) {
  const base = ascii(trip.name || 'WalletTrip')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'WalletTrip';
  return `WalletTrip-${base}-report.pdf`;
}

function drawTable(writer, columns, rows, { emptyText = 'No entries' } = {}) {
  const totalWidth = columns.reduce((sum, column) => sum + column.width, 0);
  const rowH = 15;
  const drawRow = (values, { header = false, shade = false } = {}) => {
    writer.ensure(rowH);
    if (header || shade) {
      writer.rect(MARGIN, writer.y - rowH, totalWidth, rowH, { fill: header ? SOFT : STRIPE });
    }
    let x = MARGIN;
    columns.forEach((column, index) => {
      const value = fitText(values[index], 7.5, header, column.width - 6);
      const baseline = writer.y - 10.5;
      if (column.align === 'right') {
        writer.textRight(value, x + column.width - 4, baseline, { size: 7.5, bold: header, color: header ? TEAL : INK });
      } else if (column.align === 'center') {
        writer.textCenter(value, x + column.width / 2, baseline, { size: 7.5, bold: header, color: header ? TEAL : INK });
      } else {
        writer.text(value, x + 4, baseline, { size: 7.5, bold: header, color: header ? TEAL : INK });
      }
      x += column.width;
    });
    writer.y -= rowH;
    writer.line(MARGIN, writer.y, MARGIN + totalWidth, writer.y, { width: header ? 0.7 : 0.4 });
  };
  writer.ensure(rowH);
  drawRow(columns.map((column) => column.title), { header: true });
  if (!rows.length) {
    drawRow([emptyText, ...columns.slice(1).map(() => '')]);
  } else {
    rows.forEach((row, index) => drawRow(row, { shade: index % 2 === 1 }));
  }
}

function sectionTitle(writer, title, rightText = '') {
  writer.ensure(24);
  writer.y -= 5;
  writer.text(title, MARGIN, writer.y - 10, { size: 9.5, bold: true, color: TEAL });
  if (rightText) writer.textRight(rightText, PAGE_W - MARGIN, writer.y - 10, { size: 7.5, bold: true, color: MUTED });
  writer.y -= 15;
  writer.line(MARGIN, writer.y, PAGE_W - MARGIN, writer.y, { color: TEAL, width: 0.8 });
  writer.y -= 4;
}

function buildPdfBytes({ trip, members, categoryBudgets, transactions }) {
  const summary = tripSummary(trip, members, categoryBudgets, transactions);
  const currency = trip.currency || 'BDT';
  const writer = new PdfWriter();
  const memberList = (members || []).filter((member) => member.trip_id === trip.id);
  const memberById = new Map(memberList.map((member) => [member.id, member]));
  const memberNameFor = (tx) => tx.member_name_snapshot || memberById.get(tx.member_id)?.display_name || tx.title || 'Member';
  const period = dateRange(trip);

  writer.newPage();

  // Header band
  writer.rect(MARGIN, PAGE_H - MARGIN - 42, CONTENT_W, 42, { fill: TEAL });
  writer.text('WalletTrip', MARGIN + 12, PAGE_H - MARGIN - 18, { size: 8, bold: true, color: WHITE });
  writer.text('Trip Report', MARGIN + 12, PAGE_H - MARGIN - 32, { size: 14, bold: true, color: WHITE });
  writer.textRight(formatDate(Date.now()), PAGE_W - MARGIN - 12, PAGE_H - MARGIN - 30, { size: 8, color: WHITE });
  writer.y = PAGE_H - MARGIN - 56;

  writer.paragraph(trip.name || 'WalletTrip', { size: 17, bold: true, lineHeight: 20 });
  if (period) writer.paragraph(period, { size: 9.5, color: MUTED, lineHeight: 12 });
  writer.paragraph(
    `Planned members: ${summary.plannedMembers}  |  Joined members: ${summary.actualMembers}`,
    { size: 8, color: MUTED, lineHeight: 11 },
  );
  writer.y -= 4;

  // KPI grid
  const kpis = [
    ['Total budget', formatMoney(summary.totalBudgetMinor, currency)],
    ['Per-head budget', formatMoney(summary.perHeadBudgetMinor, currency)],
    ['Total income', formatMoney(summary.totalIncomeMinor, currency)],
    ['Total expense', formatMoney(summary.totalExpenseMinor, currency)],
    ['Net remaining', formatMoney(summary.netRemainingMinor, currency)],
    ['Per-person cost', formatMoney(summary.perPersonCostMinor, currency)],
  ];
  const gap = 8;
  const boxW = (CONTENT_W - gap * 2) / 3;
  const boxH = 38;
  writer.ensure(boxH * 2 + 8);
  for (let i = 0; i < kpis.length; i += 1) {
    const row = Math.floor(i / 3);
    const col = i % 3;
    const x = MARGIN + col * (boxW + gap);
    const top = writer.y - row * (boxH + gap);
    const highlight = i === 4;
    writer.rect(x, top - boxH, boxW, boxH, {
      fill: highlight ? SOFT : WHITE,
      stroke: highlight ? TEAL : BORDER,
      lineWidth: 0.5,
    });
    writer.text(kpis[i][0].toUpperCase(), x + 7, top - 12, { size: 5.8, bold: true, color: highlight ? TEAL : MUTED });
    writer.text(kpis[i][1], x + 7, top - 27, { size: 11, bold: true, color: highlight ? TEAL : INK });
  }
  writer.y -= boxH * 2 + gap + 6;

  // Pools
  sectionTitle(writer, 'CASH & CARD POOLS', currency);
  drawTable(writer, [
    { title: 'Pool', width: 210 },
    { title: 'In', width: 105, align: 'right' },
    { title: 'Out', width: 105, align: 'right' },
    { title: 'Remaining', width: 103, align: 'right' },
  ], [
    ['Cash', formatMoney(summary.cashSummary.in, currency), formatMoney(summary.cashSummary.out, currency), formatMoney(summary.cashSummary.remaining, currency)],
    ['Card / Digital', formatMoney(summary.cardSummary.in, currency), formatMoney(summary.cardSummary.out, currency), formatMoney(summary.cardSummary.remaining, currency)],
  ]);

  // Categories
  if (summary.categoryBreakdown.length) {
    sectionTitle(writer, 'CATEGORY BUDGETS', currency);
    drawTable(writer, [
      { title: 'Category', width: 210 },
      { title: 'Budget', width: 105, align: 'right' },
      { title: 'Actual', width: 105, align: 'right' },
      { title: 'Remaining', width: 103, align: 'right' },
    ], summary.categoryBreakdown.map((row) => [
      row.label,
      formatMoney(row.budgetMinor, currency),
      formatMoney(row.actualMinor, currency),
      formatMoney(row.remainingMinor, currency),
    ]));
  }

  // Income
  sectionTitle(writer, 'INCOME', `${summary.income.length} entr${summary.income.length === 1 ? 'y' : 'ies'}`);
  drawTable(writer, [
    { title: 'SI', width: 26, align: 'center' },
    { title: 'Member / source', width: 280 },
    { title: 'Mode', width: 70 },
    { title: 'Amount', width: 147, align: 'right' },
  ], summary.income.map((tx, index) => [
    String(index + 1),
    memberNameFor(tx),
    tx.payment_mode === 'card' ? 'Card' : 'Cash',
    formatMoney(tx.total_amount_minor, currency),
  ]), { emptyText: 'No income entries' });

  // Expense
  sectionTitle(writer, 'EXPENSE', `${summary.expense.length} entr${summary.expense.length === 1 ? 'y' : 'ies'}`);
  drawTable(writer, [
    { title: 'SI', width: 26, align: 'center' },
    { title: 'Item', width: 235 },
    { title: 'Unit', width: 84, align: 'right' },
    { title: 'Qty', width: 34, align: 'center' },
    { title: 'Total', width: 92, align: 'right' },
    { title: 'Mode', width: 52 },
  ], summary.expense.map((tx, index) => [
    String(index + 1),
    tx.title || 'Expense',
    formatMoney(tx.unit_amount_minor, currency),
    String(tx.quantity || 1),
    formatMoney(tx.total_amount_minor, currency),
    tx.payment_mode === 'card' ? 'Card' : 'Cash',
  ]), { emptyText: 'No expense entries' });

  // Settlement
  sectionTitle(writer, 'MEMBER SETTLEMENT', `Standard fee: ${formatMoney(summary.standardFeeMinor, currency)}`);
  drawTable(writer, [
    { title: 'Member', width: 200 },
    { title: 'Paid', width: 100, align: 'right' },
    { title: 'Result', width: 120, align: 'right' },
    { title: 'Status', width: 103, align: 'right' },
  ], summary.settlements.map((row) => {
    const diff = Number(row.balanceMinor || 0);
    const status = diff > 0 ? 'Refund due' : diff < 0 ? 'Due' : 'Settled';
    const result = diff === 0 ? formatMoney(0, currency) : `${diff > 0 ? '+' : '-'}${formatMoney(Math.abs(diff), currency)}`;
    return [row.displayName || 'Member', formatMoney(row.paidMinor, currency), result, status];
  }), { emptyText: 'No members' });

  writer.y -= 10;
  writer.ensure(42);
  writer.rect(MARGIN, writer.y - 36, CONTENT_W, 36, { fill: STRIPE, stroke: BORDER });
  writer.text('Summary', MARGIN + 8, writer.y - 12, { size: 7.5, bold: true, color: TEAL });
  writer.text(
    `Net remaining ${formatMoney(summary.netRemainingMinor, currency)}  ·  Per-person remaining ${formatMoney(summary.perPersonRemainingStandardMinor, currency)}`,
    MARGIN + 8,
    writer.y - 25,
    { size: 8.5, bold: true, color: INK },
  );
  writer.y -= 46;

  if (trip.report_footer_note) {
    writer.paragraph(trip.report_footer_note, { size: 8, color: MUTED, lineHeight: 11 });
  }

  return writer.finish(`WalletTrip report - ${ascii(trip.name || 'WalletTrip')}`);
}

export function buildTripReportPdf(data) {
  return buildPdfBytes(data);
}

export function buildTripReportPdfBase64(data) {
  const bytes = buildPdfBytes(data);
  return {
    base64: toBase64(bytes),
    filename: safeFilename(data.trip || {}),
    size: bytes.length,
  };
}
