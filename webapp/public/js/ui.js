/**
 * Small shared helpers: icons, money/date formatting, toasts and sheets.
 */

import { getSettings, getActiveUserId } from './db-offline.js';
import { t, currentLanguage, numberLocale, dateLocale, normalizeDigits, localizeDigits } from './i18n.js';

export const CURRENCIES = [
  // South Asia
  { code: 'BDT', symbol: '৳', label: 'Bangladeshi Taka', locale: 'en-BD', decimals: 2 },
  { code: 'INR', symbol: '₹', label: 'Indian Rupee', locale: 'en-IN', decimals: 2 },
  { code: 'PKR', symbol: 'Rs', label: 'Pakistani Rupee', locale: 'en-PK', decimals: 2 },
  { code: 'LKR', symbol: 'Rs', label: 'Sri Lankan Rupee', locale: 'si-LK', decimals: 2 },
  { code: 'NPR', symbol: 'रू', label: 'Nepalese Rupee', locale: 'ne-NP', decimals: 2 },
  { code: 'BTN', symbol: 'Nu.', label: 'Bhutanese Ngultrum', locale: 'dz-BT', decimals: 2 },
  { code: 'MVR', symbol: 'Rf', label: 'Maldivian Rufiyaa', locale: 'dv-MV', decimals: 2 },
  { code: 'AFN', symbol: '؋', label: 'Afghan Afghani', locale: 'fa-AF', decimals: 2 },
  // East Asia
  { code: 'CNY', symbol: '¥', label: 'Chinese Yuan', locale: 'zh-CN', decimals: 2 },
  { code: 'JPY', symbol: '¥', label: 'Japanese Yen', locale: 'ja-JP', decimals: 0 },
  { code: 'KRW', symbol: '₩', label: 'South Korean Won', locale: 'ko-KR', decimals: 0 },
  { code: 'KPW', symbol: '₩', label: 'North Korean Won', locale: 'ko-KP', decimals: 2 },
  { code: 'HKD', symbol: 'HK$', label: 'Hong Kong Dollar', locale: 'zh-HK', decimals: 2 },
  { code: 'TWD', symbol: 'NT$', label: 'New Taiwan Dollar', locale: 'zh-TW', decimals: 2 },
  { code: 'MNT', symbol: '₮', label: 'Mongolian Tugrik', locale: 'mn-MN', decimals: 2 },
  // Southeast Asia
  { code: 'IDR', symbol: 'Rp', label: 'Indonesian Rupiah', locale: 'id-ID', decimals: 0 },
  { code: 'PHP', symbol: '₱', label: 'Philippine Peso', locale: 'en-PH', decimals: 2 },
  { code: 'SGD', symbol: 'S$', label: 'Singapore Dollar', locale: 'en-SG', decimals: 2 },
  { code: 'MYR', symbol: 'RM', label: 'Malaysian Ringgit', locale: 'ms-MY', decimals: 2 },
  { code: 'THB', symbol: '฿', label: 'Thai Baht', locale: 'th-TH', decimals: 2 },
  { code: 'VND', symbol: '₫', label: 'Vietnamese Dong', locale: 'vi-VN', decimals: 0 },
  { code: 'KHR', symbol: '៛', label: 'Cambodian Riel', locale: 'km-KH', decimals: 2 },
  { code: 'LAK', symbol: '₭', label: 'Lao Kip', locale: 'lo-LA', decimals: 2 },
  { code: 'MMK', symbol: 'K', label: 'Myanmar Kyat', locale: 'my-MM', decimals: 2 },
  { code: 'BND', symbol: 'B$', label: 'Brunei Dollar', locale: 'ms-BN', decimals: 2 },
  // Central Asia
  { code: 'KZT', symbol: '₸', label: 'Kazakhstani Tenge', locale: 'kk-KZ', decimals: 2 },
  { code: 'KGS', symbol: 'сом', label: 'Kyrgyzstani Som', locale: 'ky-KG', decimals: 2 },
  { code: 'TJS', symbol: 'SM', label: 'Tajikistani Somoni', locale: 'tg-TJ', decimals: 2 },
  { code: 'TMT', symbol: 'm', label: 'Turkmenistani Manat', locale: 'tk-TM', decimals: 2 },
  { code: 'UZS', symbol: "so'm", label: 'Uzbekistani Sum', locale: 'uz-UZ', decimals: 2 },
  // West Asia / Middle East
  { code: 'AED', symbol: 'د.إ', label: 'UAE Dirham', locale: 'ar-AE', decimals: 2 },
  { code: 'SAR', symbol: 'SR', label: 'Saudi Riyal', locale: 'ar-SA', decimals: 2 },
  { code: 'QAR', symbol: 'QR', label: 'Qatari Riyal', locale: 'ar-QA', decimals: 2 },
  { code: 'KWD', symbol: 'KD', label: 'Kuwaiti Dinar', locale: 'ar-KW', decimals: 3 },
  { code: 'BHD', symbol: 'BD', label: 'Bahraini Dinar', locale: 'ar-BH', decimals: 3 },
  { code: 'OMR', symbol: 'RO', label: 'Omani Rial', locale: 'ar-OM', decimals: 3 },
  { code: 'JOD', symbol: 'JD', label: 'Jordanian Dinar', locale: 'ar-JO', decimals: 3 },
  { code: 'ILS', symbol: '₪', label: 'Israeli New Shekel', locale: 'he-IL', decimals: 2 },
  { code: 'LBP', symbol: 'ل.ل', label: 'Lebanese Pound', locale: 'ar-LB', decimals: 2 },
  { code: 'SYP', symbol: '£S', label: 'Syrian Pound', locale: 'ar-SY', decimals: 2 },
  { code: 'IQD', symbol: 'ع.د', label: 'Iraqi Dinar', locale: 'ar-IQ', decimals: 3 },
  { code: 'IRR', symbol: '﷼', label: 'Iranian Rial', locale: 'fa-IR', decimals: 2 },
  { code: 'YER', symbol: '﷼', label: 'Yemeni Rial', locale: 'ar-YE', decimals: 2 },
  { code: 'TRY', symbol: '₺', label: 'Turkish Lira', locale: 'tr-TR', decimals: 2 },
  { code: 'AZN', symbol: '₼', label: 'Azerbaijani Manat', locale: 'az-AZ', decimals: 2 },
  { code: 'AMD', symbol: '֏', label: 'Armenian Dram', locale: 'hy-AM', decimals: 2 },
  { code: 'GEL', symbol: '₾', label: 'Georgian Lari', locale: 'ka-GE', decimals: 2 },
  { code: 'RUB', symbol: '₽', label: 'Russian Ruble', locale: 'ru-RU', decimals: 2 },
  // Other regions already in the list
  { code: 'USD', symbol: '$', label: 'US Dollar', locale: 'en-US', decimals: 2 },
  { code: 'EUR', symbol: '€', label: 'Euro', locale: 'de-DE', decimals: 2 },
  { code: 'GBP', symbol: '£', label: 'British Pound', locale: 'en-GB', decimals: 2 },
  { code: 'NGN', symbol: '₦', label: 'Nigerian Naira', locale: 'en-NG', decimals: 2 },
  { code: 'BRL', symbol: 'R$', label: 'Brazilian Real', locale: 'pt-BR', decimals: 2 },
  { code: 'AUD', symbol: 'A$', label: 'Australian Dollar', locale: 'en-AU', decimals: 2 },
  { code: 'CAD', symbol: 'C$', label: 'Canadian Dollar', locale: 'en-CA', decimals: 2 },
];

export function currencyInfo(code) {
  return CURRENCIES.find((c) => c.code === code) || CURRENCIES[0];
}

/** Localized currency name, e.g. "US Dollar" or "মার্কিন ডলার". */
export function currencyName(code) {
  const info = currencyInfo(code);
  const key = `currencies.${info.code}`;
  const name = t(key);
  return name === key ? info.label : name;
}

/** Wallet card format, e.g. "BDT 2950.00৳" or "USD 244.00$". */
export function fmtWalletMoney(minor, currency = null) {
  const settings = getSettings();
  const info = currencyInfo(currency || settings.currency);
  const value = (Number(minor) || 0) / 10 ** info.decimals;
  const sign = value < 0 ? '-' : '';
  const body = Math.abs(value).toFixed(info.decimals);
  return `${sign}${info.code} ${localizeDigits(body)}${info.symbol}`;
}

/** minor units (cents) -> display string. `currency` overrides the base currency. */
export function fmtMoney(minor, { compact = false, currency = null, decimals = null } = {}) {
  const settings = getSettings();
  const info = currencyInfo(currency || settings.currency);
  const value = (Number(minor) || 0) / 10 ** info.decimals;
  const digits = decimals === null ? (compact ? 0 : info.decimals) : Math.max(0, Math.min(6, Number(decimals) || 0));
  if (currentLanguage() === 'bn') {
    // Bangla digits, and the symbol of the chosen currency in front.
    const sign = value < 0 ? '-' : '';
    const body = new Intl.NumberFormat(numberLocale(), {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      notation: compact ? 'compact' : 'standard',
    }).format(Math.abs(value));
    return `${sign}${info.symbol}${localizeDigits(body)}`;
  }
  try {
    return new Intl.NumberFormat(currency ? info.locale : (settings.locale || info.locale), {
      style: 'currency',
      currency: info.code,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      notation: compact ? 'compact' : 'standard',
    }).format(value);
  } catch {
    return `${info.symbol}${value.toFixed(digits)}`;
  }
}

/** minor units (cents) -> short string with the symbol only, e.g. "৳451.60" */
export function fmtMoneyShort(minor, currency = null) {
  const settings = getSettings();
  const info = currencyInfo(currency || settings.currency);
  const value = (Number(minor) || 0) / 10 ** info.decimals;
  let body;
  try {
    body = new Intl.NumberFormat(numberLocale(settings.locale || info.locale), {
      minimumFractionDigits: info.decimals,
      maximumFractionDigits: info.decimals,
    }).format(value);
  } catch {
    body = value.toFixed(info.decimals);
  }
  return `${info.symbol}${localizeDigits(body)}`;
}

export function currencySymbol(currency = null) {
  return currencyInfo(currency || getSettings().currency).symbol;
}

/** Effective currency of a wallet. Only bank and card wallets can hold another currency. */
export function walletCurrency(wallet) {
  const base = getSettings().currency;
  if (wallet && (wallet.type === 'bank' || wallet.type === 'card') && wallet.currency) {
    return wallet.currency;
  }
  return base;
}

/** "12.34" | "$12.34" -> minor units integer */
export function parseAmountToMinor(text, currency = null) {
  const info = currencyInfo(currency || getSettings().currency);
  const cleaned = normalizeDigits(text)
    .replace(/[^\d.,-]/g, '')
    .replace(/,/g, '.');
  // Keep only the last decimal separator: "1.234.56" -> "1234.56"
  const parts = cleaned.split('.');
  const normalised = parts.length > 2
    ? `${parts.slice(0, -1).join('')}.${parts.pop()}`
    : cleaned;
  const value = Number(normalised);
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10 ** info.decimals);
}

export function fmtDate(ms, style = 'short') {
  const settings = getSettings();
  const date = new Date(Number(ms) || Date.now());
  try {
    return localizeDigits(new Intl.DateTimeFormat(dateLocale(settings.locale), {
      day: '2-digit', month: style === 'long' ? 'long' : 'short',
      year: style === 'long' ? 'numeric' : undefined,
    }).format(date));
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function fmtDayLabel(ms) {
  const date = new Date(Number(ms) || Date.now());
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, today)) return t('common.today');
  if (sameDay(date, yesterday)) return t('common.yesterday');
  return fmtDate(ms, 'short');
}

export function monthBounds(year, month) {
  const start = new Date(year, month - 1, 1, 0, 0, 0, 0).getTime();
  const end = new Date(year, month, 0, 23, 59, 59, 999).getTime();
  return { start, end };
}

export function currentMonth() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

export function shiftMonth({ year, month }, delta) {
  const date = new Date(year, month - 1 + delta, 1);
  return { year: date.getFullYear(), month: date.getMonth() + 1 };
}

export function monthKey(ms) {
  const d = new Date(Number(ms));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function sumBy(rows, pick) {
  return rows.reduce((total, row) => total + (Number(pick(row)) || 0), 0);
}

export function spinner() {
  return '<span class="spinner" aria-hidden="true"></span>';
}

/** Toggle a button's busy state: keeps its label and width stable. */
export function setBusy(button, busy, label = t('common.saving')) {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.innerHTML;
    button.setAttribute('aria-busy', 'true');
    button.disabled = true;
    button.innerHTML = `${spinner()}<span>${escapeHtml(label)}</span>`;
  } else {
    button.removeAttribute('aria-busy');
    button.disabled = false;
    if (button.dataset.label) button.innerHTML = button.dataset.label;
    delete button.dataset.label;
  }
}

export function skeletonList(rows = 3) {
  return `<div class="card skeleton-card" aria-hidden="true">
    ${Array.from({ length: rows }, () => `<div class="skeleton-row">
      <div class="skeleton" style="width:40px;height:40px;border-radius:12px"></div>
      <div style="flex:1;display:grid;gap:6px">
        <div class="skeleton sk-line" style="width:52%"></div>
        <div class="skeleton sk-line" style="width:32%;height:9px"></div>
      </div>
      <div class="skeleton sk-line" style="width:56px"></div>
    </div>`).join('')}
  </div>`;
}

/** Donut chart from [{label, value, color}]. Pure SVG, no library. */
export function donutChart(segments, { centerLabel = t('common.spent'), centerValue = '' } = {}) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const arcs = segments.filter((s) => s.value > 0).map((s) => {
    const length = (Math.max(0, s.value) / total) * circumference;
    const arc = `<circle cx="60" cy="60" r="${radius}" fill="none" stroke="${s.color}"
      stroke-width="16" stroke-dasharray="${length} ${circumference - length}"
      stroke-dashoffset="${-offset}" />`;
    offset += length;
    return arc;
  }).join('');
  return `<svg class="donut" viewBox="0 0 120 120" role="img" aria-label="${escapeHtml(t('common.spendingSplit'))}">
    <circle cx="60" cy="60" r="${radius}" fill="none" stroke="var(--surface-muted)" stroke-width="16" />
    <g transform="rotate(-90 60 60)">${total > 0 ? arcs : ''}</g>
    <text class="donut-center-value" x="60" y="58" text-anchor="middle">${escapeHtml(centerValue)}</text>
    <text class="donut-center-label" x="60" y="74" text-anchor="middle">${escapeHtml(centerLabel)}</text>
  </svg>`;
}

/**
 * Progress ring markup. `ratio` is 0..1. animate.js animates the arc from
 * data-ring-length to data-ring-fill.
 */
export function progressRing(ratio, { size = 210, stroke = 24, color = 'currentColor', track = 'var(--surface-muted)', label = '', extra = '' } = {}) {
  const r = (100 - stroke / 2);
  const circumference = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  const filled = clamped * circumference;
  return `<div class="ring" style="width:${size}px;height:${size}px">
    <svg class="ring-svg" viewBox="0 0 200 200" aria-hidden="true">
      <circle cx="100" cy="100" r="${r}" fill="none" stroke="${track}" stroke-width="${stroke}" />
      <circle class="ring-progress" cx="100" cy="100" r="${r}" fill="none" stroke="${color}"
        stroke-width="${stroke}" stroke-linecap="round"
        stroke-dasharray="${circumference}" stroke-dashoffset="${circumference}"
        data-ring-length="${circumference}" data-ring-fill="${clamped}"
        transform="rotate(-90 100 100)" />
    </svg>
    <div class="ring-center">${label}${extra}</div>
  </div>`;
}

export function fmtMonth(year, month) {
  const date = new Date(year, month - 1, 1);
  try {
    return localizeDigits(new Intl.DateTimeFormat(dateLocale(getSettings().locale), { month: 'long', year: 'numeric' }).format(date));
  } catch {
    return `${year}-${String(month).padStart(2, '0')}`;
  }
}

export function todayInputValue(ms) {
  const d = ms ? new Date(Number(ms)) : new Date();
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 10);
}

export function inputValueToMs(value, keepTimeFrom) {
  const [y, m, d] = String(value || '').split('-').map(Number);
  const base = keepTimeFrom ? new Date(Number(keepTimeFrom)) : new Date();
  const date = new Date(y || base.getFullYear(), (m || 1) - 1, d || 1,
    base.getHours(), base.getMinutes(), 0, 0);
  return date.getTime();
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* --------------------------- Online status dot ---------------------------- */

/**
 * The active account is online while this device has a network connection.
 * This is the same online check as the topbar sync chip.
 */
export function isAccountActive(account) {
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  return online && Boolean(account?.token) && Boolean(account?.id) && getActiveUserId() === account.id;
}

/** Green dot when online, gray dot when offline. Always rendered on profile photos. */
export function presenceDot(active, onlineLabel = 'Active now', offlineLabel = 'Offline', userId = '') {
  const label = active ? onlineLabel : offlineLabel;
  return `<span class="active-dot ${active ? 'is-online' : 'is-offline'}" data-presence-user="${escapeHtml(userId)}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"></span>`;
}

/* ------------------------------- Icons ---------------------------------- */

const ICON_PATHS = {
  ledger: '<path d="M4 17V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10"/><path d="M4 10h16"/><path d="M8 14.5h3"/>',
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
  activity: '<path d="M3 6h13"/><path d="M3 12h9"/><path d="M3 18h13"/><circle cx="19" cy="12" r="2"/><circle cx="16" cy="6" r="2"/>',
  budget: '<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M14 3.5A9 9 0 0 1 20.5 10H14z"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H1a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 2.6 7a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 7 2.6h.1A1.7 1.7 0 0 0 8.2 1V1a2 2 0 1 1 4 0v.1A1.7 1.7 0 0 0 15 2.6a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.6 1.1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1.1z"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
  check: '<path d="M4 12.5 9 17.5 20 6.5"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l1 13h9l1-13"/>',
  edit: '<path d="M4 20h4L20 8l-4-4L4 16z"/>',
  arrowLeft: '<path d="M15 5 8 12l7 7"/>',
  eye: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 6.2A9.6 9.6 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.2 3.9"/><path d="M6.3 6.4C3.6 8.2 2 12 2 12s3.6 6 10 6c1.7 0 3.2-.4 4.5-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  arrowRight: '<path d="M9 5l7 7-7 7"/>',
  arrowDown: '<path d="M12 5v14"/><path d="M6 13l6 6 6-6"/>',
  arrowUp: '<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>',
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6"/><path d="M9 12h6"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17"/><path d="M8 3v4"/><path d="M16 3v4"/>',
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9z"/><path d="M10 19.5a2.2 2.2 0 0 0 4 0"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v9"/><path d="M14.5 9.5c-.6-.8-1.5-1.2-2.5-1.2-1.4 0-2.5.7-2.5 1.8 0 1.2 1.2 1.6 2.5 1.9 1.3.3 2.5.7 2.5 1.9 0 1.1-1.1 1.8-2.5 1.8-1 0-1.9-.4-2.5-1.2"/>',
  gift: '<rect x="3.5" y="8" width="17" height="12" rx="2"/><path d="M3.5 12.5h17"/><path d="M12 8v12"/><path d="M12 8C10 4.5 6 4 6 6.5 6 8 9 8 12 8z"/><path d="M12 8c2-3.5 6-4 6-1.5 0 1.5-3 1.5-6 1.5z"/>',
  briefcase: '<rect x="3" y="7.5" width="18" height="12" rx="2"/><path d="M9 7.5V5h6v2.5"/><path d="M3 12.5h18"/>',
  cutlery: '<path d="M7 3v7a2 2 0 0 0 2 2v9"/><path d="M5 3v4"/><path d="M9 3v4"/><path d="M17 3c-1.5 0-2.5 2-2.5 5s1 4 2.5 4v9"/>',
  basket: '<path d="M3 9h18l-2 10H5z"/><path d="M8 9l2-5"/><path d="M16 9l-2-5"/>',
  bolt: '<path d="M13.5 3 6 13.5h5l-1.5 7.5L17 10.5h-5z"/>',
  bus: '<rect x="4" y="4" width="16" height="12" rx="2"/><path d="M4 10h16"/><circle cx="8" cy="19" r="1.6"/><circle cx="16" cy="19" r="1.6"/>',
  book: '<path d="M5 4.5h9a3 3 0 0 1 3 3V21H8a3 3 0 0 1-3-3z"/><path d="M17 4.5h2v16.5h-2"/>',
  gamepad: '<rect x="2.5" y="7.5" width="19" height="10" rx="5"/><path d="M8 10.5v4"/><path d="M6 12.5h4"/><circle cx="16.5" cy="11.5" r="1"/><circle cx="18.5" cy="13.5" r="1"/>',
  heart: '<path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.6-7 9-7 9z"/>',
  bag: '<path d="M5 8h14l-1 13H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
  piggy: '<path d="M4 13a6 6 0 0 1 6-6h5a5 5 0 0 1 5 5v2a4 4 0 0 1-4 4h-1v2h-3v-2H9v2H6v-3a6 6 0 0 1-2-4z"/><circle cx="16" cy="11" r="1"/><path d="M9 7V5h4v2"/>',
  tag: '<path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8" cy="8" r="1.2"/>',
  flag: '<path d="M5 21V4"/><path d="M5 5h11l-2 4 2 4H5"/>',
  chart: '<path d="M4 20V4"/><path d="M4 20h16"/><path d="M8 17v-5"/><path d="M12.5 17V8"/><path d="M17 17v-7"/>',
  wifiOff: '<path d="M2 3l20 18"/><path d="M8.5 15.5a5 5 0 0 1 6 0"/><path d="M5 12a10 10 0 0 1 4-2.4"/><path d="M14.5 9.6A10 10 0 0 1 19 12"/><circle cx="12" cy="19" r="1"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5"/>',
  download: '<path d="M12 4v11"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>',
  upload: '<path d="M12 16V5"/><path d="M7 10l5-5 5 5"/><path d="M4 20h16"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M4 13 6 5h12l2 8v6H4z"/>',
  wallet: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18"/><path d="M16 14.5h2"/>',
  cash: '<rect x="2.5" y="6.5" width="19" height="11" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01"/><path d="M18 12h.01"/>',
  bank: '<path d="M3 9.5 12 4l9 5.5"/><path d="M5.5 9.8V17"/><path d="M10 9.8V17"/><path d="M14 9.8V17"/><path d="M18.5 9.8V17"/><path d="M3 17.5h18"/><path d="M2.5 20.5h19"/>',
  card: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19"/><path d="M6 14.5h4"/>',
  bkash: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 5.2h3"/><circle cx="12" cy="13" r="3"/><path d="M12 11.5v3"/>',
  nagad: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 5.2h3"/><path d="M9.5 10.5h5"/><path d="M12 10.5v5"/><path d="M10 13.5h4"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  filter: '<path d="M3 6h18"/><path d="M6 12h12"/><path d="M10 18h4"/>',
  sparkles: '<path d="M12 3.5 13.6 9l5.4 1.6L13.6 12 12 17.5 10.4 12 5 10.6 10.4 9z"/><path d="M19 16.5l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
  alert: '<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4"/><path d="M12 17h.01"/>',
  cloud: '<path d="M7 18h9.5a3.5 3.5 0 0 0 .3-7A5.5 5.5 0 0 0 6.4 9.6 4.2 4.2 0 0 0 7 18z"/>',
  cloudOff: '<path d="M3 3l18 18"/><path d="M8.2 5.6A5.5 5.5 0 0 1 17 10.9a3.5 3.5 0 0 1 1.6 6.1"/><path d="M6.4 9.6A4.2 4.2 0 0 0 7 18h9"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  chevronRight: '<path d="m9 5 7 7-7 7"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  walletArrow: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18"/><path d="M15 15h3"/>',
  file: '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/>',
  repeat: '<path d="M4 9V7a3 3 0 0 1 3-3h9"/><path d="m13 1.5 3 2.5-3 2.5"/><path d="M20 15v2a3 3 0 0 1-3 3H8"/><path d="m11 22.5-3-2.5 3-2.5"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2"/><path d="M12 19.5v2"/><path d="M2.5 12h2"/><path d="M19.5 12h2"/><path d="m5.2 5.2 1.4 1.4"/><path d="m17.4 17.4 1.4 1.4"/><path d="m18.8 5.2-1.4 1.4"/><path d="m6.6 17.4-1.4 1.4"/>',
  chevronLeft: '<path d="m15 5-7 7 7 7"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.3-6.4 3.8-9z"/>',
  mobile: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 5h3"/><circle cx="12" cy="18" r=".6"/>',
  subscription: '<path d="M20 12a8 8 0 0 1-13.7 5.6"/><path d="M4 12a8 8 0 0 1 13.7-5.6"/><path d="M17.7 2.5v4h-4"/><path d="M6.3 21.5v-4h4"/>',
  wifi: '<path d="M3.5 9.5a13 13 0 0 1 17 0"/><path d="M6.5 12.8a8.5 8.5 0 0 1 11 0"/><path d="M9.5 16a4 4 0 0 1 5 0"/><circle cx="12" cy="19" r=".8"/>',
  coffee: '<path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 9.5h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M7 3.5v2"/><path d="M11 3.5v2"/>',
  car: '<path d="M4 16V12l2-5h12l2 5v4z"/><path d="M4 12h16"/><path d="M6.5 16v2.5"/><path d="M17.5 16v2.5"/><circle cx="7.5" cy="18.5" r="1.3"/><circle cx="16.5" cy="18.5" r="1.3"/>',
  movie: '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9h18"/><path d="M8 5l-2 4"/><path d="M13 5l-2 4"/><path d="M18 5l-2 4"/><path d="m10.5 12.5 4 2.2-4 2.2z"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  shirt: '<path d="M8 4 4 6.5l2 4 2-1V20h8v-10.5l2 1 2-4L16 4a4 4 0 0 1-8 0z"/>',
  fuel: '<rect x="4" y="4" width="10" height="16" rx="1.5"/><path d="M4 9h10"/><path d="M14 8h3l3 3v7a1.5 1.5 0 0 1-3 0v-4h-3"/>',
  plane: '<path d="M21 15.5 13.5 11V5.5a1.5 1.5 0 0 0-3 0V11L3 15.5v2l7.5-2.2V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13.5 19v-3.7L21 17.5z"/>',
  health: '<path d="M10.5 3.5a5 5 0 0 1 7 7l-7 7a5 5 0 0 1-7-7z"/><path d="M7 7l7 7"/>',
  water: '<path d="M12 3.5c3 4 6 7 6 10.3a6 6 0 0 1-12 0C6 10.5 9 7.5 12 3.5z"/>',
  pets: '<circle cx="7" cy="9" r="1.8"/><circle cx="12" cy="6" r="1.8"/><circle cx="17" cy="9" r="1.8"/><path d="M8 16c0-2.5 1.8-4 4-4s4 1.5 4 4c0 2-1.5 3-4 3s-4-1-4-3z"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 20a5 5 0 0 1 5.5-5"/>',
  family: '<circle cx="7" cy="7" r="2.3"/><path d="M2.5 18a4.5 4.5 0 0 1 9 0"/><circle cx="17" cy="8" r="2.1"/><path d="M13.7 18a3.3 3.3 0 0 1 7 0"/><circle cx="12" cy="13.2" r="1.9"/><path d="M9 21a3 3 0 0 1 6 0"/>',
  message: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8"/><path d="M8 12h5"/>',
  send: '<path d="M21 3 10 14"/><path d="M21 3 14.5 21l-4.5-7-7-4.5z"/>',
  mapPin: '<path d="M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
};

/** Wallet kinds shown in Settings. Order is the order of the picker. */
export const WALLET_TYPES = [
  { id: 'cash', label: 'Cash', color: '#0f6f5c', logo: '/img/wallet-cash.png', art: true },
  { id: 'bank', label: 'Bank', color: '#1f5fa8', logo: '/img/wallet-bank.png', art: true },
  { id: 'card', label: 'Card', color: '#4b4fa8', logo: '/img/wallet-card.png', art: true },
  { id: 'savings', label: 'Savings', color: '#a8620f', logo: '/img/wallet-savings.png', art: true },
  { id: 'bkash', label: 'bKash', color: '#e2136e', logo: '/img/wallet-bkash.png' },
  { id: 'nagad', label: 'Nagad', color: '#ee7623', logo: '/img/wallet-nagad.png' },
];

export function walletTypeMeta(type) {
  return WALLET_TYPES.find((item) => item.id === type) || WALLET_TYPES[0];
}

/** Wallet type image. Every type has its own file in /img/wallet-*.png. */
export function walletBadge(type, size = 20) {
  const meta = walletTypeMeta(type);
  return `<img class="wallet-logo" src="${meta.logo}" width="${size}" height="${size}" alt="" decoding="async" draggable="false" />`;
}

export function walletTypeLabel(type) {
  return t(`walletTypes.${walletTypeMeta(type).id}`);
}

export function icon(name, size = 20) {
  if (name === 'train') {
    return `<i class="fa-graphite fa-thin fa-train" aria-hidden="true" style="font-size:${size}px"></i>`;
  }
  const path = ICON_PATHS[name] || ICON_PATHS.tag;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

export function avatar(category, fallbackName = '') {
  if (!category) {
    return `<span class="avatar">${escapeHtml(fallbackName.slice(0, 1).toUpperCase() || '?')}</span>`;
  }
  return `<span class="avatar" style="background:${category.color_hex}22;color:${category.color_hex}">
    ${icon(category.icon_key)}</span>`;
}

/* ------------------------------ Toasts ---------------------------------- */

export function toast(message, type = 'info') {
  let stack = document.querySelector('.toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'toast-stack';
    stack.setAttribute('role', 'status');
    stack.setAttribute('aria-live', 'polite');
    document.body.append(stack);
  }
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' error' : ''}`;
  el.textContent = message;
  stack.append(el);
  setTimeout(() => el.remove(), 3200);
}

/* ------------------------------ Sheets ---------------------------------- */

let openSheetClose = null;

export function closeSheet() {
  if (!openSheetClose) return;
  const close = openSheetClose;
  openSheetClose = null;
  close();
}

/**
 * Open a bottom sheet. Returns a promise that resolves when it closes.
 * `render(close)` returns the sheet HTML; `mount(sheetEl, close)` wires events.
 */
export function openSheet({ title, render, mount, dismissible = true, fullscreen = false, className = '', backdropClassName = '' }) {
  closeSheet();
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = `${fullscreen ? 'sheet-backdrop is-fullscreen' : 'sheet-backdrop'}${backdropClassName ? ` ${backdropClassName}` : ''}`;
    const sheet = document.createElement('div');
    sheet.className = `sheet ${className}`.trim();
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', title);
    backdrop.append(sheet);
    document.body.append(backdrop);

    const previousFocus = document.activeElement;
    document.body.style.overflow = 'hidden';

    const close = () => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      openSheetClose = null;
      if (previousFocus && previousFocus.focus) previousFocus.focus({ preventScroll: true });
      resolve();
    };
    openSheetClose = close;

    const onKey = (event) => {
      if (event.key === 'Escape' && dismissible) {
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = sheet.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    if (dismissible) {
      backdrop.addEventListener('click', (event) => {
        if (event.target === backdrop) close();
      });
    }

    sheet.innerHTML = render(close);
    mount?.(sheet, close);
    if (dismissible && !fullscreen) sheetDrag(sheet, backdrop, close);
    // Do not focus a text field on open: on a phone that opens the keyboard at
    // once. The user taps the field when they want to type. Keyboard users still
    // get focus on the first control.
    const touchFirst = window.matchMedia?.('(pointer: coarse)').matches;
    const firstField = sheet.querySelector('input:not([type="file"]):not([type="hidden"]), select, textarea');
    if (touchFirst) sheet.querySelector('button')?.focus({ preventScroll: true });
    else (firstField || sheet.querySelector('button'))?.focus({ preventScroll: true });
  });
}

/**
 * Pull the sheet down with a finger to close it, the way a phone app works.
 * A short pull snaps back. A long pull fades the sheet out and closes it.
 */
function sheetDrag(sheet, backdrop, close) {
  let startY = 0;
  let startX = 0;
  let distance = 0;
  let dragging = false;
  let active = false;

  const reset = () => {
    active = false;
    dragging = false;
    distance = 0;
    sheet.classList.remove('is-dragging');
    sheet.style.transform = '';
    backdrop.style.opacity = '';
  };

  sheet.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse') return;
    if (sheet.scrollTop > 0) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, select, .keypad, canvas')) return;
    active = true;
    startY = event.clientY;
    startX = event.clientX;
  }, { passive: true });

  sheet.addEventListener('pointermove', (event) => {
    if (!active) return;
    const dy = event.clientY - startY;
    const dx = Math.abs(event.clientX - startX);
    if (dy <= 4 || dy < dx) return;
    dragging = true;
    distance = dy;
    sheet.classList.add('is-dragging');
    sheet.style.transform = `translateY(${dy}px)`;
    backdrop.style.opacity = String(Math.max(0.3, 1 - dy / 460));
  }, { passive: true });

  const finish = () => {
    if (!active) return;
    if (!dragging) { reset(); return; }
    if (distance > 96) {
      sheet.style.transform = 'translateY(110%)';
      backdrop.style.opacity = '0';
      window.setTimeout(close, 190);
      active = false;
      dragging = false;
      return;
    }
    reset();
  };

  sheet.addEventListener('pointerup', finish, { passive: true });
  sheet.addEventListener('pointercancel', finish, { passive: true });
}

/* ----------------------------- custom dropdowns -------------------------- */

let selectMenuEl = null;
let openSelect = null;

function closeSelectMenu({ restoreFocus = false } = {}) {
  if (!openSelect) return;
  const { trigger, menu } = openSelect;
  menu.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  openSelect = null;
  if (restoreFocus) trigger.focus();
}

function ensureSelectMenu() {
  if (selectMenuEl) return selectMenuEl;
  selectMenuEl = document.createElement('div');
  selectMenuEl.className = 'cselect-menu';
  selectMenuEl.setAttribute('role', 'listbox');
  selectMenuEl.hidden = true;
  document.body.appendChild(selectMenuEl);
  return selectMenuEl;
}

function positionSelectMenu(trigger, menu) {
  menu.style.minWidth = `${Math.round(trigger.getBoundingClientRect().width)}px`;
  menu.style.maxWidth = `${Math.max(220, window.innerWidth - 16)}px`;
  const rect = trigger.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom - 8;
  const spaceAbove = rect.top - 8;
  const placeAbove = spaceBelow < Math.min(menuRect.height, 260) && spaceAbove > spaceBelow;
  const maxHeight = Math.max(140, Math.min(340, placeAbove ? spaceAbove - 8 : spaceBelow - 8));
  menu.style.maxHeight = `${maxHeight}px`;
  const width = Math.min(menu.offsetWidth, window.innerWidth - 16);
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
  const top = placeAbove
    ? Math.max(8, rect.top - Math.min(menuRect.height, maxHeight) - 6)
    : Math.min(window.innerHeight - 8, rect.bottom + 6);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function openSelectMenu(select, trigger) {
  if (openSelect?.trigger === trigger) {
    closeSelectMenu();
    return;
  }
  closeSelectMenu();
  const options = [...select.options];
  if (!options.length) return;
  const menu = ensureSelectMenu();
  menu.innerHTML = '';
  options.forEach((option, index) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'cselect-option';
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(index === select.selectedIndex));
    item.textContent = option.textContent;
    item.disabled = option.disabled;
    item.addEventListener('click', () => {
      select.value = option.value;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      closeSelectMenu({ restoreFocus: true });
    });
    menu.appendChild(item);
  });
  menu.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  positionSelectMenu(trigger, menu);
  openSelect = { select, trigger, menu };
  const selected = menu.querySelector('[aria-selected="true"]');
  if (selected) {
    menu.scrollTop = Math.max(0, selected.offsetTop - menu.clientHeight / 2 + selected.offsetHeight / 2);
    selected.focus({ preventScroll: true });
  }
}

export function enhanceSelect(select) {
  if (!select || select.dataset.cselect === '1') return;
  select.dataset.cselect = '1';
  const wrapper = document.createElement('div');
  wrapper.className = `cselect${select.classList.contains('select-inline') ? ' cselect-inline' : ''}`;
  select.parentNode.insertBefore(wrapper, select);
  wrapper.appendChild(select);
  select.classList.add('cselect-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'cselect-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const labelEl = document.createElement('span');
  labelEl.className = 'cselect-label';
  const chevronEl = document.createElement('span');
  chevronEl.className = 'cselect-chevron';
  chevronEl.innerHTML = icon('chevronDown', 16);
  trigger.append(labelEl, chevronEl);
  wrapper.appendChild(trigger);
  const sync = () => {
    const option = select.options[select.selectedIndex];
    labelEl.textContent = option ? option.textContent : '';
    trigger.disabled = select.disabled || !select.options.length;
  };
  const aria = select.getAttribute('aria-label')
    || (select.id ? document.querySelector(`label[for="${CSS.escape(select.id)}"]`)?.textContent.trim() : '')
    || '';
  if (aria) trigger.setAttribute('aria-label', aria);
  sync();
  select.addEventListener('change', sync);
  new MutationObserver(sync).observe(select, { childList: true, subtree: true, characterData: true });
  if (select.id) {
    const label = document.querySelector(`label[for="${CSS.escape(select.id)}"]`);
    if (label) {
      label.addEventListener('click', (event) => {
        event.preventDefault();
        trigger.focus();
        trigger.click();
      });
    }
  }
  trigger.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!trigger.disabled) openSelectMenu(select, trigger);
  });
  trigger.addEventListener('keydown', (event) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      openSelectMenu(select, trigger);
    }
  });
}

function scanSelects(root = document) {
  if (root.matches?.('select:not([data-cselect])')) enhanceSelect(root);
  root.querySelectorAll?.('select:not([data-cselect])').forEach(enhanceSelect);
}

let selectObserver = null;

function initCustomSelects() {
  if (typeof document === 'undefined' || selectObserver) return;
  scanSelects(document);
  selectObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        scanSelects(node);
      }
    }
  });
  selectObserver.observe(document.documentElement || document, { childList: true, subtree: true });
  document.addEventListener('pointerdown', (event) => {
    if (!openSelect) return;
    if (openSelect.menu.contains(event.target) || openSelect.trigger.contains(event.target)) return;
    closeSelectMenu();
  }, true);
  document.addEventListener('keydown', (event) => {
    if (!openSelect) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSelectMenu({ restoreFocus: true });
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = [...openSelect.menu.querySelectorAll('.cselect-option:not(:disabled)')];
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement);
      const next = event.key === 'ArrowDown'
        ? (index + 1) % items.length
        : (index - 1 + items.length) % items.length;
      items[next].focus();
    }
  });
  window.addEventListener('scroll', (event) => {
    if (!openSelect) return;
    if (event.target instanceof Node && openSelect.menu.contains(event.target)) return;
    const rect = openSelect.trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      closeSelectMenu();
      return;
    }
    positionSelectMenu(openSelect.trigger, openSelect.menu);
  }, true);
  window.addEventListener('resize', () => closeSelectMenu());
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initCustomSelects, { once: true });
  else initCustomSelects();
}

export function confirmSheet({ title, message, confirmLabel = t('common.confirm'), danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const answer = (value) => {
      if (answered) return;
      answered = true;
      resolve(value);
    };
    openSheet({
      title,
      className: 'is-confirm',
      render: () => `
        <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(title)}</h2></div>
        <p class="sheet-message">${escapeHtml(message)}</p>
        <div class="sheet-actions">
          <button class="btn" data-act="cancel" type="button">${escapeHtml(t('common.cancel'))}</button>
          <button class="btn ${danger ? 'danger' : 'primary'}" data-act="ok" type="button">${escapeHtml(confirmLabel)}</button>
        </div>`,
      mount: (sheet, close) => {
        sheet.querySelector('[data-act="cancel"]').addEventListener('click', () => {
          answer(false);
          close();
        });
        sheet.querySelector('[data-act="ok"]').addEventListener('click', () => {
          answer(true);
          close();
        });
      },
    }).then(() => answer(false));
  });
}
