/**
 * Settings: money defaults, appearance, wallets, categories, recurring bills
 * and local data. Backup runs by itself in the background (see api.js), so
 * there is no server connection to configure here.
 */

import {
  loadAll, walletBalances, defaultWallet, transactionCurrency, isCardWallet, isCardTransaction, totals, walletMap,
} from '../store.js';
import {
  escapeHtml, fmtMoney, fmtWalletMoney, fmtDate, icon, openSheet, closeSheet, toast, setBusy,
  parseAmountToMinor, currencyInfo, currencyName, CURRENCIES, todayInputValue, inputValueToMs,
  WALLET_TYPES, walletBadge, walletTypeLabel, walletTypeMeta, walletCurrency, isAccountActive, presenceDot,
} from '../ui.js';
import {
  getSettings, saveSettings, putRow, softDeleteRow, exportAll, importAll,
  getAll, getActiveAccount, getActiveUserId, getFamilyState, getTripState, putTripLocalRow,
} from '../db-offline.js';
import {
  t, currentLanguage, languageMeta, setLanguage, SUPPORTED_LANGUAGES, localizeDigits,
  translateCategoryName, translateWalletName,
} from '../i18n.js';
import { APP_VERSION } from '../version.js';
import { isNativeApp, runUpdateCheck } from '../updates.js';
import { request, isOnline, markTripNotificationsRead } from '../api.js';
import { processAutomations, nextRecurringOccurrence } from '../automation.js';
import { openMrtSetupSheet } from './mrt-sheets.js';
import { openPremiumSheet } from './family.js';
import { downloadBlobFile, exportHtmlReport } from '../export-utils.js';
import { PERF_OPTIONS, getPerformanceMode, setPerformanceMode } from '../perf.js';
import {
  isMetroWallet, mrtCardType, categoryIconKey, mrtCardNumber, mrtChipId, maskMrtIdentifier,
} from '../mrt.js';
import {
  parseNotificationTimes, currentTimeZone, enableNotifications, disableNotifications,
  generateNotification, notificationErrorKey,
} from '../notifications.js';
import {
  isClipboardTxEnabled, setClipboardTxEnabled, isClipboardAutoReadEnabled,
  setClipboardAutoReadEnabled, isClipboardClearAfterSave, setClipboardClearAfterSave,
  clearSeenClipHashes, isClipboardBridgeAvailable, openManualPasteSms,
} from '../clipboard-tx.js';

const ACCENTS = [
  { id: 'teal', color: '#0f6f5c' },
  { id: 'blue', color: '#1c5fa8' },
  { id: 'clay', color: '#a1502f' },
  { id: 'plum', color: '#6d4a7c' },
  { id: 'rose', color: '#b03a5b' },
  { id: 'amber', color: '#9a6b0f' },
  { id: 'forest', color: '#22734a' },
  { id: 'midnight', color: '#35397f' },
];

/* Theme styles. Each one is a full re-skin from css/skins.css. */
const SKINS = [
  { id: 'classic', thumb: 'linear-gradient(135deg, #00C698 0%, #078A6E 60%, #056B55 100%)' },
  { id: 'liquidglass', thumb: 'url(/img/themes/liquidglass-light-phone.jpg)' },
  { id: 'vertexone', thumb: 'url(/img/themes/vertexone-phone.jpg)' },
];
const SKIN_IDS = new Set(SKINS.map((skin) => skin.id));

function normalizeSkin(skin) {
  return SKIN_IDS.has(skin) ? skin : 'classic';
}

const THEME_OPTIONS = ['auto', 'light', 'dark'];
const GLASS_BG_KEY = 'wp_liquidglass_bg';

function getGlassBackground() {
  try {
    return localStorage.getItem(GLASS_BG_KEY) || '';
  } catch {
    return '';
  }
}

/** Apply the local photo only while the Glass style is active. */
function applyGlassBackground(skin = document.documentElement.dataset.skin) {
  const root = document.documentElement;
  const bg = getGlassBackground().replace(/["\\\n\r]/g, '');
  if (skin === 'liquidglass' && bg) root.style.setProperty('--skin-photo', `url("${bg}")`);
  else root.style.removeProperty('--skin-photo');
}

function loadGlassImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

/** Shrink and compress the photo so it fits in local storage. */
async function prepareGlassBackground(file) {
  const img = await loadGlassImage(file);
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) throw new Error('empty');
  const attempts = [
    { max: 1600, quality: 0.82 },
    { max: 1280, quality: 0.72 },
    { max: 1024, quality: 0.62 },
  ];
  let dataUrl = '';
  for (const { max, quality } of attempts) {
    const scale = Math.min(1, max / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas');
    ctx.drawImage(img, 0, 0, w, h);
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= 3_500_000) break;
  }
  if (!dataUrl) throw new Error('empty');
  return dataUrl;
}

const THEME_COLORS = {
  classic: { light: '#F6F8F7', dark: '#0F1412' },
  liquidglass: { light: '#DFF0F7', dark: '#06131F' },
  vertexone: { light: '#F3F5F9', dark: '#0A1224' },
};

const ICON_CHOICES = ['tag', 'coin', 'briefcase', 'cutlery', 'basket', 'bolt', 'bus', 'train', 'book', 'gamepad', 'heart', 'bag', 'piggy', 'gift', 'wallet', 'home', 'flag', 'sparkles', 'mobile', 'subscription', 'wifi', 'coffee', 'car', 'movie', 'music', 'shirt', 'fuel', 'plane', 'health', 'water', 'pets'];
const RECURRING_ICON_CHOICES = ['repeat', ...ICON_CHOICES];
const COLORS = ['#0f6f5c', '#1c6fa8', '#1f7a5a', '#9a6a12', '#c2410c', '#a16207', '#b23a48', '#b35c44', '#7c5c2e', '#2f9e6e'];

export function applyTheme() {
  const settings = getSettings();
  const dark = settings.theme === 'dark'
    || (settings.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.accent = settings.accent || 'teal';
  const skin = normalizeSkin(settings.skin);
  document.documentElement.dataset.skin = skin;
  applyGlassBackground(skin);
  /* Two metas exist (light and dark media). Each one needs its own colour,
     else the dark browser bar keeps the classic tint under a new skin. */
  const colors = THEME_COLORS[skin] || THEME_COLORS.classic;
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    const media = meta.getAttribute('media') || '';
    const mode = media.includes('dark') ? 'dark' : media.includes('light') ? 'light' : (dark ? 'dark' : 'light');
    meta.setAttribute('content', colors[mode]);
  });
}

export async function render(root) {
  const data = await loadAll();
  const famState = await getFamilyState();
  const tripState = await getTripState();
  const entitlements = famState.entitlements;
  const currentUserId = getActiveUserId();
  const familyUsed = famState.families.filter((family) => (
    family.status !== 'archived'
    && famState.members.some((member) => (
      member.family_id === family.id && member.user_id === currentUserId && member.status === 'active'
    ))
  )).length;
  const familyMax = Math.max(1, Number(entitlements?.max_families ?? 1));
  const familyQuotaText = t('family.usageShort', {
    used: localizeDigits(String(familyUsed)),
    max: localizeDigits(String(familyMax)),
  });
  const tripQuota = tripState.quota || {
    used: Number(entitlements?.trips_used_this_month || 0),
    max: Number(entitlements?.max_trips_per_month || 2),
  };
  const tripNotifications = (tripState.notifications || []).slice().sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0));
  const tripUnread = tripNotifications.filter((row) => !row.read_at).length;
  const paidActive = Boolean(entitlements && entitlements.plan_code !== 'free'
    && ['active', 'grace'].includes(entitlements.status));
  const planStatus = paidActive ? t('plans.status.paid') : t('plans.status.free');
  const settings = data.settings;
  // Deleted wallets leave orphan rows. Do not show them as a "No wallet" row.
  const balances = walletBalances(data).filter(({ wallet }) => wallet.id);
  const preferred = defaultWallet(data);
  const recurring = data.recurring.slice().sort((a, b) => a.note?.localeCompare(b.note || '') || 0);
  const account = getActiveAccount();
  const accountPhoto = /^https:\/\//.test(account?.avatar || '') ? account.avatar : '';
  const skin = normalizeSkin(settings.skin);
  const perfMode = getPerformanceMode();
  const isGlass = skin === 'liquidglass';
  const glassBg = getGlassBackground();
  const notificationTimes = parseNotificationTimes(settings.notification_times);
  const notificationTimeChips = notificationTimes
    .map((value) => `<span class="time-chip">${escapeHtml(localizeDigits(value))}</span>`)
    .join('');

  root.className = 'view view-settings';
  root.innerHTML = `
    <header class="settings-head">
      <button class="settings-back" type="button" data-back aria-label="${t('settings.backAria')}">${icon('arrowLeft', 20)}</button>
      <h1 class="settings-head-title">${t('settings.title')}</h1>
    </header>
    <p class="settings-lede">${t('settings.lede')}</p>

    <div class="list-card">
      <button class="setting-row" type="button" data-language>
        <span class="setting-icon" style="background:#078A6E;color:#fff">${icon('globe', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.language')}</span>
          <span class="setting-sub">${t('settings.languageSub')}</span>
        </span>
        <span class="setting-value">${escapeHtml(languageMeta().nativeName)}</span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-replay-tour>
        <span class="setting-icon setting-icon-mint">${icon('sparkles', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('tour.replayTitle')}</span>
          <span class="setting-sub">${t('tour.replaySubtitle')}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">${t('settings.paidPlan')}</p>
    <div class="settings-paid-group">
      <button class="settings-premium-card settings-paid-card" type="button" data-open-premium data-tour="settings-paid">
        <span class="settings-premium-icon">${icon('coin', 22)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('premium.title')}</span>
          <span class="setting-sub">${t('settings.paidPlanSub')}</span>
        </span>
        <span class="settings-premium-side">
          <span class="setting-value">${escapeHtml(planStatus)}</span>
          <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        </span>
      </button>

      <a class="settings-premium-card" href="/family">
        <span class="settings-premium-icon">${icon('family', 22)}</span>
        <span class="setting-main">
          <span class="settings-premium-title-row">
            <span class="setting-title">${t('settings.walletFamily')}</span>
            <span class="premium-badge">${icon('sparkles', 12)} ${t('premium.badge')}</span>
          </span>
          <span class="setting-sub">${t('settings.walletFamilySub')}</span>
        </span>
        <span class="settings-premium-side">
          <span class="setting-value">${escapeHtml(familyQuotaText)}</span>
          <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        </span>
      </a>

      <a class="settings-premium-card" href="/trips">
        <span class="settings-premium-icon">${icon('plane', 22)}</span>
        <span class="setting-main">
          <span class="settings-premium-title-row">
            <span class="setting-title">${t('settings.walletTrip')}</span>
            <span class="premium-badge">${icon('sparkles', 12)} ${t('premium.badge')}</span>
          </span>
          <span class="setting-sub">${t('settings.walletTripSub')}</span>
        </span>
        <span class="settings-premium-side">
          <span class="setting-value">${escapeHtml(t('trip.quotaShort', { used: localizeDigits(String(tripQuota.used || 0)), max: localizeDigits(String(tripQuota.max || 2)) }))}</span>
          <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        </span>
      </a>

      <a class="settings-premium-card" href="/walletner">
        <span class="settings-premium-icon settings-walletner-icon"><img src="/img/walletner-avatar.jpeg" alt="" width="44" height="44" loading="lazy" decoding="async"></span>
        <span class="setting-main">
          <span class="settings-premium-title-row">
            <span class="setting-title">${t('settings.walletner')}</span>
            <span class="premium-badge">${icon('sparkles', 12)} ${t('premium.badge')}</span>
          </span>
          <span class="setting-sub">${t('settings.walletnerSub')}</span>
        </span>
        <span class="settings-premium-side">
          <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        </span>
      </a>
    </div>

    <p class="settings-section-title">${t('settings.sectionMoney')}</p>
    <div class="list-card">
      <button class="setting-row" type="button" data-income data-tour="setting-income">
        <span class="setting-icon setting-icon-mint">${icon('wallet', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.monthlyIncome')}</span>
          <span class="setting-sub">${t('settings.monthlyIncomeSub')}</span>
        </span>
        <span class="setting-value">${settings.monthly_income_minor ? fmtMoney(settings.monthly_income_minor) : t('settings.notSet')}</span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-savings-target>
        <span class="setting-icon setting-icon-mint">${icon('piggy', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.savingsTarget')}</span>
          <span class="setting-sub">${t('settings.savingsTargetSub')}</span>
        </span>
        <span class="setting-value">${settings.monthly_savings_target_minor ? fmtMoney(settings.monthly_savings_target_minor) : t('settings.notSet')}</span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <label class="setting-row">
        <span class="setting-icon setting-icon-blue">${icon('coin', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.currency')}</span>
          <span class="setting-sub">${t('settings.currencySub')}</span>
        </span>
        <select class="select select-inline" id="currency" aria-label="${t('settings.currency')}">
          ${CURRENCIES.map((item) => `<option value="${item.code}" ${settings.currency === item.code ? 'selected' : ''}>${escapeHtml(item.code)} ${escapeHtml(item.symbol)} · ${escapeHtml(currencyName(item.code))}</option>`).join('')}
        </select>
      </label>
    </div>

    <p class="settings-section-title">${t('settings.sectionWallets')}</p>
    <div class="list-card">
      ${balances.map(({ wallet, balance, currency }) => `
        <button class="setting-row" type="button" data-wallet="${escapeHtml(wallet.id)}">
          ${(() => {
            if (isMetroWallet(wallet)) {
              return `<span class="setting-icon setting-icon-art"><img class="wallet-logo" src="/img/metro.svg" width="40" height="40" alt="" decoding="async" draggable="false" /></span>`;
            }
            const meta = walletTypeMeta(wallet.type);
            return `<span class="setting-icon ${meta.art ? 'setting-icon-art' : 'setting-icon-logo'}">${walletBadge(wallet.type, meta.art ? 40 : 24)}</span>`;
          })()}
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(translateWalletName(wallet))}</span>
            <span class="setting-sub">${escapeHtml(walletTypeLabel(wallet.type))}${wallet.is_default ? escapeHtml(t('settings.defaultTag')) : ''}${walletDetailSuffix(wallet)}</span>
          </span>
          <span class="setting-value">${escapeHtml(fmtWalletMoney(balance, currency))}</span>
          <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        </button>`).join('')}
      <button class="setting-row" type="button" data-add-mrt>
        <span class="setting-icon setting-icon-soft">${icon('plus', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('mrt.addMrt')}</span><span class="setting-sub">${t('mrt.addMrtSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-add-wallet data-tour="setting-wallets">
        <span class="setting-icon setting-icon-soft">${icon('plus', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.addWallet')}</span><span class="setting-sub">${t('settings.addWalletSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-adjust-wallet>
        <span class="setting-icon setting-icon-soft">${icon('refresh', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.adjustWallet')}</span><span class="setting-sub">${t('settings.adjustWalletSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">${t('settings.sectionAppearance')}</p>
    <div class="list-card">
      <div class="setting-row setting-row-block">
        <span class="setting-icon setting-icon-soft">${icon('bolt', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.performance')}</span><span class="setting-sub">${t('settings.performanceSub')}</span></span>
        <div class="segmented" role="group" aria-label="${t('settings.performance')}">
          ${PERF_OPTIONS.map((value) => `<button type="button" data-perf-mode="${value}" aria-pressed="${perfMode === value}">${t(`settings.perf${value[0].toUpperCase()}${value.slice(1)}`)}</button>`).join('')}
        </div>
      </div>
      <div class="setting-row setting-row-block">
        <span class="setting-icon setting-icon-clay">${icon('sun', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.theme')}</span><span class="setting-sub">${t('settings.themeSub')}</span></span>
        <div class="segmented" role="group" aria-label="${t('settings.theme')}">
          ${THEME_OPTIONS.map((value) => `<button type="button" data-theme="${value}" aria-pressed="${settings.theme === value}">${t(`settings.theme${value[0].toUpperCase()}${value.slice(1)}`)}</button>`).join('')}
        </div>
      </div>
      <div class="setting-row setting-row-block">
        <span class="setting-icon setting-icon-soft">${icon('grid', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.themeStyle')}</span><span class="setting-sub">${t('settings.themeStyleSub')}</span></span>
        <div class="skin-grid" role="group" aria-label="${t('settings.themeStyle')}">
          ${SKINS.map((item) => `<button class="skin-option" type="button" data-set-skin="${item.id}" aria-pressed="${skin === item.id}">
            <span class="skin-thumb" style="background-image:${item.thumb}"></span>
            <span class="skin-name">${t(`settings.skins.${item.id}Name`)}</span>
            <span class="skin-sub">${t(`settings.skins.${item.id}Sub`)}</span>
          </button>`).join('')}
        </div>
      </div>
      ${isGlass ? `
      <div class="setting-row setting-row-block glass-bg-row">
        <span class="setting-icon setting-icon-soft">${icon('image', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.glassBackground')}</span><span class="setting-sub">${t('settings.glassBackgroundSub')}</span></span>
        <div class="glass-bg-actions">
          ${glassBg ? `<span class="glass-bg-preview" style="background-image:url('${escapeHtml(glassBg)}')" aria-hidden="true"></span>` : ''}
          <input type="file" id="glass-bg-input" accept="image/*" class="sr-only" />
          <label class="btn" for="glass-bg-input">${icon('image', 18)} ${glassBg ? t('settings.glassBackgroundChange') : t('settings.glassBackgroundUpload')}</label>
          ${glassBg ? `<button class="btn danger" type="button" data-clear-glass-bg>${t('settings.glassBackgroundRemove')}</button>` : ''}
        </div>
      </div>` : ''}
      ${skin === 'classic' ? `
      <div class="setting-row setting-row-block">
        <span class="setting-icon setting-icon-plum">${icon('sparkles', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.accent')}</span><span class="setting-sub">${t('settings.accentSub')}</span></span>
        <div class="swatches" role="group" aria-label="${t('settings.accentAria')}">
          ${ACCENTS.map((accent) => `<button class="swatch" type="button" data-accent="${accent.id}"
            style="background:${accent.color}" aria-label="${t(`settings.accents.${accent.id}`)}" aria-pressed="${settings.accent === accent.id}"></button>`).join('')}
        </div>
      </div>` : `
      <div class="setting-row">
        <span class="setting-icon setting-icon-soft">${icon('sparkles', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.accent')}</span><span class="setting-sub">${t('settings.accentFixedSub')}</span></span>
      </div>`}
    </div>

    <p class="settings-section-title">${t('settings.sectionCategories')}</p>
    <div class="list-card">
      ${data.categories.map((category) => `
        <button class="setting-row" type="button" data-category="${escapeHtml(category.id)}">
          <span class="setting-icon" style="background:${escapeHtml(category.color_hex)};color:#fff">${icon(categoryIconKey(category), 20)}</span>
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(translateCategoryName(category))}</span>
            <span class="setting-sub">${category.type === 'income' ? t('settings.typeIncome') : t('settings.typeExpense')}${category.is_default ? escapeHtml(t('settings.builtInTag')) : ''}</span>
          </span>
          ${icon('chevronRight', 18)}
        </button>`).join('')}
      <button class="setting-row" type="button" data-add-category data-tour="setting-categories">
        <span class="setting-icon setting-icon-soft">${icon('plus', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.addCategory')}</span><span class="setting-sub">${t('settings.addCategorySub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">${t('settings.sectionRecurring')}</p>
    <div class="list-card">
      ${recurring.length ? recurring.map((row) => {
        const wallet = data.wallets.find((item) => item.id === row.wallet_id);
        const currency = wallet ? walletCurrency(wallet) : undefined;
        const paused = Number(row.is_paused) === 1;
        const next = paused ? null : nextRecurringOccurrence(row);
        const parts = [repeatLabel(row)];
        if (wallet) parts.push(translateWalletName(wallet));
        if (paused) parts.push(t('settings.recurringPaused'));
        else if (next) parts.push(t('settings.recurringNextDue', { date: fmtDate(next) }));
        return `
        <button class="setting-row" type="button" data-recurring="${escapeHtml(row.id)}">
          <span class="setting-icon setting-icon-soft">${icon(row.icon_key || 'repeat', 20)}</span>
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(row.note || t('settings.recurringFallback'))}</span>
            <span class="setting-sub">${escapeHtml(parts.filter((part, index) => part && parts.indexOf(part) === index).join(' · '))}</span>
          </span>
          <span class="setting-value ${row.type === 'income' ? 'text-income' : 'text-expense'}">${row.type === 'income' ? '+' : '−'}${fmtMoney(row.amount_minor, { currency })}</span>
        </button>`;
      }).join('') : `
        <div class="setting-row"><span class="setting-main"><span class="setting-sub">${t('settings.recurringEmpty')}</span></span></div>`}
      <button class="setting-row" type="button" data-add-recurring data-tour="setting-recurring">
        <span class="setting-icon setting-icon-soft">${icon('plus', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.addRecurring')}</span><span class="setting-sub">${t('settings.addRecurringSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">${t('settings.sectionNotifications')}</p>
    <div class="list-card">
      <div class="setting-row" data-tour="setting-notifications">
        <span class="setting-icon setting-icon-blue">${icon('bell', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.notifications')}</span>
        </span>
        <button class="switch" type="button" role="switch"
          aria-checked="${Number(settings.notifications_enabled) === 1 ? 'true' : 'false'}"
          aria-label="${t('settings.notifications')}" data-notifications-toggle></button>
      </div>
      ${account?.role === 'admin' ? `<button class="setting-row" type="button" data-generate-notification>
        <span class="setting-icon setting-icon-soft">${icon('bell', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.generateNotification')}</span>
          <span class="setting-sub">${t('settings.generateNotificationSub')}</span>
        </span>
        <span class="setting-icon setting-icon-soft">${icon('sparkles', 18)}</span>
      </button>` : ''}
      <button class="setting-row" type="button" data-notification-times>
        <span class="setting-icon setting-icon-soft">${icon('clock', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.notificationTimes')}</span>
          <span class="setting-sub">${t('settings.notificationTimesSub')}</span>
          <span class="notif-time-chips" aria-label="${escapeHtml(localizeDigits(notificationTimes.join(', ')))}">${notificationTimeChips}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-trip-notifications>
        <span class="setting-icon setting-icon-soft">${icon('plane', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.tripNotifications')}</span>
          <span class="setting-sub">${escapeHtml(tripUnread ? t('settings.tripNotificationsUnread', { count: localizeDigits(String(tripUnread)) }) : t('settings.tripNotificationsSub'))}</span>
        </span>
        ${tripUnread ? `<span class="trip-unread-badge">${localizeDigits(String(tripUnread))}</span>` : ''}
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">${t('settings.sectionClipboardSms')}</p>
    <div class="list-card">
      <div class="setting-row">
        <span class="setting-icon setting-icon-mint">${icon('copy', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.clipSmsDetect')}</span>
          <span class="setting-sub">${t(isClipboardBridgeAvailable() ? 'settings.clipSmsDetectSub' : 'settings.clipSmsUnavailable')}</span>
        </span>
        <button class="switch" type="button" role="switch"
          aria-checked="${isClipboardTxEnabled() ? 'true' : 'false'}"
          aria-label="${t('settings.clipSmsDetect')}" data-clip-sms-toggle></button>
      </div>
      ${/iPad|iPhone|iPod/.test(navigator.userAgent) && isClipboardBridgeAvailable() ? `<div class="setting-row">
        <span class="setting-icon setting-icon-soft">${icon('sparkles', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.clipSmsIosAuto')}</span>
          <span class="setting-sub">${t('settings.clipSmsIosAutoSub')}</span>
        </span>
        <button class="switch" type="button" role="switch"
          aria-checked="${isClipboardAutoReadEnabled() ? 'true' : 'false'}"
          aria-label="${t('settings.clipSmsIosAuto')}" data-clip-auto-toggle></button>
      </div>` : ''}
      <div class="setting-row">
        <span class="setting-icon setting-icon-soft">${icon('trash', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.clipSmsClear')}</span>
          <span class="setting-sub">${t('settings.clipSmsClearSub')}</span>
        </span>
        <button class="switch" type="button" role="switch"
          aria-checked="${isClipboardClearAfterSave() ? 'true' : 'false'}"
          aria-label="${t('settings.clipSmsClear')}" data-clip-clear-toggle></button>
      </div>
      <button class="setting-row" type="button" data-paste-sms>
        <span class="setting-icon setting-icon-soft">${icon('copy', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('clipboardTx.pasteAction')}</span>
          <span class="setting-sub">${t('clipboardTx.pasteActionSub')}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-clip-reset>
        <span class="setting-icon setting-icon-soft">${icon('refresh', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.clipSmsReset')}</span>
          <span class="setting-sub">${t('settings.clipSmsResetSub')}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <div class="setting-row setting-row-block">
        <span class="setting-icon setting-icon-soft">${icon('info', 20)}</span>
        <span class="setting-main"><span class="setting-sub">${t('settings.clipSmsPrivacy')}</span></span>
      </div>
    </div>

    <p class="settings-section-title">${t('settings.sectionAccount')}</p>
    <div class="list-card">
      <div class="setting-row">
        <span class="profile-avatar-wrap">
          ${accountPhoto
            ? `<img class="setting-icon setting-icon-photo" src="${escapeHtml(accountPhoto)}" alt="" referrerpolicy="no-referrer" />`
            : `<span class="setting-icon setting-icon-mint">${escapeHtml(((account?.name || account?.email) || '?').trim().charAt(0).toUpperCase())}</span>`}
          ${presenceDot(isAccountActive(account), t('common.activeNow'), t('common.offline'), account?.id || '')}
        </span>
        <span class="setting-main">
          <span class="setting-title">${escapeHtml(account?.name || t('settings.signedIn'))}</span>
          <span class="setting-sub">${escapeHtml(account?.email || '')}${account?.role ? ` · ${escapeHtml(account.role)}` : ''}</span>
        </span>
      </div>
      <button class="setting-row" type="button" data-google-photo>
        <span class="setting-icon setting-icon-soft">${icon('image', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.useGooglePhoto')}</span><span class="setting-sub">${t('settings.useGooglePhotoSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <a class="setting-row" href="/auth" data-full-reload>
        <span class="setting-icon setting-icon-blue">${icon('repeat', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.switchAccount')}</span><span class="setting-sub">${t('settings.switchAccountSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </a>
      ${account?.role === 'admin' ? `
      <a class="setting-row" href="/admin" data-full-reload>
        <span class="setting-icon setting-icon-soft">${icon('grid', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.adminConsole')}</span><span class="setting-sub">${t('settings.adminConsoleSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </a>` : ''}
      <button class="setting-row" type="button" data-signout>
        <span class="setting-icon setting-icon-danger">${icon('arrowLeft', 20)}</span>
        <span class="setting-main"><span class="setting-title danger-text">${t('settings.signOut')}</span><span class="setting-sub">${t('settings.signOutSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">${t('settings.sectionData')}</p>
    <div class="list-card">
      <button class="setting-row" type="button" data-export data-tour="setting-backup">
        <span class="setting-icon setting-icon-blue">${icon('download', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.export')}</span><span class="setting-sub">${t('settings.exportSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <label class="setting-row setting-row-file">
        <span class="setting-icon setting-icon-blue">${icon('upload', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.importBackup')}</span><span class="setting-sub">${t('settings.importBackupSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        <input type="file" id="import-file" accept="application/json,.json" class="sr-only" />
      </label>
      <button class="setting-row" type="button" data-export-backup>
        <span class="setting-icon setting-icon-clay">${icon('file', 20)}</span>
        <span class="setting-main"><span class="setting-title">${t('settings.exportBackup')}</span><span class="setting-sub">${t('settings.exportBackupSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-clear>
        <span class="setting-icon setting-icon-danger">${icon('trash', 20)}</span>
        <span class="setting-main"><span class="setting-title danger-text">${t('settings.deleteAll')}</span><span class="setting-sub">${t('settings.deleteAllSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-delete-account>
        <span class="setting-icon setting-icon-danger">${icon('close', 20)}</span>
        <span class="setting-main"><span class="setting-title danger-text">${t('settings.deleteAccount')}</span><span class="setting-sub">${t('settings.deleteAccountSub')}</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">${t('settings.sectionAbout')}</p>
    <div class="list-card">
      <div class="setting-row">
        <span class="setting-icon setting-icon-soft">${icon('info', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${escapeHtml(t('settings.aboutTitle', { version: APP_VERSION }))}</span>
          <span class="setting-sub">${t('settings.aboutSub')}</span>
        </span>
      </div>
      ${isNativeApp() ? `<button class="setting-row" type="button" data-check-updates>
        <span class="setting-icon setting-icon-soft">${icon('refresh', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('updates.check')}</span>
          <span class="setting-sub" data-update-status>${escapeHtml(t('updates.checkSub', { version: APP_VERSION }))}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>` : ''}
      <a class="setting-row" href="/docs/walletplanner-user-manual-${currentLanguage() === 'bn' ? 'bn' : 'en'}.pdf" data-user-manual>
        <span class="setting-icon setting-icon-blue">${icon('book', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.userManual')}</span>
          <span class="setting-sub">${t('settings.userManualSub')}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </a>
      <a class="setting-row" href="/info" target="_blank" rel="noopener">
        <span class="setting-icon setting-icon-soft">${icon('sparkles', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.aboutInstall')}</span>
          <span class="setting-sub">${t('settings.aboutInstallSub')}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </a>
      <a class="setting-row" href="/privacy" target="_blank" rel="noopener">
        <span class="setting-icon setting-icon-soft">${icon('lock', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.privacy')}</span>
          <span class="setting-sub">${t('settings.privacySub')}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </a>
      <a class="setting-row" href="/terms" target="_blank" rel="noopener">
        <span class="setting-icon setting-icon-soft">${icon('receipt', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">${t('settings.terms')}</span>
          <span class="setting-sub">${t('settings.termsSub')}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </a>
      <div class="setting-row">
        <span class="setting-main"><span class="setting-sub">${escapeHtml(t('settings.aboutBuilt', { currency: currencyName(settings.currency) }))}</span></span>
      </div>
    </div>

    <p class="settings-foot">${escapeHtml(t('settings.footer', { version: APP_VERSION }))}</p>`;

  root.querySelector('[data-back]').addEventListener('click', () => {
    import('../router.js').then(({ navigate }) => navigate('/'));
  });

  root.querySelector('[data-replay-tour]')?.addEventListener('click', async () => {
    const [{ navigate }, { startTour }] = await Promise.all([import('../router.js'), import('../tour.js')]);
    navigate('/');
    // Start after the Home view has mounted; the tour waits for its target too.
    requestAnimationFrame(() => requestAnimationFrame(() => startTour({ force: true })));
  });

  root.querySelector('[data-google-photo]')?.addEventListener('click', async () => {
    const { linkGooglePhoto } = await import('../google-photo.js');
    const config = await request('/api/auth/config').catch(() => null);
    const linked = await linkGooglePhoto(config?.data?.google_client_id || '');
    if (linked) render(root);
  });

  root.querySelector('[data-signout]')?.addEventListener('click', async () => {
    const { signOut } = await import('./auth.js');
    await signOut();
    window.location.replace('/auth');
  });

  /* Money */
  /* Language */
  root.querySelector('[data-open-premium]')?.addEventListener('click', () => openPremiumSheet({ root, planCode: 'bundle' }));
  root.querySelector('[data-language]').addEventListener('click', () => openLanguageSheet(root));

  /* Notifications */
  const notificationToggle = root.querySelector('[data-notifications-toggle]');
  notificationToggle?.addEventListener('click', async () => {
    if (notificationToggle.disabled) return;
    const enabled = notificationToggle.getAttribute('aria-checked') === 'true';
    notificationToggle.disabled = true;
    try {
      if (enabled) {
        await disableNotifications();
        toast(t('settings.notificationsOff'));
      } else {
        await enableNotifications();
        toast(t('settings.notificationsOn'));
      }
    } catch (error) {
      toast(t(notificationErrorKey(error)), 'error');
    } finally {
      notificationToggle.disabled = false;
    }
    render(root);
  });
  root.querySelector('[data-generate-notification]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (button.disabled) return;
    if (Number(getSettings().notifications_enabled) !== 1) {
      toast(t('settings.notificationsOffFirst'), 'error');
      return;
    }
    button.disabled = true;
    try {
      const result = await generateNotification();
      if (!Number(result?.channels || 0)) {
        toast(t('settings.notificationsNoDevice'), 'error');
      } else if (!Number(result?.sent || 0)) {
        toast(t('settings.notificationsSendFailed'), 'error');
      } else {
        toast(t('settings.notificationSent'));
      }
    } catch (error) {
      toast(t(notificationErrorKey(error)), 'error');
    } finally {
      button.disabled = false;
    }
  });
  root.querySelector('[data-notification-times]')?.addEventListener('click', () => {
    openNotificationTimesSheet(settings, root);
  });
  root.querySelector('[data-trip-notifications]')?.addEventListener('click', () => {
    openTripNotificationsSheet({ root, notifications: tripNotifications });
  });

  /* Clipboard transaction SMS */
  const bindSwitch = (selector, setter) => {
    const button = root.querySelector(selector);
    button?.addEventListener('click', () => {
      const next = button.getAttribute('aria-checked') !== 'true';
      setter(next);
      button.setAttribute('aria-checked', String(next));
    });
  };
  bindSwitch('[data-clip-sms-toggle]', setClipboardTxEnabled);
  bindSwitch('[data-clip-auto-toggle]', setClipboardAutoReadEnabled);
  bindSwitch('[data-clip-clear-toggle]', setClipboardClearAfterSave);
  root.querySelector('[data-clip-reset]')?.addEventListener('click', () => {
    clearSeenClipHashes();
    toast(t('settings.clipSmsResetDone'));
  });
  root.querySelector('[data-paste-sms]')?.addEventListener('click', () => openManualPasteSms());

  /* Money */
  root.querySelector('[data-income]').addEventListener('click', () => openIncomeSheet(settings.monthly_income_minor, root));
  root.querySelector('[data-savings-target]').addEventListener('click', () => openSavingsTargetSheet(settings.monthly_savings_target_minor, root));
  root.querySelector('#currency').addEventListener('change', (event) => {
    saveSettings({ currency: event.target.value, locale: currencyInfo(event.target.value).locale });
    toast(t('settings.currencyUpdated'));
    render(root);
  });

  /* Appearance */
  root.querySelectorAll('[data-perf-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      setPerformanceMode(button.dataset.perfMode);
      toast(t('settings.performanceSaved'));
      render(root);
    });
  });
  root.querySelectorAll('[data-theme]').forEach((button) => {
    button.addEventListener('click', () => {
      saveSettings({ theme: button.dataset.theme });
      applyTheme();
      render(root);
    });
  });
  root.querySelectorAll('[data-accent]').forEach((button) => {
    button.addEventListener('click', () => {
      saveSettings({ accent: button.dataset.accent });
      applyTheme();
      render(root);
    });
  });
  root.querySelectorAll('[data-set-skin]').forEach((button) => {
    button.addEventListener('click', () => {
      saveSettings({ skin: button.dataset.setSkin });
      applyTheme();
      toast(t('settings.skinApplied', { name: t(`settings.skins.${button.dataset.setSkin}Name`) }));
      render(root);
    });
  });
  root.querySelector('#glass-bg-input')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast(t('settings.glassBackgroundType'), 'error');
      return;
    }
    try {
      const dataUrl = await prepareGlassBackground(file);
      try {
        localStorage.setItem(GLASS_BG_KEY, dataUrl);
      } catch {
        toast(t('settings.glassBackgroundTooLarge'), 'error');
        return;
      }
      applyTheme();
      toast(t('settings.glassBackgroundSaved'));
      render(root);
    } catch {
      toast(t('settings.glassBackgroundError'), 'error');
    }
  });
  root.querySelector('[data-clear-glass-bg]')?.addEventListener('click', () => {
    try {
      localStorage.removeItem(GLASS_BG_KEY);
    } catch { /* storage blocked */ }
    applyTheme();
    toast(t('settings.glassBackgroundRemoved'));
    render(root);
  });

  /* Wallets */
  root.querySelectorAll('[data-wallet]').forEach((button) => {
    button.addEventListener('click', () => {
      const wallet = data.wallets.find((row) => row.id === button.dataset.wallet);
      if (wallet) openWalletSheet(wallet, data.wallets.length, root);
    });
  });
  root.querySelector('[data-add-wallet]').addEventListener('click', () => openWalletSheet(null, data.wallets.length, root));
  root.querySelector('[data-add-mrt]')?.addEventListener('click', () => openMrtSetupSheet({ root, onDone: () => render(root) }));
  root.querySelector('[data-adjust-wallet]')?.addEventListener('click', () => openAdjustWalletSheet(data, root));

  /* Categories */
  root.querySelectorAll('[data-category]').forEach((button) => {
    button.addEventListener('click', () => {
      const category = data.categories.find((row) => row.id === button.dataset.category);
      if (category) openCategorySheet(category, root);
    });
  });
  root.querySelector('[data-add-category]').addEventListener('click', () => openCategorySheet(null, root));

  /* Recurring */
  root.querySelectorAll('[data-recurring]').forEach((button) => {
    button.addEventListener('click', () => {
      const row = data.recurring.find((item) => item.id === button.dataset.recurring);
      if (row) openRecurringSheet(row, data, root);
    });
  });
  root.querySelector('[data-add-recurring]').addEventListener('click', () => openRecurringSheet(null, data, root));

  /* Data */
  root.querySelector('[data-check-updates]')?.addEventListener('click', (event) => {
    runUpdateCheck({ manual: true, button: event.currentTarget });
  });

  root.querySelectorAll('[data-export]').forEach((button) => {
    button.addEventListener('click', () => openExportSheet(data));
  });
  root.querySelector('[data-export-backup]').addEventListener('click', exportJson);
  root.querySelector('#import-file').addEventListener('change', (event) => importJson(event, root));
  root.querySelector('[data-clear]').addEventListener('click', () => clearData(root));
  root.querySelector('[data-delete-account]').addEventListener('click', () => openDeleteAccountSheet(root));
}

/* --------------------------------- Sheets -------------------------------- */

function openLanguageSheet(root) {
  openSheet({
    title: t('settings.selectLanguage'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('settings.selectLanguage')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="list-card">
          ${SUPPORTED_LANGUAGES.map((item) => `
            <button class="setting-row" type="button" data-lang="${item.code}" aria-pressed="${currentLanguage() === item.code}">
              <span class="setting-main"><span class="setting-title">${escapeHtml(item.nativeName)}</span>
                <span class="setting-sub">${escapeHtml(item.name)}</span></span>
              ${currentLanguage() === item.code ? `<span class="setting-value">${icon('check', 18)}</span>` : ''}
            </button>`).join('')}
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelectorAll('[data-lang]').forEach((button) => {
        button.addEventListener('click', () => {
          const code = button.dataset.lang;
          close();
          if (code !== currentLanguage()) setLanguage(code);
          toast(t('settings.languageChanged', { name: languageMeta(code).nativeName }));
          render(root);
        });
      });
    },
  });
}

function openIncomeSheet(currentMinor, root) {
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  openSheet({
    title: t('settings.incomeTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('settings.incomeTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="i-amount">${t('settings.incomeLabel')}</label>
          <input class="input" id="i-amount" inputmode="decimal" autocomplete="off"
            value="${currentMinor ? (currentMinor / decimals).toFixed(2) : ''}" placeholder="0.00" />
          <p class="field-hint">${t('settings.incomeHint')}</p>
          <p class="field-error" id="i-error" hidden>${t('settings.incomeError')}</p>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('common.save')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', (event) => {
        const raw = sheet.querySelector('#i-amount').value.trim();
        const minor = raw ? parseAmountToMinor(raw) : 0;
        if (raw && (minor <= 0 || !Number.isFinite(minor))) {
          sheet.querySelector('#i-error').hidden = false;
          return;
        }
        saveSettings({ monthly_income_minor: minor });
        closeSheet();
        toast(minor ? t('settings.incomeSaved') : t('settings.incomeCleared'));
        render(root);
      });
    },
  });
}

function openNotificationTimesSheet(settings, root) {
  const times = parseNotificationTimes(settings.notification_times);
  openSheet({
    title: t('settings.notificationTimesTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('settings.notificationTimesTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="notif-time-grid">
          ${times.map((value, index) => `
            <div class="field">
              <label class="label" for="nt-${index}">${escapeHtml(t('settings.notificationTimeSlot', { number: localizeDigits(index + 1) }))}</label>
              <input class="input" type="time" id="nt-${index}" value="${escapeHtml(value)}" />
            </div>`).join('')}
        </div>
        <p class="field-hint">${t('settings.notificationTimesHint')}</p>
        <p class="field-error" id="nt-error" role="alert" hidden>${t('settings.notificationTimesError')}</p>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('common.save')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', () => {
        const values = times.map((_, index) => sheet.querySelector(`#nt-${index}`).value.trim());
        if (values.some((value) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(value))) {
          sheet.querySelector('#nt-error').hidden = false;
          return;
        }
        const unique = [...new Set(values)];
        saveSettings({
          notification_times: JSON.stringify(unique),
          notification_timezone: currentTimeZone(),
        });
        closeSheet();
        toast(t('settings.notificationTimesSaved'));
        render(root);
      });
    },
  });
}

function openSavingsTargetSheet(currentMinor, root) {
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  openSheet({
    title: t('settings.savingsTargetTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('settings.savingsTargetTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="st-amount">${t('settings.savingsTargetLabel')}</label>
          <input class="input" id="st-amount" inputmode="decimal" autocomplete="off"
            value="${currentMinor ? localizeDigits((currentMinor / decimals).toFixed(2)) : ''}" placeholder="0.00" />
          <p class="field-hint">${t('settings.savingsTargetHint')}</p>
          <p class="field-error" id="st-error" hidden>${t('settings.savingsTargetError')}</p>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('common.save')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', () => {
        const raw = sheet.querySelector('#st-amount').value.trim();
        const errorBox = sheet.querySelector('#st-error');
        const ascii = raw.replace(/[০-৯]/g, (digit) => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)));
        let minor = 0;
        if (raw) {
          if (!/^\d+(?:[.,]\d+)?$/.test(ascii)) {
            errorBox.hidden = false;
            return;
          }
          minor = parseAmountToMinor(raw);
          if (!Number.isFinite(minor) || minor < 0) {
            errorBox.hidden = false;
            return;
          }
        }
        errorBox.hidden = true;
        saveSettings({ monthly_savings_target_minor: minor });
        closeSheet();
        toast(minor ? t('settings.savingsTargetSaved') : t('settings.savingsTargetCleared'));
        render(root);
      });
    },
  });
}

/** Bank and card details live in one JSON column on the wallet row. */
function parseWalletDetails(wallet) {
  try {
    const value = JSON.parse(wallet?.details || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/** Keep the last four digits only, e.g. "•••• 4821". */
function maskDigits(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 4 ? `•••• ${digits.slice(-4)}` : '';
}

function walletDetailLine(wallet) {
  const details = parseWalletDetails(wallet);
  if (isMetroWallet(wallet)) {
    const number = maskMrtIdentifier(mrtCardNumber(wallet));
    if (number) return localizeDigits(number);
    const chip = maskMrtIdentifier(mrtChipId(wallet));
    return chip ? `${t('mrt.chipIdShort')} ${localizeDigits(chip)}` : '';
  }
  if (wallet.type === 'card') {
    return [details.network, maskDigits(details.cardNumber)].filter(Boolean).join(' · ');
  }
  if (wallet.type === 'bank') {
    return [details.bankName, maskDigits(details.accountNumber)].filter(Boolean).join(' · ');
  }
  if (wallet.type === 'bkash' || wallet.type === 'nagad') {
    return maskDigits(details.mobile);
  }
  return '';
}

function walletDetailSuffix(wallet) {
  const line = walletDetailLine(wallet);
  return line ? escapeHtml(` · ${line}`) : '';
}

function openWalletSheet(wallet, walletCount, root) {
  const baseCurrency = getSettings().currency;
  const initialCurrency = walletCurrency(wallet);
  const details = parseWalletDetails(wallet);
  const metro = isMetroWallet(wallet);
  const supportsCurrency = (type) => type === 'bank' || type === 'card';
  openSheet({
    title: wallet ? t('settings.editWallet') : t('settings.addWallet'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${wallet ? t('settings.editWallet') : t('settings.addWallet')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field"><label class="label" for="w-name">${t('common.name')}</label>
          <input class="input" id="w-name" maxlength="40" placeholder="${escapeHtml(walletTypeLabel(wallet?.type || 'cash'))}" value="${escapeHtml(wallet?.name || '')}" />
        </div>
        <div class="field">
          <span class="label" id="w-type-label">${t('settings.walletTypeLabel')}</span>
          <div class="type-picker" id="w-type" role="radiogroup" aria-labelledby="w-type-label">
            ${WALLET_TYPES.map((type) => `
              <button class="type-option" type="button" role="radio" data-type-option="${type.id}"
                aria-checked="${(wallet?.type || 'cash') === type.id}">
                <span class="type-option-icon ${type.art ? 'type-option-art' : 'type-option-logo'}">${walletBadge(type.id, type.art ? 34 : 30)}</span>
                <span>${escapeHtml(walletTypeLabel(type.id))}</span>
              </button>`).join('')}
          </div>
        </div>
        <div class="field" id="w-currency-field" ${supportsCurrency(wallet?.type || 'cash') ? '' : 'hidden'}>
          <label class="label" for="w-currency">${t('settings.walletCurrency')}</label>
          <select class="select" id="w-currency">
            ${CURRENCIES.map((item) => `<option value="${item.code}" ${initialCurrency === item.code ? 'selected' : ''}>${escapeHtml(item.code)} ${escapeHtml(item.symbol)} · ${escapeHtml(currencyName(item.code))}</option>`).join('')}
          </select>
          <p class="field-hint">${escapeHtml(t('settings.walletCurrencyHint', { currency: baseCurrency }))}</p>
        </div>
        <div class="field" id="w-bank-fields" ${(wallet?.type === 'bank') ? '' : 'hidden'}>
          <label class="label" for="w-bank-name">${t('settings.bankName')}</label>
          <input class="input" id="w-bank-name" maxlength="60" autocomplete="off" value="${escapeHtml(details.bankName || '')}" />
          <label class="label" for="w-account-name" style="margin-top:12px">${t('settings.accountName')}</label>
          <input class="input" id="w-account-name" maxlength="60" autocomplete="off" value="${escapeHtml(details.accountName || '')}" />
          <label class="label" for="w-account-number" style="margin-top:12px">${t('settings.accountNumber')}</label>
          <input class="input" id="w-account-number" inputmode="numeric" maxlength="30" autocomplete="off" value="${escapeHtml(details.accountNumber || '')}" />
          <label class="label" for="w-branch" style="margin-top:12px">${t('settings.branch')}</label>
          <input class="input" id="w-branch" maxlength="60" autocomplete="off" value="${escapeHtml(details.branch || '')}" />
          <label class="label" for="w-routing" style="margin-top:12px">${t('settings.routingNumber')}</label>
          <input class="input" id="w-routing" inputmode="numeric" maxlength="30" autocomplete="off" value="${escapeHtml(details.routingNumber || '')}" />
        </div>
        <div class="field" id="w-card-fields" ${(wallet?.type === 'card') ? '' : 'hidden'}>
          <label class="label" for="w-card-number">${t('settings.cardNumber')}</label>
          <input class="input" id="w-card-number" ${metro ? 'inputmode="text"' : 'inputmode="numeric"'} maxlength="23" autocomplete="off" value="${escapeHtml(details.cardNumber || '')}" />
          ${metro ? `<p class="field-hint">${escapeHtml(t('mrt.cardNumberHint'))}</p>` : ''}
          ${metro && mrtChipId(wallet) ? `
            <label class="label" for="w-chip-id" style="margin-top:12px">${t('mrt.chipId')}</label>
            <input class="input" id="w-chip-id" readonly value="${escapeHtml(mrtChipId(wallet))}" />
            <p class="field-hint">${escapeHtml(t('mrt.chipIdHint'))}</p>` : ''}
          <label class="label" for="w-card-holder" style="margin-top:12px">${t('settings.cardHolder')}</label>
          <input class="input" id="w-card-holder" maxlength="60" autocomplete="off" value="${escapeHtml(details.cardHolder || '')}" />
          <div id="w-card-extra" ${metro ? 'hidden' : ''}>
            <label class="label" for="w-card-expiry" style="margin-top:12px">${t('settings.cardExpiry')}</label>
            <input class="input" id="w-card-expiry" placeholder="MM/YY" maxlength="5" autocomplete="off" value="${escapeHtml(details.expiry || '')}" />
            <label class="label" for="w-card-network" style="margin-top:12px">${t('settings.cardNetwork')}</label>
            <input class="input" id="w-card-network" maxlength="20" autocomplete="off" value="${escapeHtml(details.network || '')}" />
          </div>
          <p class="field-hint">${escapeHtml(t('settings.detailsHint'))}</p>
        </div>
        <div class="field" id="w-mobile-fields" ${(wallet?.type === 'bkash' || wallet?.type === 'nagad') ? '' : 'hidden'}>
          <label class="label" for="w-mobile-number">${t('settings.mobileNumber')}</label>
          <input class="input" id="w-mobile-number" inputmode="tel" maxlength="20" autocomplete="off" value="${escapeHtml(details.mobile || '')}" />
          <p class="field-hint">${escapeHtml(t('settings.detailsHint'))}</p>
        </div>
        <div class="field"><label class="label" for="w-opening">${t('settings.openingBalance')}</label>
          <input class="input" id="w-opening" inputmode="decimal"
            value="${wallet ? (wallet.opening_balance_minor / 10 ** currencyInfo(initialCurrency).decimals).toFixed(currencyInfo(initialCurrency).decimals) : '0.00'}" />
          <p class="field-hint">${escapeHtml(t('settings.openingBalanceHint'))}</p>
        </div>
        <label class="setting-row" style="border:0;padding:4px 0;gap:12px">
          <span class="setting-main"><span class="setting-title">${t('settings.useAsDefault')}</span><span class="setting-sub">${t('settings.useAsDefaultSub')}</span></span>
          <button class="switch" type="button" role="switch" aria-checked="${wallet?.is_default ? 'true' : 'false'}" data-default></button>
        </label>
        <div class="sheet-actions">
          ${wallet && walletCount > 1 ? `<button class="btn danger" type="button" data-act="delete">${t('common.delete')}</button>` : ''}
          <button class="btn primary" type="button" data-act="save">${t('settings.saveWallet')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      let selectedType = wallet?.type || 'cash';
      const nameInput = sheet.querySelector('#w-name');
      const currencyField = sheet.querySelector('#w-currency-field');
      const currencySelect = sheet.querySelector('#w-currency');
      const typeButtons = sheet.querySelectorAll('[data-type-option]');
      typeButtons.forEach((button) => button.addEventListener('click', () => {
        selectedType = button.dataset.typeOption;
        typeButtons.forEach((other) => other.setAttribute('aria-checked', String(other === button)));
        currencyField.hidden = !supportsCurrency(selectedType);
        sheet.querySelector('#w-bank-fields').hidden = selectedType !== 'bank';
        sheet.querySelector('#w-card-fields').hidden = selectedType !== 'card';
        sheet.querySelector('#w-mobile-fields').hidden = selectedType !== 'bkash' && selectedType !== 'nagad';
        nameInput.placeholder = walletTypeLabel(selectedType);
      }));
      const toggle = sheet.querySelector('[data-default]');
      toggle.addEventListener('click', () => toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true')));
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        // An empty name follows the selected wallet type in the current language.
        const name = nameInput.value.trim() || walletTypeLabel(selectedType);
        setBusy(save, true);
        try {
          const makeDefault = toggle.getAttribute('aria-checked') === 'true';
          if (makeDefault) {
            for (const other of (await getAll('wallets')).filter((row) => row.is_default && row.id !== wallet?.id)) {
              await putRow('wallets', { ...other, is_default: 0 });
            }
          }
          const currency = supportsCurrency(selectedType) ? currencySelect.value : null;
          const read = (id) => sheet.querySelector(id)?.value.trim() || '';
          const typed = selectedType === 'bank'
            ? {
              bankName: read('#w-bank-name'), accountName: read('#w-account-name'), accountNumber: read('#w-account-number'),
              branch: read('#w-branch'), routingNumber: read('#w-routing'),
            }
            : selectedType === 'card'
              ? {
                cardNumber: read('#w-card-number'), cardHolder: read('#w-card-holder'),
                ...(metro
                  ? { metroCard: true, cardType: mrtCardType(wallet) }
                  : { expiry: read('#w-card-expiry'), network: read('#w-card-network') }),
              }
              : selectedType === 'bkash' || selectedType === 'nagad'
                ? { mobile: read('#w-mobile-number') }
                : {};
          const kept = Object.fromEntries(Object.entries(typed).filter(([, value]) => value));
          // Metro edits keep NFC sync mode and in-transit state; clearing a field removes it.
          let nextDetails = kept;
          if (metro && selectedType === 'card') {
            nextDetails = { ...details, ...kept, metroCard: true, cardType: mrtCardType(wallet) };
            if (!typed.cardNumber) delete nextDetails.cardNumber;
            if (!typed.cardHolder) delete nextDetails.cardHolder;
          }
          await putRow('wallets', {
            ...(wallet || {}),
            name,
            type: selectedType,
            currency,
            details: Object.keys(nextDetails).length ? JSON.stringify(nextDetails) : null,
            opening_balance_minor: parseAmountToMinor(sheet.querySelector('#w-opening').value || '0', currency || baseCurrency),
            is_default: makeDefault ? 1 : (wallet?.is_default ? 1 : 0),
            color_hex: wallet?.color_hex || walletTypeMeta(selectedType).color,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('settings.walletSaved'));
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(t('common.couldNotSave', { message: error.message }), 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        const { confirmSheet } = await import('../ui.js');
        const ok = await confirmSheet({ title: t('common.deleteConfirmTitle'), message: t('common.deleteConfirmMessage'), confirmLabel: t('common.delete'), danger: true });
        if (!ok) return;
        await softDeleteRow('wallets', wallet.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast(t('settings.walletDeleted'));
        render(root);
      });
    },
  });
}

function openAdjustWalletSheet(data, root) {
  const rows = walletBalances(data).filter(({ wallet }) => wallet.id);
  if (!rows.length) {
    toast(t('settings.adjustNoWallet'), 'error');
    return;
  }
  const initial = rows.find((row) => row.wallet.is_default) || rows[0];
  let selectedId = initial.wallet.id;
  const rowFor = (id) => rows.find((row) => row.wallet.id === id) || rows[0];
  const shown = (row) => fmtWalletMoney(row.balance, row.currency);

  openSheet({
    title: t('settings.adjustWallet'),
    render: () => {
      const row = rowFor(selectedId);
      const decimals = currencyInfo(row.currency).decimals;
      return `
        <div class="sheet-head"><h2 class="sheet-title">${t('settings.adjustWallet')}</h2>
          <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
        </div>
        <div class="sheet-body">
          <div class="field">
            <label class="label" for="adj-wallet">${t('settings.adjustWalletSelect')}</label>
            <select class="select" id="adj-wallet">
              ${rows.map((item) => `<option value="${escapeHtml(item.wallet.id)}" ${item.wallet.id === selectedId ? 'selected' : ''}>${escapeHtml(`${translateWalletName(item.wallet)} · ${shown(item)}`)}</option>`).join('')}
            </select>
          </div>
          <p class="mrt-sheet-sub" id="adj-current">${escapeHtml(t('settings.adjustSubtitle', { name: translateWalletName(row.wallet), balance: shown(row) }))}</p>
          <div class="field">
            <label class="label" for="adj-balance">${t('settings.adjustBalanceLabel')}</label>
            <input class="input" id="adj-balance" inputmode="decimal" autocomplete="off"
              value="${escapeHtml(localizeDigits((row.balance / 10 ** decimals).toFixed(decimals)))}" />
            <p class="field-hint">${escapeHtml(t('settings.adjustHint'))}</p>
            <p class="field-error" id="adj-error" role="alert" hidden></p>
          </div>
          <div class="sheet-actions">
            <button class="btn primary" type="button" data-act="save">${t('settings.adjustSave')}</button>
          </div>
        </div>`;
    },
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const select = sheet.querySelector('#adj-wallet');
      const input = sheet.querySelector('#adj-balance');
      const current = sheet.querySelector('#adj-current');
      const errorBox = sheet.querySelector('#adj-error');
      const save = sheet.querySelector('[data-act="save"]');
      const fill = (id) => {
        const row = rowFor(id);
        const decimals = currencyInfo(row.currency).decimals;
        current.textContent = t('settings.adjustSubtitle', { name: translateWalletName(row.wallet), balance: shown(row) });
        input.value = localizeDigits((row.balance / 10 ** decimals).toFixed(decimals));
        errorBox.hidden = true;
      };
      select.addEventListener('change', () => {
        selectedId = select.value;
        fill(selectedId);
      });
      save.addEventListener('click', async () => {
        const row = rowFor(selectedId);
        const raw = input.value.trim();
        const ascii = raw.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
        if (!ascii || !/^\d+(?:[.,]\d+)?$/.test(ascii)) {
          errorBox.textContent = t('settings.adjustError');
          errorBox.hidden = false;
          return;
        }
        const target = parseAmountToMinor(raw, row.currency);
        if (!Number.isFinite(target) || target < 0) {
          errorBox.textContent = t('settings.adjustError');
          errorBox.hidden = false;
          return;
        }
        // Keep income and expense fixed; the opening balance absorbs the
        // difference so the wallet balance matches the amount the user typed.
        const nextOpening = target - (row.income - row.expense + (row.adjustment || 0));
        if (nextOpening === (Number(row.wallet.opening_balance_minor) || 0)) {
          closeSheet();
          toast(t('settings.adjustSame'));
          return;
        }
        setBusy(save, true);
        try {
          await putRow('wallets', {
            ...row.wallet,
            opening_balance_minor: nextOpening,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('settings.adjustDone', { name: translateWalletName(row.wallet), balance: fmtWalletMoney(target, row.currency) }));
          render(root);
        } catch (error) {
          setBusy(save, false);
          errorBox.textContent = t('common.couldNotSave', { message: error.message });
          errorBox.hidden = false;
        }
      });
    },
  });
}

function openCategorySheet(category, root) {
  openSheet({
    title: category ? t('settings.editCategory') : t('settings.addCategoryTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${category ? t('settings.editCategory') : t('settings.addCategoryTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field"><label class="label" for="cat-name">${t('common.name')}</label>
          <input class="input" id="cat-name" maxlength="32" placeholder="${t('settings.categoryNamePlaceholder')}" value="${escapeHtml(category?.name || '')}" />
          <p class="field-error" id="cat-error" hidden>${t('settings.categoryNameError')}</p>
        </div>
        <div class="field"><span class="label">${t('settings.walletTypeLabel')}</span>
          <div class="segmented" style="width:100%" role="group" aria-label="${t('settings.categoryTypeAria')}">
            <button type="button" data-cat-type="expense" aria-pressed="${(category?.type || 'expense') === 'expense'}" style="flex:1">${t('settings.typeExpense')}</button>
            <button type="button" data-cat-type="income" aria-pressed="${category?.type === 'income'}" style="flex:1">${t('settings.typeIncome')}</button>
          </div>
        </div>
        <div class="field"><span class="label">${t('settings.colour')}</span>
          <div class="swatches swatches-category" id="cat-colors">
            ${COLORS.map((color) => `<button class="swatch" type="button" data-color="${color}" style="background:${color}"
              aria-label="${t('settings.colourAria', { color })}" aria-pressed="${(category?.color_hex || COLORS[0]) === color}"></button>`).join('')}
          </div>
        </div>
        <div class="field"><span class="label">${t('settings.iconLabel')}</span>
          <div class="chips" id="cat-icons">
            ${ICON_CHOICES.map((key) => `<button class="chip" type="button" data-icon="${key}" aria-pressed="${categoryIconKey(category) === key}" aria-label="${key}">${icon(key, 18)}</button>`).join('')}
          </div>
        </div>
        <div class="sheet-actions">
          ${category && !category.is_default ? `<button class="btn danger" type="button" data-act="delete">${t('common.delete')}</button>` : ''}
          <button class="btn primary" type="button" data-act="save">${t('settings.saveCategory')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      let type = category?.type || 'expense';
      let color = category?.color_hex || COLORS[0];
      let iconKey = categoryIconKey(category);
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelectorAll('[data-cat-type]').forEach((button) => {
        button.addEventListener('click', () => {
          type = button.dataset.catType;
          sheet.querySelectorAll('[data-cat-type]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
        });
      });
      sheet.querySelector('#cat-colors').addEventListener('click', (event) => {
        const button = event.target.closest('[data-color]');
        if (!button) return;
        color = button.dataset.color;
        sheet.querySelectorAll('[data-color]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
      });
      sheet.querySelector('#cat-icons').addEventListener('click', (event) => {
        const button = event.target.closest('[data-icon]');
        if (!button) return;
        iconKey = button.dataset.icon;
        sheet.querySelectorAll('[data-icon]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
      });
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const name = sheet.querySelector('#cat-name').value.trim();
        if (!name) {
          sheet.querySelector('#cat-error').hidden = false;
          return;
        }
        setBusy(save, true);
        try {
          await putRow('categories', {
            ...(category || {}),
            name,
            type,
            color_hex: color,
            icon_key: iconKey,
            is_default: category?.is_default || 0,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('settings.categorySaved'));
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(t('common.couldNotSave', { message: error.message }), 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        const { confirmSheet } = await import('../ui.js');
        const ok = await confirmSheet({ title: t('common.deleteConfirmTitle'), message: t('common.deleteConfirmMessage'), confirmLabel: t('common.delete'), danger: true });
        if (!ok) return;
        await softDeleteRow('categories', category.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast(t('settings.categoryRemoved'));
        render(root);
      });
    },
  });
}

function repeatLabel(row) {
  const pattern = {
    monthly: 'settings.repeatMonthly',
    weekly: 'settings.repeatWeekly',
    yearly: 'settings.repeatYearly',
    daily: 'settings.repeatDaily',
  }[row.repeat_type] || 'settings.repeatDaily';
  if (row.repeat_type === 'monthly' && row.repeat_month_days) {
    return t('settings.repeatOnDay', { pattern: t(pattern), day: row.repeat_month_days });
  }
  return t(pattern);
}

const REPEAT_TYPES = ['monthly', 'weekly', 'yearly', 'daily'];

function openRecurringSheet(existing, data, root) {
  const baseCurrency = getSettings().currency;
  const preferredWalletId = existing?.wallet_id && data.wallets.some((wallet) => wallet.id === existing.wallet_id)
    ? existing.wallet_id
    : (data.wallets.find((wallet) => wallet.is_default)?.id || '');
  const currencyFor = (walletId) => {
    const wallet = data.wallets.find((row) => row.id === walletId);
    return wallet ? walletCurrency(wallet) : baseCurrency;
  };
  const initialWalletId = preferredWalletId;
  const initialCurrency = existing ? currencyFor(existing.wallet_id) : currencyFor(initialWalletId);
  const initialDecimals = currencyInfo(initialCurrency).decimals;
  const initialAmount = existing ? (Number(existing.amount_minor) / 10 ** initialDecimals).toFixed(initialDecimals) : '';
  let paused = Number(existing?.is_paused) === 1;
  openSheet({
    title: existing ? t('settings.recurringTitle') : t('settings.addRecurring'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${existing ? t('settings.recurringTitle') : t('settings.addRecurring')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field"><label class="label" for="r-note">${t('settings.titleLabel')}</label>
          <input class="input" id="r-note" maxlength="60" placeholder="${t('settings.recurringNamePlaceholder')}" value="${escapeHtml(existing?.note || '')}" />
        </div>
        <div class="form-row">
          <div class="field"><label class="label" for="r-amount">${t('common.amount')} <span class="field-hint" id="r-currency">${escapeHtml(initialCurrency)}</span></label>
            <input class="input" id="r-amount" inputmode="decimal" value="${escapeHtml(localizeDigits(initialAmount))}" placeholder="0.00" />
          </div>
          <div class="field"><label class="label" for="r-type">${t('settings.walletTypeLabel')}</label>
            <select class="select" id="r-type">
              <option value="expense" ${existing?.type !== 'income' ? 'selected' : ''}>${t('settings.typeExpense')}</option>
              <option value="income" ${existing?.type === 'income' ? 'selected' : ''}>${t('settings.typeIncome')}</option>
            </select>
          </div>
        </div>
        <div class="field"><label class="label" for="r-wallet">${t('entry.wallet')} <span class="field-hint">${t('dashboard.optional')}</span></label>
          <select class="select" id="r-wallet">
            <option value="">${t('entry.noWallet')}</option>
            ${data.wallets.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === initialWalletId ? 'selected' : ''}>${escapeHtml(walletLabelFor(wallet))}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label class="label" for="r-category">${t('settings.reportCategory')}</label>
          <select class="select" id="r-category">
            ${data.categories.filter((category) => category.type === (existing?.type === 'income' ? 'income' : 'expense'))
              .map((category) => `<option value="${escapeHtml(category.id)}" ${existing?.category_id === category.id ? 'selected' : ''}>${escapeHtml(translateCategoryName(category))}</option>`).join('')}
          </select>
        </div>
        <div class="field"><span class="label">${t('settings.iconLabel')}</span>
          <div class="chips" id="r-icons">
            ${RECURRING_ICON_CHOICES.map((key) => `<button class="chip" type="button" data-icon="${key}" aria-pressed="${(existing?.icon_key || 'repeat') === key}" aria-label="${key}">${icon(key, 18)}</button>`).join('')}
          </div>
        </div>
        <div class="form-row">
          <div class="field"><label class="label" for="r-repeat">${t('settings.repeat')}</label>
            <select class="select" id="r-repeat">
              ${REPEAT_TYPES.map((type) => `<option value="${type}" ${existing?.repeat_type === type ? 'selected' : ''}>${t(`settings.repeat${type[0].toUpperCase()}${type.slice(1)}`)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="label" for="r-day">${t('settings.dayOfMonth')}</label>
            <input class="input" id="r-day" type="number" min="1" max="31" value="${escapeHtml(existing?.repeat_month_days || '1')}" />
          </div>
        </div>
        <div class="field"><label class="label" for="r-start">${t('settings.recurringStartDate')}</label>
          <input class="input" id="r-start" type="date" max="2999-12-31"
            value="${todayInputValue(existing?.repeat_start_date_millis || Date.now())}" />
          <p class="field-hint">${t('settings.recurringStartHint')}</p>
        </div>
        <div class="setting-row">
          <span class="setting-main"><span class="setting-title">${t('settings.pauseRecurring')}</span><span class="setting-sub">${t('settings.pauseRecurringHint')}</span></span>
          <button class="switch" type="button" role="switch" id="r-pause" aria-checked="${paused}" aria-label="${t('settings.pauseRecurring')}"></button>
        </div>
        <p class="field-error" id="r-error" hidden>${t('settings.amountError')}</p>
        <div class="sheet-actions">
          ${existing ? `<button class="btn danger" type="button" data-act="delete">${t('common.delete')}</button>` : ''}
          <button class="btn primary" type="button" data-act="save">${t('common.save')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      let iconKey = existing?.icon_key || 'repeat';
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelector('#r-icons').addEventListener('click', (event) => {
        const button = event.target.closest('[data-icon]');
        if (!button) return;
        iconKey = button.dataset.icon;
        sheet.querySelectorAll('#r-icons [data-icon]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
      });
      const categorySelect = sheet.querySelector('#r-category');
      const typeSelect = sheet.querySelector('#r-type');
      const walletSelect = sheet.querySelector('#r-wallet');
      const currencyHint = sheet.querySelector('#r-currency');
      const paintCategories = (type, preferred) => {
        const list = data.categories.filter((category) => category.type === type);
        if (!list.some((category) => category.id === preferred)) preferred = list[0]?.id || '';
        categorySelect.innerHTML = list.map((category) => `<option value="${escapeHtml(category.id)}" ${category.id === preferred ? 'selected' : ''}>${escapeHtml(translateCategoryName(category))}</option>`).join('');
      };
      paintCategories(typeSelect.value, existing?.category_id || '');
      typeSelect.addEventListener('change', () => paintCategories(typeSelect.value, ''));
      const paintCurrency = () => {
        currencyHint.textContent = currencyFor(walletSelect.value);
      };
      walletSelect.addEventListener('change', paintCurrency);
      const pauseSwitch = sheet.querySelector('#r-pause');
      pauseSwitch.addEventListener('click', () => {
        paused = !paused;
        pauseSwitch.setAttribute('aria-checked', String(paused));
      });
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const walletId = walletSelect.value || null;
        const currency = currencyFor(walletId);
        const minor = parseAmountToMinor(sheet.querySelector('#r-amount').value, currency);
        if (!minor || minor <= 0) {
          sheet.querySelector('#r-error').hidden = false;
          return;
        }
        const startValue = sheet.querySelector('#r-start').value;
        const wasPaused = Number(existing?.is_paused) === 1;
        const resuming = !paused && wasPaused;
        setBusy(save, true);
        try {
          await putRow('recurring_transactions', {
            ...(existing || {}),
            note: sheet.querySelector('#r-note').value.trim() || null,
            wallet_id: walletId,
            is_paused: paused ? 1 : 0,
            amount_minor: minor,
            type: typeSelect.value,
            category_id: categorySelect.value,
            icon_key: iconKey,
            repeat_type: sheet.querySelector('#r-repeat').value,
            repeat_month_days: sheet.querySelector('#r-day').value || '',
            repeat_start_date_millis: startValue
              ? inputValueToMs(startValue, existing?.repeat_start_date_millis)
              : (existing?.repeat_start_date_millis || Date.now()),
            repeat_end_type: existing?.repeat_end_type || 'never',
            repeat_interval: existing?.repeat_interval || 1,
            repeat_week_days: existing?.repeat_week_days || '',
            last_processed_date_millis: resuming ? Date.now() : (existing?.last_processed_date_millis ?? null),
          });
          await processAutomations();
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('settings.recurringSaved'));
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(t('common.couldNotSave', { message: error.message }), 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        const { confirmSheet } = await import('../ui.js');
        const ok = await confirmSheet({ title: t('common.deleteConfirmTitle'), message: t('common.deleteConfirmMessage'), confirmLabel: t('common.delete'), danger: true });
        if (!ok) return;
        await softDeleteRow('recurring_transactions', existing.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast(t('settings.recurringRemoved'));
        render(root);
      });
    },
  });
}

function walletLabelFor(wallet) {
  const code = walletCurrency(wallet);
  const suffix = wallet.type === 'bank' || wallet.type === 'card' ? ` (${code})` : '';
  return `${translateWalletName(wallet)}${suffix}`;
}

/* ---------------------------------- Data --------------------------------- */

async function download(filename, content, type) {
  try {
    await downloadBlobFile(filename, content, type);
    return true;
  } catch (error) {
    console.error('Download failed', error);
    toast(error.message || t('common.error'), 'error');
    return false;
  }
}

async function exportJson() {
  if (!isOnline()) {
    toast(t('settings.exportNeedsInternet'), 'error');
    return;
  }
  const data = await exportAll();
  if (await download(`wallet-planner-backup-${todayInputValue()}.json`, JSON.stringify(data, null, 2), 'application/json')) {
    toast(t('settings.backupDownloaded'));
  }
}

/** Pick a format, then download that report. */
function openExportSheet(data) {
  openSheet({
    title: t('settings.exportTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('settings.exportTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <p class="sheet-hint">${t('settings.exportHint')}</p>
        <div class="export-list">
          <button class="export-option" type="button" data-format="csv">
            <span class="setting-icon setting-icon-mint">${icon('file', 20)}</span>
            <span class="setting-main"><span class="setting-title">CSV</span><span class="setting-sub">${t('settings.csvSub')}</span></span>
            <span class="setting-chevron">${icon('chevronRight', 18)}</span>
          </button>
          <button class="export-option" type="button" data-format="xls">
            <span class="setting-icon setting-icon-blue">${icon('file', 20)}</span>
            <span class="setting-main"><span class="setting-title">${t('settings.excelName')}</span><span class="setting-sub">${t('settings.excelSub')}</span></span>
            <span class="setting-chevron">${icon('chevronRight', 18)}</span>
          </button>
          <button class="export-option" type="button" data-format="pdf">
            <span class="setting-icon setting-icon-plum">${icon('download', 20)}</span>
            <span class="setting-main"><span class="setting-title">${t('settings.pdfName')}</span><span class="setting-sub">${t('settings.pdfSub')}</span></span>
            <span class="setting-chevron">${icon('chevronRight', 18)}</span>
          </button>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      sheet.querySelectorAll('[data-format]').forEach((button) => {
        button.addEventListener('click', () => {
          const format = button.dataset.format;
          if (!isOnline()) {
            closeSheet();
            toast(t('settings.exportNeedsInternet'), 'error');
            return;
          }
          closeSheet();
          if (format === 'csv') exportCsv(data);
          else if (format === 'xls') exportExcel(data);
          else exportPdf(data);
        });
      });
    },
  });
}

/** Transaction rows as plain values, shared by every format. */
function transactionRows(data) {
  const categories = new Map(data.categories.map((row) => [row.id, row.name]));
  const wallets = new Map(data.wallets.map((row) => [row.id, row]));
  return data.transactions
    .slice()
    .sort((a, b) => a.transaction_at - b.transaction_at)
    .map((tx) => {
      const wallet = wallets.get(tx.wallet_id);
      const currency = wallet ? walletCurrency(wallet) : getSettings().currency;
      const decimals = currencyInfo(currency).decimals;
      const isCard = wallet ? isCardWallet(wallet) : isCardTransaction(tx, wallets);
      const amountNumber = (Number(tx.amount_minor) || 0) / 10 ** decimals;
      return {
        date: new Date(tx.transaction_at).toISOString().slice(0, 10),
        type: tx.type === 'income' ? t('settings.typeIncome') : t('settings.typeExpense'),
        rawType: tx.type,
        category: categories.get(tx.category_id) || '',
        wallet: wallet?.name || t(isCard ? 'settings.removedCard' : 'settings.removedWallet'),
        hasWallet: Boolean(wallet),
        isCard,
        // Each row keeps its own currency, so a report is never mislabelled.
        amount: amountNumber.toFixed(decimals),
        amountNumber,
        symbol: currencyInfo(currency).symbol,
        currency,
        note: tx.note || '',
      };
    });
}

/** Wallet or card totals, with opening balances and live entries. */
function exportSummaryRows(data, card) {
  const wallets = new Map(data.wallets.map((wallet) => [wallet.id, wallet]));
  const groups = new Map();
  for (const wallet of data.wallets) {
    if (isCardWallet(wallet) !== card) continue;
    groups.set(wallet.id, {
      name: translateWalletName(wallet),
      type: walletTypeLabel(wallet.type),
      currency: walletCurrency(wallet),
      opening: Number(wallet.opening_balance_minor) || 0,
      income: 0,
      expense: 0,
      adjustment: 0,
    });
  }
  for (const tx of data.transactions) {
    const wallet = wallets.get(tx.wallet_id);
    if (!wallet) {
      // Removed main wallets stay out of the main summary, matching the home
      // balance. Removed card rows still belong to the card section.
      if (!card || !isCardTransaction(tx, wallets)) continue;
    } else if (isCardWallet(wallet) !== card) {
      continue;
    }
    const currency = wallet ? walletCurrency(wallet) : getSettings().currency;
    const key = wallet ? wallet.id : 'removed-card';
    if (!groups.has(key)) {
      groups.set(key, {
        name: t(card ? 'settings.removedCard' : 'settings.removedWallet'),
        type: walletTypeLabel(card ? 'card' : 'cash'),
        currency,
        opening: 0,
        income: 0,
        expense: 0,
        adjustment: 0,
      });
    }
    const group = groups.get(key);
    const amount = Number(tx.amount_minor) || 0;
    if (tx.type === 'income') group.income += amount;
    else group.expense += amount;
  }
  for (const transfer of data.transfers || []) {
    const amount = Number(transfer.amount_minor) || 0;
    const fee = Number(transfer.fee_minor) || 0;
    const fromWallet = wallets.get(transfer.from_wallet_id);
    const toWallet = wallets.get(transfer.to_wallet_id);
    if (fromWallet && isCardWallet(fromWallet) === card) {
      const group = groups.get(fromWallet.id);
      if (group) group.adjustment -= amount + fee;
    }
    if (toWallet && isCardWallet(toWallet) === card) {
      const group = groups.get(toWallet.id);
      if (group) group.adjustment += amount;
    }
  }
  for (const detail of data.goalDetails || []) {
    if (!detail.wallet_id) continue;
    const wallet = wallets.get(detail.wallet_id);
    if (!wallet || isCardWallet(wallet) !== card) continue;
    const group = groups.get(wallet.id);
    if (!group) continue;
    const amount = Number(detail.amount_minor) || 0;
    if (detail.type === 'withdrawal') group.adjustment += amount;
    else group.adjustment -= amount;
  }
  return [...groups.values()].map((row) => ({
    ...row,
    symbol: currencyInfo(row.currency).symbol,
    net: row.income - row.expense + row.adjustment,
    balance: row.opening + row.income - row.expense + row.adjustment,
  }));
}

function exportMoney(row, minor) {
  const decimals = currencyInfo(row.currency).decimals;
  return (Number(minor) / 10 ** decimals).toFixed(decimals);
}

function reportSections(data) {
  const rows = transactionRows(data);
  return {
    rows,
    walletSummaries: exportSummaryRows(data, false),
    cardSummaries: exportSummaryRows(data, true),
    walletRows: rows.filter((row) => !row.isCard && row.hasWallet),
    cardRows: rows.filter((row) => row.isCard),
  };
}

function csvCell(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

async function exportCsv(data) {
  const { walletSummaries, cardSummaries, walletRows, cardRows } = reportSections(data);
  const lines = [];
  const push = (cells) => lines.push(cells.map(csvCell).join(','));
  const summaryHead = () => push([
    t('settings.reportWallet'), t('settings.reportType'), t('settings.reportCurrency'),
    t('settings.reportIncome'), t('settings.reportExpense'), t('settings.reportNetAmount'), t('settings.reportBalance'),
  ]);
  const summaryRow = (row) => push([
    row.name, row.type, row.currency,
    exportMoney(row, row.income), exportMoney(row, row.expense),
    exportMoney(row, row.net), exportMoney(row, row.balance),
  ]);
  const detailHead = () => push([
    t('settings.reportDate'), t('settings.reportType'), t('settings.reportCategory'),
    t('settings.reportWallet'), t('settings.reportAmount'), t('settings.reportCurrency'), t('settings.reportNote'),
  ]);
  const detailRow = (row) => push([
    row.date, row.type, row.category, row.wallet, row.amount, row.currency, row.note,
  ]);

  lines.push(csvCell(t('settings.reportWalletSummary')));
  if (walletSummaries.length) {
    summaryHead();
    walletSummaries.forEach(summaryRow);
  } else {
    push([t('settings.reportNoWallets')]);
  }
  lines.push('');
  push([t('settings.reportDetails')]);
  detailHead();
  walletRows.forEach(detailRow);

  lines.push('');
  lines.push(csvCell(t('settings.reportCardSummary')));
  if (cardSummaries.length) {
    summaryHead();
    cardSummaries.forEach(summaryRow);
  } else {
    push([t('settings.reportNoCards')]);
  }
  lines.push('');
  push([t('settings.reportDetails')]);
  detailHead();
  cardRows.forEach(detailRow);

  if (await download(`wallet-planner-${todayInputValue()}.csv`, '\ufeff' + lines.join('\r\n'), 'text/csv;charset=utf-8')) {
    toast(t('settings.csvDownloaded'));
  }
}

/** Real .xls workbook (SpreadsheetML), so Excel opens it as a sheet. */
async function exportExcel(data) {
  const { walletSummaries, cardSummaries, walletRows, cardRows } = reportSections(data);
  const cell = (value, style = 'body', numeric = false) => `<Cell ss:StyleID="${style}"><Data ss:Type="${numeric ? 'Number' : 'String'}">${escapeHtml(String(value ?? ''))}</Data></Cell>`;
  const row = (values) => `<Row>${values.join('')}</Row>`;
  const blank = () => '<Row/>';

  // Avoid relying on String.prototype at call sites that may be shadowed.
  const safeTitle = (text) => String(text).replace(/[\\/:*?"<>]/g, ' ');

  const buildSheet = (name, title, summaries, detailRows) => {
    const out = [];
    out.push(row([cell(title, 'title')]));
    out.push(blank());
    if (summaries.length) {
      out.push(row([
        t('settings.reportWallet'), t('settings.reportType'), t('settings.reportCurrency'),
        t('settings.reportIncome'), t('settings.reportExpense'), t('settings.reportNetAmount'), t('settings.reportBalance'),
      ].map((value) => cell(value, 'head'))));
      for (const entry of summaries) {
        out.push(row([
          cell(entry.name), cell(entry.type), cell(entry.currency),
          cell(exportMoney(entry, entry.income), 'body', true),
          cell(exportMoney(entry, entry.expense), 'body', true),
          cell(exportMoney(entry, entry.net), 'body', true),
          cell(exportMoney(entry, entry.balance), 'body', true),
        ]));
      }
    } else {
      out.push(row([cell(name === 'Cards' ? t('settings.reportNoCards') : t('settings.reportNoWallets'))]));
    }
    out.push(blank());
    out.push(row([cell(t('settings.reportDetails'), 'sub')]));
    out.push(row([
      t('settings.reportDate'), t('settings.reportType'), t('settings.reportCategory'),
      t('settings.reportWallet'), t('settings.reportAmount'), t('settings.reportCurrency'), t('settings.reportNote'),
    ].map((value) => cell(value, 'head'))));
    for (const entry of detailRows) {
      out.push(row([
        cell(entry.date), cell(entry.type), cell(entry.category), cell(entry.wallet),
        cell(entry.amount, 'body', true), cell(entry.currency), cell(entry.note),
      ]));
    }
    return `<Worksheet ss:Name="${safeTitle(name)}">\n  <Table>\n   ${out.join('\n   ')}\n  </Table>\n </Worksheet>`;
  };

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="title"><Font ss:Bold="1" ss:Size="14"/></Style>
  <Style ss:ID="sub"><Font ss:Bold="1" ss:Size="12"/></Style>
  <Style ss:ID="head"><Font ss:Bold="1"/><Interior ss:Color="#DCFCE7" ss:Pattern="Solid"/></Style>
  <Style ss:ID="body"/>
 </Styles>
 ${buildSheet('Wallets', t('settings.reportWalletSummary'), walletSummaries, walletRows)}
 ${buildSheet('Cards', t('settings.reportCardSummary'), cardSummaries, cardRows)}
</Workbook>`;
  if (await download(`wallet-planner-${todayInputValue()}.xls`, xml, 'application/vnd.ms-excel')) {
    toast(t('settings.excelDownloaded'));
  }
}

/** Plain-language lines for the PDF report. */
function exportInsights(data) {
  const wallets = walletMap(data);
  const rows = data.transactions || [];
  const main = totals(rows, wallets, { scope: 'main' });
  const cards = totals(rows, wallets, { scope: 'cards' });
  const plain = (value) => String(value).replace(/<[^>]*>/g, '');
  const out = [];
  if (main.income > 0 || main.expense > 0) {
    const saved = main.income - main.expense;
    if (saved >= 0 && main.income > 0) out.push(plain(t('analytics.covered', { amount: fmtMoney(saved) })));
    else if (saved < 0) out.push(plain(t('analytics.passed', { amount: fmtMoney(-saved) })));
    if (main.income > 0) {
      const percent = Math.round((Math.abs(saved) / main.income) * 100);
      out.push(plain(t(saved >= 0 ? 'analytics.savingsRate' : 'analytics.overspentRate', { percent })));
    }
    const byCat = new Map();
    for (const tx of rows) {
      if (tx.type !== 'expense' || !wallets.get(tx.wallet_id) || isCardTransaction(tx, wallets)) continue;
      if (transactionCurrency(tx, wallets) !== data.settings.currency) continue;
      byCat.set(tx.category_id, (byCat.get(tx.category_id) || 0) + (Number(tx.amount_minor) || 0));
    }
    const top = [...byCat.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top && main.expense > 0) {
      const category = data.categories.find((item) => item.id === top[0]);
      out.push(plain(t('analytics.topShare', {
        name: translateCategoryName(category) || category?.name || '',
        amount: fmtMoney(top[1]),
        percent: Math.round((top[1] / main.expense) * 100),
      })));
    }
  }
  if (cards.income > 0 || cards.expense > 0) {
    out.push(plain(t('settings.reportCardInsight', {
      income: fmtMoney(cards.income),
      expense: fmtMoney(cards.expense),
    })));
  }
  return out;
}

function pdfSummaryTable(summaries) {
  if (!summaries.length) return '';
  return `<table>
    <thead><tr>
      <th>${escapeHtml(t('settings.reportWallet'))}</th>
      <th>${escapeHtml(t('settings.reportType'))}</th>
      <th class="num">${escapeHtml(t('settings.reportIncome'))}</th>
      <th class="num">${escapeHtml(t('settings.reportExpense'))}</th>
      <th class="num">${escapeHtml(t('settings.reportNetAmount'))}</th>
      <th class="num">${escapeHtml(t('settings.reportBalance'))}</th>
    </tr></thead>
    <tbody>${summaries.map((row) => `<tr>
      <td>${escapeHtml(row.name)}</td>
      <td>${escapeHtml(row.type)}</td>
      <td class="num">${escapeHtml(row.symbol + exportMoney(row, row.income))}</td>
      <td class="num">${escapeHtml(row.symbol + exportMoney(row, row.expense))}</td>
      <td class="num">${escapeHtml(row.symbol + exportMoney(row, row.net))}</td>
      <td class="num">${escapeHtml(row.symbol + exportMoney(row, row.balance))}</td>
    </tr>`).join('')}</tbody>
  </table>`;
}

function pdfBarChart(summaries, emptyKey) {
  if (!summaries.length) return `<p class="empty">${escapeHtml(t(emptyKey))}</p>`;
  const max = Math.max(1, ...summaries.flatMap((row) => [row.income, row.expense]));
  return `<div class="chart">${summaries.map((row) => `
    <div class="bar-row">
      <p class="bar-name">${escapeHtml(row.name)} <span>${escapeHtml(row.currency)}</span></p>
      <div class="bar-line"><span class="bar-label">${escapeHtml(t('settings.reportIncome'))}</span>
        <span class="bar-track"><span class="bar-fill income" style="width:${Math.max(2, Math.round((row.income / max) * 100))}%"></span></span>
        <span class="bar-value">${escapeHtml(row.symbol + exportMoney(row, row.income))}</span></div>
      <div class="bar-line"><span class="bar-label">${escapeHtml(t('settings.reportExpense'))}</span>
        <span class="bar-track"><span class="bar-fill expense" style="width:${Math.max(2, Math.round((row.expense / max) * 100))}%"></span></span>
        <span class="bar-value">${escapeHtml(row.symbol + exportMoney(row, row.expense))}</span></div>
    </div>`).join('')}</div>`;
}

function pdfDetailTable(rows) {
  if (!rows.length) return '';
  return `<table>
    <thead><tr>
      <th>${escapeHtml(t('settings.reportDate'))}</th>
      <th>${escapeHtml(t('settings.reportType'))}</th>
      <th>${escapeHtml(t('settings.reportCategory'))}</th>
      <th>${escapeHtml(t('settings.reportWallet'))}</th>
      <th class="num">${escapeHtml(t('settings.reportAmount'))}</th>
      <th>${escapeHtml(t('settings.reportNote'))}</th>
    </tr></thead>
    <tbody>${rows.map((row) => `<tr>
      <td>${escapeHtml(row.date)}</td>
      <td>${escapeHtml(row.type)}</td>
      <td>${escapeHtml(row.category)}</td>
      <td>${escapeHtml(row.wallet)}</td>
      <td class="num">${escapeHtml(row.symbol + row.amount)}</td>
      <td>${escapeHtml(row.note)}</td>
    </tr>`).join('')}</tbody>
  </table>`;
}

/** Open a print-ready report in browsers, or download a real PDF in the app. */
async function exportPdf(data) {
  const { rows, walletSummaries, cardSummaries, walletRows, cardRows } = reportSections(data);
  const insights = exportInsights(data);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(t('settings.reportTitleWithDate', { date: todayInputValue() }))}</title>
  <style>
    body { font: 12px/1.5 -apple-system, Segoe UI, Roboto, sans-serif; color: #1E2422; padding: 28px; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    h2 { font-size: 15px; margin: 26px 0 10px; color: #056B55; border-bottom: 1px solid #E8ECEA; padding-bottom: 6px; }
    p.meta { color: #64706B; margin: 0 0 18px; }
    p.empty { color: #64706B; margin: 0 0 10px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 12px; page-break-inside: auto; }
    tr { page-break-inside: avoid; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #E8ECEA; }
    th { background: #E7F6F2; color: #056B55; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
    td.num, th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .chart { display: grid; gap: 10px; margin-bottom: 14px; }
    .bar-row { border: 1px solid #E8ECEA; border-radius: 12px; padding: 10px 12px; page-break-inside: avoid; }
    .bar-name { margin: 0 0 6px; font-weight: 700; }
    .bar-name span { color: #64706B; font-weight: 500; margin-left: 4px; }
    .bar-line { display: grid; grid-template-columns: 62px 1fr 92px; align-items: center; gap: 8px; margin: 3px 0; }
    .bar-label { color: #64706B; font-size: 11px; }
    .bar-track { height: 10px; border-radius: 999px; background: #EDF1EF; overflow: hidden; }
    .bar-fill { display: block; height: 100%; border-radius: 999px; }
    .bar-fill.income { background: #078A6E; }
    .bar-fill.expense { background: #E53935; }
    .bar-value { text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .insights { margin: 0 0 12px; padding-left: 18px; }
    .insights li { margin: 4px 0; }
    @media print { body { padding: 0; } h2 { page-break-after: avoid; } }
  </style></head><body>
  <h1>${escapeHtml(t('settings.reportTitle'))}</h1>
  <p class="meta">${escapeHtml(t('settings.reportMeta', { name: getActiveAccount()?.name || '', count: rows.length, date: todayInputValue() }))}</p>

  <h2>${escapeHtml(t('settings.reportWalletSummary'))}</h2>
  ${pdfBarChart(walletSummaries, 'settings.reportNoWallets')}
  ${pdfSummaryTable(walletSummaries)}
  ${pdfDetailTable(walletRows)}

  <h2>${escapeHtml(t('settings.reportCardSummary'))}</h2>
  ${pdfBarChart(cardSummaries, 'settings.reportNoCards')}
  ${pdfSummaryTable(cardSummaries)}
  ${pdfDetailTable(cardRows)}

  <h2>${escapeHtml(t('settings.reportInsights'))}</h2>
  ${insights.length
    ? `<ul class="insights">${insights.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`
    : `<p class="empty">${escapeHtml(t('settings.reportNoWallets'))}</p>`}
  </body></html>`;
  try {
    const mode = await exportHtmlReport(html, `wallet-planner-report-${todayInputValue()}.pdf`);
    if (mode === 'blocked') toast(t('settings.pdfBlocked'), 'error');
    else if (mode === 'downloaded') toast(t('settings.pdfDownloaded'));
    else toast(t('settings.pdfReady'));
  } catch (error) {
    console.error('PDF export failed', error);
    toast(t('common.error'), 'error');
  }
}

async function importJson(event, root) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.transactions)) {
      toast(t('settings.importNotBackup'), 'error');
      return;
    }
    await importAll(parsed);
    window.dispatchEvent(new Event('wp:changed'));
    toast(t('settings.importMerged'));
    render(root);
  } catch {
    toast(t('settings.importBadJson'), 'error');
  } finally {
    event.target.value = '';
  }
}

/* Two steps: mail a code, then remove the account and its rows on the server. */
function openDeleteAccountSheet(root) {
  openSheet({
    title: t('settings.deleteAccount'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('settings.deleteAccount')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <p class="sheet-note">${t('settings.deleteIntro')}</p>
          <p class="sheet-note">${t('settings.deleteStep').replace('{email}', '<strong data-to></strong>')}</p>
          <div class="sheet-actions" style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn primary" type="button" data-act="send">${t('settings.sendCode')}</button>
          </div>
          <p class="field-hint" data-send-note></p>
        </div>
        <div class="field" data-step-two hidden>
          <label class="label" for="del-code">${t('settings.codeLabel')}</label>
          <input class="input" id="del-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" />
          <p class="field-error" data-error hidden></p>
          <div class="sheet-actions" style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn danger" type="button" data-act="delete">${t('settings.deletePermanently')}</button>
            <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          </div>
        </div>
      </div>`,
    mount: (sheet, close) => {
      const stepTwo = sheet.querySelector('[data-step-two]');
      const codeInput = sheet.querySelector('#del-code');
      const errorNode = sheet.querySelector('[data-error]');
      const sendNote = sheet.querySelector('[data-send-note]');
      const sendButton = sheet.querySelector('[data-act="send"]');
      const deleteButton = sheet.querySelector('[data-act="delete"]');
      const account = getActiveAccount();
      sheet.querySelector('[data-to]').textContent = account?.email || t('settings.yourEmail');

      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      codeInput.addEventListener('input', () => {
        codeInput.value = codeInput.value.replace(/[^0-9]/g, '').slice(0, 6);
      });

      sendButton.addEventListener('click', async () => {
        sendButton.disabled = true;
        sendButton.textContent = t('settings.sending');
        try {
          const result = await request('/api/account/delete-code', { method: 'POST', body: {} });
          const to = result?.to || account?.email || t('settings.yourEmail');
          sheet.querySelector('[data-to]').textContent = to;
          sendNote.textContent = t('settings.codeSent').replace('{email}', to);
          stepTwo.hidden = false;
          codeInput.focus({ preventScroll: true });
        } catch (error) {
          sendNote.textContent = '';
          errorNode.textContent = error.message;
          errorNode.hidden = false;
        }
        sendButton.disabled = false;
        sendButton.textContent = t('settings.sendCode');
      });

      deleteButton.addEventListener('click', async () => {
        const code = codeInput.value.trim();
        errorNode.hidden = true;
        if (code.length !== 6) {
          errorNode.textContent = t('settings.codeError');
          errorNode.hidden = false;
          return;
        }
        deleteButton.disabled = true;
        deleteButton.textContent = t('settings.deleting');
        try {
          await request('/api/account/delete', { method: 'POST', body: { code } });
          close();
          const { signOut } = await import('./auth.js');
          await signOut({ wipe: true });
          toast(t('settings.accountDeleted'));
          setTimeout(() => window.location.replace('/auth'), 900);
        } catch (error) {
          errorNode.textContent = error.message;
          errorNode.hidden = false;
          deleteButton.disabled = false;
          deleteButton.textContent = t('settings.deletePermanently');
        }
      });
    },
  });
}

async function clearData(root) {
  const { confirmSheet } = await import('../ui.js');
  const ok = await confirmSheet({
    title: t('settings.clearTitle'),
    message: t('settings.clearBody'),
    confirmLabel: t('settings.clearConfirm'),
    danger: true,
  });
  if (!ok) return;
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase('wallet-planner');
    request.onsuccess = resolve;
    request.onerror = resolve;
    request.onblocked = resolve;
  });
  localStorage.removeItem('wp_settings');
  localStorage.removeItem('wp_api_token');
  localStorage.removeItem('wp_api_base');
  localStorage.removeItem('wp_onboarded');
  toast(t('settings.cleared'));
  setTimeout(() => window.location.assign('/?reset=1'), 600);
}

/** WalletTrip expiry and chat notifications list. */
function openTripNotificationsSheet({ root, notifications }) {
  const kindLabel = (kind) => t(`trip.notification.${kind || 'chat_message'}`);
  openSheet({
    title: t('settings.tripNotifications'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(t('settings.tripNotifications'))}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        ${notifications.length ? `<div class="trip-notification-list">
          ${notifications.slice(0, 30).map((row) => `
            <div class="trip-notification-row ${row.read_at ? '' : 'is-unread'}">
              <span class="setting-icon setting-icon-soft">${icon(row.kind === 'chat_message' ? 'message' : row.kind === 'chat_reaction' ? 'heart' : 'bell', 18)}</span>
              <div class="setting-main">
                <span class="setting-title">${escapeHtml(row.title || kindLabel(row.kind))}</span>
                <span class="setting-sub">${escapeHtml(row.body || '')}</span>
                <span class="field-hint">${escapeHtml(fmtDate(row.created_at, 'long'))}</span>
              </div>
              ${row.trip_id ? `<button class="pill-action" type="button" data-open-trip="${escapeHtml(row.trip_id)}">${escapeHtml(t('trip.open'))}</button>` : ''}
            </div>`).join('')}
        </div>` : `<p class="field-hint">${escapeHtml(t('settings.tripNotificationsEmpty'))}</p>`}
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${escapeHtml(t('common.close'))}</button>
          ${notifications.some((row) => !row.read_at) ? `<button class="btn primary" type="button" data-mark-trip-read>${escapeHtml(t('settings.markAllRead'))}</button>` : ''}
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelectorAll('[data-open-trip]').forEach((button) => {
        button.addEventListener('click', () => {
          const tripId = button.dataset.openTrip;
          close();
          import('../router.js').then(({ navigate }) => navigate(`/trip/${encodeURIComponent(tripId)}`));
        });
      });
      sheet.querySelector('[data-mark-trip-read]')?.addEventListener('click', async () => {
        const now = Date.now();
        for (const row of notifications) {
          if (!row.read_at) await putTripLocalRow('trip_notifications', { ...row, read_at: now });
        }
        await markTripNotificationsRead();
        close();
        render(root);
      });
    },
  });
}
