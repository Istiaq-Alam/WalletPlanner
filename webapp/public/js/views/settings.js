/**
 * Settings: money defaults, appearance, wallets, categories, recurring bills
 * and local data. Backup runs by itself in the background (see api.js), so
 * there is no server connection to configure here.
 */

import {
  loadAll, walletBalances, defaultWallet,
} from '../store.js';
import {
  escapeHtml, fmtMoney, icon, openSheet, closeSheet, toast, setBusy,
  parseAmountToMinor, currencyInfo, CURRENCIES, todayInputValue,
  WALLET_TYPES, walletBadge, walletIcon, walletTypeLabel, walletTypeMeta,
} from '../ui.js';
import {
  getSettings, saveSettings, putRow, softDeleteRow, exportAll, importAll,
  getAll, getActiveAccount,
} from '../db-offline.js';
import { APP_VERSION } from '../version.js';
import { request } from '../api.js';

const ACCENTS = [
  { id: 'teal', label: 'Teal', color: '#0f6f5c' },
  { id: 'blue', label: 'Blue', color: '#1c5fa8' },
  { id: 'clay', label: 'Clay', color: '#a1502f' },
  { id: 'plum', label: 'Plum', color: '#6d4a7c' },
  { id: 'rose', label: 'Rose', color: '#b03a5b' },
  { id: 'amber', label: 'Amber', color: '#9a6b0f' },
  { id: 'forest', label: 'Forest', color: '#22734a' },
  { id: 'midnight', label: 'Midnight', color: '#35397f' },
];

/* Theme styles. Each one is a full re-skin from css/skins.css. */
const SKINS = [
  { id: 'classic', label: 'Classic', sub: 'Mint cards', thumb: 'linear-gradient(135deg, #00C698 0%, #078A6E 60%, #056B55 100%)' },
  { id: 'brutalist', label: 'Brutalism', sub: 'Concrete and ink', thumb: 'url(/img/themes/brutalism-phone.jpg)' },
  { id: 'liquidglass', label: 'Glass', sub: 'Frosted panels', thumb: 'url(/img/themes/liquidglass-phone.jpg)' },
  { id: 'vertexone', label: 'Vertex', sub: 'Blueprint grid', thumb: 'url(/img/themes/vertexone-phone.jpg)' },
];

const THEME_COLORS = {
  classic: { light: '#F6F8F7', dark: '#0F1412' },
  brutalist: { light: '#E9E9E4', dark: '#121210' },
  liquidglass: { light: '#DFF0F7', dark: '#06131F' },
  vertexone: { light: '#F3F5F9', dark: '#0A1224' },
};

const ICON_CHOICES = ['tag', 'coin', 'briefcase', 'cutlery', 'basket', 'bolt', 'bus', 'book', 'gamepad', 'heart', 'bag', 'piggy', 'gift', 'wallet', 'home', 'flag', 'sparkles'];
const COLORS = ['#0f6f5c', '#1c6fa8', '#1f7a5a', '#9a6a12', '#c2410c', '#a16207', '#b23a48', '#b35c44', '#7c5c2e', '#2f9e6e'];

export function applyTheme() {
  const settings = getSettings();
  const dark = settings.theme === 'dark'
    || (settings.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.accent = settings.accent || 'teal';
  const skin = settings.skin || 'classic';
  document.documentElement.dataset.skin = skin;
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
  const settings = data.settings;
  const balances = walletBalances(data);
  const preferred = defaultWallet(data);
  const recurring = data.recurring.slice().sort((a, b) => a.note?.localeCompare(b.note || '') || 0);
  const account = getActiveAccount();
  const accountPhoto = /^https:\/\//.test(account?.avatar || '') ? account.avatar : '';

  root.className = 'view view-settings';
  root.innerHTML = `
    <header class="settings-head">
      <button class="settings-back" type="button" data-back aria-label="Back to home">${icon('arrowLeft', 20)}</button>
      <h1 class="settings-head-title">Settings</h1>
    </header>
    <p class="settings-lede">Saved on this device. Backs up by itself when you are online.</p>

    <p class="settings-section-title">Money</p>
    <div class="list-card">
      <button class="setting-row" type="button" data-income>
        <span class="setting-icon setting-icon-mint">${icon('wallet', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">Monthly income</span>
          <span class="setting-sub">Fallback for safe to spend when no wallet holds money</span>
        </span>
        <span class="setting-value">${settings.monthly_income_minor ? fmtMoney(settings.monthly_income_minor) : 'Not set'}</span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <label class="setting-row">
        <span class="setting-icon setting-icon-blue">${icon('coin', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">Currency</span>
          <span class="setting-sub">Applies to every amount</span>
        </span>
        <select class="select select-inline" id="currency" aria-label="Currency">
          ${CURRENCIES.map((item) => `<option value="${item.code}" ${settings.currency === item.code ? 'selected' : ''}>${item.code} ${item.symbol}</option>`).join('')}
        </select>
      </label>
    </div>

    <p class="settings-section-title">Appearance</p>
    <div class="list-card">
      <div class="setting-row setting-row-block">
        <span class="setting-icon setting-icon-clay">${icon('sun', 20)}</span>
        <span class="setting-main"><span class="setting-title">Theme</span><span class="setting-sub">Follows your system by default</span></span>
        <div class="segmented" role="group" aria-label="Theme">
          ${['auto', 'light', 'dark'].map((value) => `<button type="button" data-theme="${value}" aria-pressed="${settings.theme === value}">${value[0].toUpperCase()}${value.slice(1)}</button>`).join('')}
        </div>
      </div>
      <div class="setting-row setting-row-block">
        <span class="setting-icon setting-icon-soft">${icon('grid', 20)}</span>
        <span class="setting-main"><span class="setting-title">Theme style</span><span class="setting-sub">Whole-app look: shape, type and background</span></span>
        <div class="skin-grid" role="group" aria-label="Theme style">
          ${SKINS.map((skin) => `<button class="skin-option" type="button" data-set-skin="${skin.id}" aria-pressed="${(settings.skin || 'classic') === skin.id}">
            <span class="skin-thumb" style="background-image:${skin.thumb}"></span>
            <span class="skin-name">${skin.label}</span>
            <span class="skin-sub">${skin.sub}</span>
          </button>`).join('')}
        </div>
      </div>
      ${(settings.skin || 'classic') === 'classic' ? `
      <div class="setting-row setting-row-block">
        <span class="setting-icon setting-icon-plum">${icon('sparkles', 20)}</span>
        <span class="setting-main"><span class="setting-title">Accent</span><span class="setting-sub">Buttons, links and highlights</span></span>
        <div class="swatches" role="group" aria-label="Accent colour">
          ${ACCENTS.map((accent) => `<button class="swatch" type="button" data-accent="${accent.id}"
            style="background:${accent.color}" aria-label="${accent.label}" aria-pressed="${settings.accent === accent.id}"></button>`).join('')}
        </div>
      </div>` : `
      <div class="setting-row">
        <span class="setting-icon setting-icon-soft">${icon('sparkles', 20)}</span>
        <span class="setting-main"><span class="setting-title">Accent</span><span class="setting-sub">Set by the theme style. Pick Classic to choose a colour.</span></span>
      </div>`}
    </div>

    <p class="settings-section-title">Wallets</p>
    <div class="list-card">
      ${balances.map(({ wallet, balance }) => `
        <button class="setting-row" type="button" data-wallet="${escapeHtml(wallet.id)}">
          ${walletTypeMeta(wallet.type).logo
            ? `<span class="setting-icon setting-icon-logo">${walletBadge(wallet.type, 24)}</span>`
            : `<span class="setting-icon" style="background:${escapeHtml(wallet.color_hex)};color:#fff">${icon(walletIcon(wallet.type), 20)}</span>`}
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(wallet.name)}</span>
            <span class="setting-sub">${escapeHtml(walletTypeLabel(wallet.type))}${wallet.is_default ? ' · default' : ''}</span>
          </span>
          <span class="setting-value">${fmtMoney(balance)}</span>
          <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        </button>`).join('')}
      <button class="setting-row" type="button" data-add-wallet>
        <span class="setting-icon setting-icon-soft">${icon('plus', 20)}</span>
        <span class="setting-main"><span class="setting-title">Add wallet</span><span class="setting-sub">Cash, bank, card, savings, bKash or Nagad</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">Categories</p>
    <div class="list-card">
      ${data.categories.map((category) => `
        <button class="setting-row" type="button" data-category="${escapeHtml(category.id)}">
          <span class="setting-icon" style="background:${escapeHtml(category.color_hex)};color:#fff">${icon(category.icon_key, 20)}</span>
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(category.name)}</span>
            <span class="setting-sub">${category.type === 'income' ? 'Income' : 'Expense'}${category.is_default ? ' · built in' : ''}</span>
          </span>
          ${icon('chevronRight', 18)}
        </button>`).join('')}
      <button class="setting-row" type="button" data-add-category>
        <span class="setting-icon setting-icon-soft">${icon('plus', 20)}</span>
        <span class="setting-main"><span class="setting-title">Add category</span><span class="setting-sub">Name it, pick a colour and icon</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">Recurring</p>
    <div class="list-card">
      ${recurring.length ? recurring.map((row) => `
        <button class="setting-row" type="button" data-recurring="${escapeHtml(row.id)}">
          <span class="setting-icon setting-icon-soft">${icon('repeat', 20)}</span>
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(row.note || 'Recurring entry')}</span>
            <span class="setting-sub">${escapeHtml(repeatLabel(row))}</span>
          </span>
          <span class="setting-value ${row.type === 'income' ? 'text-income' : 'text-expense'}">${row.type === 'income' ? '+' : '−'}${fmtMoney(row.amount_minor)}</span>
        </button>`).join('') : `
        <div class="setting-row"><span class="setting-main"><span class="setting-sub">No recurring entries yet. Add rent, a subscription or an allowance.</span></span></div>`}
      <button class="setting-row" type="button" data-add-recurring>
        <span class="setting-icon setting-icon-soft">${icon('plus', 20)}</span>
        <span class="setting-main"><span class="setting-title">Add recurring entry</span><span class="setting-sub">A bill or income that repeats</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">Account</p>
    <div class="list-card">
      <div class="setting-row">
        ${accountPhoto
          ? `<img class="setting-icon setting-icon-photo" src="${escapeHtml(accountPhoto)}" alt="" referrerpolicy="no-referrer" />`
          : `<span class="setting-icon setting-icon-mint">${escapeHtml(((account?.name || account?.email) || '?').trim().charAt(0).toUpperCase())}</span>`}
        <span class="setting-main">
          <span class="setting-title">${escapeHtml(account?.name || 'Signed in')}</span>
          <span class="setting-sub">${escapeHtml(account?.email || '')}${account?.role ? ` · ${escapeHtml(account.role)}` : ''}</span>
        </span>
      </div>
      <button class="setting-row" type="button" data-google-photo>
        <span class="setting-icon setting-icon-soft">${icon('image', 20)}</span>
        <span class="setting-main"><span class="setting-title">Use Google photo</span><span class="setting-sub">Show your Gmail profile picture</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <a class="setting-row" href="/auth" data-full-reload>
        <span class="setting-icon setting-icon-blue">${icon('repeat', 20)}</span>
        <span class="setting-main"><span class="setting-title">Switch account</span><span class="setting-sub">Each account has its own ledger</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </a>
      ${account?.role === 'admin' ? `
      <a class="setting-row" href="/admin" data-full-reload>
        <span class="setting-icon setting-icon-soft">${icon('grid', 20)}</span>
        <span class="setting-main"><span class="setting-title">Admin console</span><span class="setting-sub">Users, roles and usage</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </a>` : ''}
      <button class="setting-row" type="button" data-signout>
        <span class="setting-icon setting-icon-danger">${icon('arrowLeft', 20)}</span>
        <span class="setting-main"><span class="setting-title danger-text">Sign out</span><span class="setting-sub">Keeps this account's entries on this device</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">Data</p>
    <div class="list-card">
      <button class="setting-row" type="button" data-export>
        <span class="setting-icon setting-icon-blue">${icon('download', 20)}</span>
        <span class="setting-main"><span class="setting-title">Export</span><span class="setting-sub">CSV, Excel or PDF report</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <label class="setting-row setting-row-file">
        <span class="setting-icon setting-icon-blue">${icon('upload', 20)}</span>
        <span class="setting-main"><span class="setting-title">Import backup</span><span class="setting-sub">Merges records by id</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        <input type="file" id="import-file" accept="application/json,.json" class="sr-only" />
      </label>
      <button class="setting-row" type="button" data-export-backup>
        <span class="setting-icon setting-icon-clay">${icon('file', 20)}</span>
        <span class="setting-main"><span class="setting-title">Export backup</span><span class="setting-sub">All records as a JSON file</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-clear>
        <span class="setting-icon setting-icon-danger">${icon('trash', 20)}</span>
        <span class="setting-main"><span class="setting-title danger-text">Delete all data</span><span class="setting-sub">Removes records and settings from this device</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-delete-account>
        <span class="setting-icon setting-icon-danger">${icon('close', 20)}</span>
        <span class="setting-main"><span class="setting-title danger-text">Delete my account</span><span class="setting-sub">We mail a code, then remove every wallet and record</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">About</p>
    <div class="list-card">
      <div class="setting-row">
        <span class="setting-icon setting-icon-soft">${icon('info', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">WalletPlanner ${escapeHtml(APP_VERSION)}</span>
          <span class="setting-sub">Offline first. Entries save in this browser and back up to your account when you are online.</span>
        </span>
      </div>
      <a class="setting-row" href="/info" target="_blank" rel="noopener">
        <span class="setting-icon setting-icon-soft">${icon('sparkles', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">About &amp; install app</span>
          <span class="setting-sub">Features, screenshots and the install steps for this device</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </a>
      <div class="setting-row">
        <span class="setting-main"><span class="setting-sub">Built on the data model of the Budget Planner Android app. Money is kept in ${escapeHtml(currencyInfo(settings.currency).label.toLowerCase())} minor units.</span></span>
      </div>
    </div>

    <p class="settings-foot">WalletPlanner · v${escapeHtml(APP_VERSION)}</p>`;

  root.querySelector('[data-back]').addEventListener('click', () => {
    import('../router.js').then(({ navigate }) => navigate('/'));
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
  root.querySelector('[data-income]').addEventListener('click', () => openIncomeSheet(settings.monthly_income_minor, root));
  root.querySelector('#currency').addEventListener('change', (event) => {
    saveSettings({ currency: event.target.value, locale: currencyInfo(event.target.value).locale });
    toast('Currency updated.');
    render(root);
  });

  /* Appearance */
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
      toast(`${SKINS.find((skin) => skin.id === button.dataset.setSkin).label} theme applied.`);
      render(root);
    });
  });

  /* Wallets */
  root.querySelectorAll('[data-wallet]').forEach((button) => {
    button.addEventListener('click', () => {
      const wallet = data.wallets.find((row) => row.id === button.dataset.wallet);
      if (wallet) openWalletSheet(wallet, data.wallets.length, root);
    });
  });
  root.querySelector('[data-add-wallet]').addEventListener('click', () => openWalletSheet(null, data.wallets.length, root));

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
  root.querySelectorAll('[data-export]').forEach((button) => {
    button.addEventListener('click', () => openExportSheet(data));
  });
  root.querySelector('[data-export-backup]').addEventListener('click', exportJson);
  root.querySelector('#import-file').addEventListener('change', (event) => importJson(event, root));
  root.querySelector('[data-clear]').addEventListener('click', () => clearData(root));
  root.querySelector('[data-delete-account]').addEventListener('click', () => openDeleteAccountSheet(root));
}

/* --------------------------------- Sheets -------------------------------- */

function openIncomeSheet(currentMinor, root) {
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  openSheet({
    title: 'Monthly income',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">Monthly income</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="i-amount">Expected income each month</label>
          <input class="input" id="i-amount" inputmode="decimal" autocomplete="off"
            value="${currentMinor ? (currentMinor / decimals).toFixed(2) : ''}" placeholder="0.00" />
          <p class="field-hint">Safe to spend uses this only when no wallet holds money.</p>
          <p class="field-error" id="i-error" hidden>Enter a number, or 0 to clear it.</p>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">Cancel</button>
          <button class="btn primary" type="button" data-act="save">Save</button>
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
        toast(minor ? 'Monthly income saved.' : 'Monthly income cleared.');
        render(root);
      });
    },
  });
}

function openWalletSheet(wallet, walletCount, root) {
  openSheet({
    title: wallet ? 'Edit wallet' : 'Add wallet',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${wallet ? 'Edit wallet' : 'Add wallet'}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field"><label class="label" for="w-name">Name</label>
          <input class="input" id="w-name" maxlength="40" placeholder="e.g. Bank account" value="${escapeHtml(wallet?.name || '')}" required />
          <p class="field-error" id="w-error" hidden>Give the wallet a name.</p>
        </div>
        <div class="field">
          <span class="label" id="w-type-label">Type</span>
          <div class="type-picker" id="w-type" role="radiogroup" aria-labelledby="w-type-label">
            ${WALLET_TYPES.map((type) => `
              <button class="type-option" type="button" role="radio" data-type-option="${type.id}"
                aria-checked="${(wallet?.type || 'cash') === type.id}">
                ${type.logo
                  ? `<span class="type-option-icon type-option-logo">${walletBadge(type.id, 30)}</span>`
                  : `<span class="type-option-icon" style="background:${type.color}">${icon(type.icon, 18)}</span>`}
                <span>${escapeHtml(type.label)}</span>
              </button>`).join('')}
          </div>
        </div>
        <div class="field"><label class="label" for="w-opening">Opening balance</label>
          <input class="input" id="w-opening" inputmode="decimal"
            value="${wallet ? (wallet.opening_balance_minor / 10 ** currencyInfo(getSettings().currency).decimals).toFixed(2) : '0.00'}" />
        </div>
        <label class="setting-row" style="border:0;padding:4px 0;gap:12px">
          <span class="setting-main"><span class="setting-title">Use as default</span><span class="setting-sub">Pre-selected for new entries</span></span>
          <button class="switch" type="button" role="switch" aria-checked="${wallet?.is_default ? 'true' : 'false'}" data-default></button>
        </label>
        <div class="sheet-actions">
          ${wallet && walletCount > 1 ? '<button class="btn danger" type="button" data-act="delete">Delete</button>' : ''}
          <button class="btn primary" type="button" data-act="save">Save wallet</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      let selectedType = wallet?.type || 'cash';
      const typeButtons = sheet.querySelectorAll('[data-type-option]');
      typeButtons.forEach((button) => button.addEventListener('click', () => {
        selectedType = button.dataset.typeOption;
        typeButtons.forEach((other) => other.setAttribute('aria-checked', String(other === button)));
      }));
      const toggle = sheet.querySelector('[data-default]');
      toggle.addEventListener('click', () => toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true')));
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const name = sheet.querySelector('#w-name').value.trim();
        if (!name) {
          sheet.querySelector('#w-error').hidden = false;
          return;
        }
        setBusy(save, true);
        try {
          const makeDefault = toggle.getAttribute('aria-checked') === 'true';
          if (makeDefault) {
            for (const other of (await getAll('wallets')).filter((row) => row.is_default && row.id !== wallet?.id)) {
              await putRow('wallets', { ...other, is_default: 0 });
            }
          }
          await putRow('wallets', {
            ...(wallet || {}),
            name,
            type: selectedType,
            opening_balance_minor: parseAmountToMinor(sheet.querySelector('#w-opening').value || '0'),
            is_default: makeDefault ? 1 : (wallet?.is_default ? 1 : 0),
            color_hex: wallet?.color_hex || walletTypeMeta(selectedType).color,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Wallet saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('wallets', wallet.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast('Wallet deleted. Its transactions stay in the ledger.');
        render(root);
      });
    },
  });
}

function openCategorySheet(category, root) {
  openSheet({
    title: category ? 'Edit category' : 'Add category',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${category ? 'Edit category' : 'Add category'}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field"><label class="label" for="cat-name">Name</label>
          <input class="input" id="cat-name" maxlength="32" placeholder="e.g. Pet care" value="${escapeHtml(category?.name || '')}" />
          <p class="field-error" id="cat-error" hidden>Give the category a name.</p>
        </div>
        <div class="field"><span class="label">Type</span>
          <div class="segmented" style="width:100%" role="group" aria-label="Category type">
            <button type="button" data-cat-type="expense" aria-pressed="${(category?.type || 'expense') === 'expense'}" style="flex:1">Expense</button>
            <button type="button" data-cat-type="income" aria-pressed="${category?.type === 'income'}" style="flex:1">Income</button>
          </div>
        </div>
        <div class="field"><span class="label">Colour</span>
          <div class="swatches" id="cat-colors">
            ${COLORS.map((color) => `<button class="swatch" type="button" data-color="${color}" style="background:${color}"
              aria-label="Colour ${color}" aria-pressed="${(category?.color_hex || COLORS[0]) === color}"></button>`).join('')}
          </div>
        </div>
        <div class="field"><span class="label">Icon</span>
          <div class="chips" id="cat-icons">
            ${ICON_CHOICES.map((key) => `<button class="chip" type="button" data-icon="${key}" aria-pressed="${(category?.icon_key || 'tag') === key}" aria-label="${key}">${icon(key, 18)}</button>`).join('')}
          </div>
        </div>
        <div class="sheet-actions">
          ${category && !category.is_default ? '<button class="btn danger" type="button" data-act="delete">Delete</button>' : ''}
          <button class="btn primary" type="button" data-act="save">Save category</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      let type = category?.type || 'expense';
      let color = category?.color_hex || COLORS[0];
      let iconKey = category?.icon_key || 'tag';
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
          toast('Category saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('categories', category.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast('Category removed. Past entries keep their totals.');
        render(root);
      });
    },
  });
}

function repeatLabel(row) {
  const day = row.repeat_month_days ? ` on day ${row.repeat_month_days}` : '';
  if (row.repeat_type === 'monthly') return `Every month${day}`;
  if (row.repeat_type === 'weekly') return 'Every week';
  if (row.repeat_type === 'yearly') return 'Every year';
  return 'Every day';
}

function openRecurringSheet(existing, data, root) {
  openSheet({
    title: existing ? 'Recurring entry' : 'Add recurring entry',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${existing ? 'Recurring entry' : 'Add recurring entry'}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field"><label class="label" for="r-note">Title</label>
          <input class="input" id="r-note" maxlength="60" placeholder="e.g. Phone plan" value="${escapeHtml(existing?.note || '')}" />
        </div>
        <div class="form-row">
          <div class="field"><label class="label" for="r-amount">Amount</label>
            <input class="input" id="r-amount" inputmode="decimal" value="${existing ? (existing.amount_minor / 10 ** currencyInfo(getSettings().currency).decimals).toFixed(2) : ''}" placeholder="0.00" />
          </div>
          <div class="field"><label class="label" for="r-type">Type</label>
            <select class="select" id="r-type">
              <option value="expense" ${existing?.type !== 'income' ? 'selected' : ''}>Expense</option>
              <option value="income" ${existing?.type === 'income' ? 'selected' : ''}>Income</option>
            </select>
          </div>
        </div>
        <div class="field"><label class="label" for="r-category">Category</label>
          <select class="select" id="r-category">
            ${data.categories.map((category) => `<option value="${escapeHtml(category.id)}" ${existing?.category_id === category.id ? 'selected' : ''}>${escapeHtml(category.name)}</option>`).join('')}
          </select>
        </div>
        <div class="form-row">
          <div class="field"><label class="label" for="r-repeat">Repeat</label>
            <select class="select" id="r-repeat">
              ${['monthly', 'weekly', 'yearly', 'daily'].map((type) => `<option value="${type}" ${existing?.repeat_type === type ? 'selected' : ''}>${type[0].toUpperCase()}${type.slice(1)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="label" for="r-day">Day of month</label>
            <input class="input" id="r-day" type="number" min="1" max="31" value="${escapeHtml(existing?.repeat_month_days || '1')}" />
          </div>
        </div>
        <p class="field-error" id="r-error" hidden>Enter an amount greater than zero.</p>
        <div class="sheet-actions">
          ${existing ? '<button class="btn danger" type="button" data-act="delete">Delete</button>' : ''}
          <button class="btn primary" type="button" data-act="save">Save</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const minor = parseAmountToMinor(sheet.querySelector('#r-amount').value);
        if (!minor || minor <= 0) {
          sheet.querySelector('#r-error').hidden = false;
          return;
        }
        setBusy(save, true);
        try {
          await putRow('recurring_transactions', {
            ...(existing || {}),
            note: sheet.querySelector('#r-note').value.trim() || null,
            amount_minor: minor,
            type: sheet.querySelector('#r-type').value,
            category_id: sheet.querySelector('#r-category').value,
            repeat_type: sheet.querySelector('#r-repeat').value,
            repeat_month_days: sheet.querySelector('#r-day').value || '',
            repeat_start_date_millis: existing?.repeat_start_date_millis || Date.now(),
            repeat_end_type: existing?.repeat_end_type || 'never',
            repeat_interval: existing?.repeat_interval || 1,
            repeat_week_days: existing?.repeat_week_days || '',
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Recurring entry saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('recurring_transactions', existing.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast('Recurring entry removed.');
        render(root);
      });
    },
  });
}

/* ---------------------------------- Data --------------------------------- */

function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportJson() {
  const data = await exportAll();
  download(`wallet-planner-backup-${todayInputValue()}.json`, JSON.stringify(data, null, 2), 'application/json');
  toast('Backup downloaded.');
}

/** Pick a format, then download that report. */
function openExportSheet(data) {
  openSheet({
    title: 'Export',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">Export</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <p class="sheet-hint">Choose a format. The report uses the transactions saved on this device.</p>
        <div class="export-list">
          <button class="export-option" type="button" data-format="csv">
            <span class="setting-icon setting-icon-mint">${icon('file', 20)}</span>
            <span class="setting-main"><span class="setting-title">CSV</span><span class="setting-sub">Plain table for any spreadsheet</span></span>
            <span class="setting-chevron">${icon('chevronRight', 18)}</span>
          </button>
          <button class="export-option" type="button" data-format="xls">
            <span class="setting-icon setting-icon-blue">${icon('file', 20)}</span>
            <span class="setting-main"><span class="setting-title">Excel</span><span class="setting-sub">Opens in Excel and Numbers</span></span>
            <span class="setting-chevron">${icon('chevronRight', 18)}</span>
          </button>
          <button class="export-option" type="button" data-format="pdf">
            <span class="setting-icon setting-icon-plum">${icon('download', 20)}</span>
            <span class="setting-main"><span class="setting-title">PDF report</span><span class="setting-sub">Print or save as PDF</span></span>
            <span class="setting-chevron">${icon('chevronRight', 18)}</span>
          </button>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">Cancel</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      sheet.querySelectorAll('[data-format]').forEach((button) => {
        button.addEventListener('click', () => {
          const format = button.dataset.format;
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
  const wallets = new Map(data.wallets.map((row) => [row.id, row.name]));
  const symbol = currencyInfo(getSettings().currency).symbol;
  return data.transactions
    .slice()
    .sort((a, b) => a.transaction_at - b.transaction_at)
    .map((tx) => ({
      date: new Date(tx.transaction_at).toISOString().slice(0, 10),
      type: tx.type,
      category: categories.get(tx.category_id) || '',
      wallet: wallets.get(tx.wallet_id) || '',
      amount: (tx.amount_minor / 100).toFixed(2),
      symbol,
      note: tx.note || '',
    }));
}

function exportCsv(data) {
  const rows = transactionRows(data);
  const header = ['date', 'type', 'category', 'wallet', 'amount', 'note'];
  const lines = [header.join(',')];
  for (const row of rows) {
    const cells = [row.date, row.type, row.category, row.wallet, row.amount, row.note];
    lines.push(cells.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','));
  }
  download(`wallet-planner-${todayInputValue()}.csv`, '\ufeff' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  toast('CSV downloaded.');
}

/** Real .xls workbook (SpreadsheetML), so Excel opens it as a sheet. */
function exportExcel(data) {
  const rows = transactionRows(data);
  const head = ['Date', 'Type', 'Category', 'Wallet', `Amount (${rows[0]?.symbol || ''})`, 'Note'];
  const cells = (values, style) => values
    .map((value) => `<Cell ss:StyleID="${style}"><Data ss:Type="${typeof value === 'number' ? 'Number' : 'String'}">${escapeHtml(String(value))}</Data></Cell>`)
    .join('');
  const body = rows
    .map((row) => `<Row>${cells([row.date, row.type, row.category, row.wallet, row.amount, row.note], 'body')}</Row>`)
    .join('');
  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="head"><Font ss:Bold="1"/><Interior ss:Color="#DCFCE7" ss:Pattern="Solid"/></Style>
  <Style ss:ID="body"/>
 </Styles>
 <Worksheet ss:Name="Transactions">
  <Table>
   <Row>${cells(head, 'head')}</Row>
   ${body}
  </Table>
 </Worksheet>
</Workbook>`;
  download(`wallet-planner-${todayInputValue()}.xls`, xml, 'application/vnd.ms-excel');
  toast('Excel file downloaded.');
}

/** Open a print-ready report. The browser's print dialog saves it as PDF. */
function exportPdf(data) {
  const rows = transactionRows(data);
  const symbol = currencyInfo(getSettings().currency).symbol;
  const total = data.transactions.reduce((sum, tx) => sum + (tx.type === 'income' ? tx.amount_minor : -tx.amount_minor), 0);
  const money = (minor) => `${minor < 0 ? '-' : ''}${symbol}${Math.abs(minor / 100).toFixed(2)}`;
  const report = window.open('', '_blank');
  if (!report) {
    toast('Allow pop-ups to save the PDF report.', 'error');
    return;
  }
  report.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>WalletPlanner report ${todayInputValue()}</title>
  <style>
    body { font: 12px/1.5 -apple-system, Segoe UI, Roboto, sans-serif; color: #0f172a; padding: 28px; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    p.meta { color: #475569; margin: 0 0 18px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #e2e8f0; }
    th { background: #ecfdf5; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
    td.num, th.num { text-align: right; white-space: nowrap; }
    tfoot td { font-weight: 700; border-top: 2px solid #cbd5e1; }
    @media print { body { padding: 0; } }
  </style></head><body>
  <h1>WalletPlanner report</h1>
  <p class="meta">${escapeHtml(getActiveAccount()?.name || '')} · ${rows.length} transactions · generated ${todayInputValue()}</p>
  <table><thead><tr><th>Date</th><th>Type</th><th>Category</th><th>Wallet</th><th class="num">Amount</th><th>Note</th></tr></thead>
  <tbody>${rows.map((row) => `<tr><td>${escapeHtml(row.date)}</td><td>${escapeHtml(row.type)}</td><td>${escapeHtml(row.category)}</td><td>${escapeHtml(row.wallet)}</td><td class="num">${escapeHtml(row.symbol + row.amount)}</td><td>${escapeHtml(row.note)}</td></tr>`).join('')}</tbody>
  <tfoot><tr><td colspan="4">Net balance</td><td class="num">${money(total)}</td><td></td></tr></tfoot></table>
  </body></html>`);
  report.document.close();
  report.focus();
  setTimeout(() => report.print(), 350);
  toast('Report ready. Choose Save as PDF.');
}

async function importJson(event, root) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.transactions)) {
      toast('Import failed. That file is not a WalletPlanner backup.', 'error');
      return;
    }
    await importAll(parsed);
    window.dispatchEvent(new Event('wp:changed'));
    toast('Backup merged. Your ledger is up to date.');
    render(root);
  } catch {
    toast('Import failed. The file is not valid JSON.', 'error');
  } finally {
    event.target.value = '';
  }
}

/* Two steps: mail a code, then remove the account and its rows on the server. */
function openDeleteAccountSheet(root) {
  openSheet({
    title: 'Delete my account',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">Delete my account</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <p class="sheet-note">This removes your account with every wallet, entry, budget, goal and receipt. It cannot be undone.</p>
          <p class="sheet-note">Step 1 of 2. We mail a six-digit code to <strong data-to></strong>. You need it for step 2.</p>
          <div class="sheet-actions" style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn primary" type="button" data-act="send">Send code</button>
          </div>
          <p class="field-hint" data-send-note></p>
        </div>
        <div class="field" data-step-two hidden>
          <label class="label" for="del-code">Code from the mail</label>
          <input class="input" id="del-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" />
          <p class="field-error" data-error hidden></p>
          <div class="sheet-actions" style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn danger" type="button" data-act="delete">Delete permanently</button>
            <button class="btn" type="button" data-act="close">Cancel</button>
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
      sheet.querySelector('[data-to]').textContent = account?.email || 'your email';

      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      codeInput.addEventListener('input', () => {
        codeInput.value = codeInput.value.replace(/[^0-9]/g, '').slice(0, 6);
      });

      sendButton.addEventListener('click', async () => {
        sendButton.disabled = true;
        sendButton.textContent = 'Sending…';
        try {
          const result = await request('/api/account/delete-code', { method: 'POST', body: {} });
          const to = result?.to || account?.email || 'your email';
          sheet.querySelector('[data-to]').textContent = to;
          sendNote.textContent = `Code sent to ${to}. It expires in 10 minutes.`;
          stepTwo.hidden = false;
          codeInput.focus({ preventScroll: true });
        } catch (error) {
          sendNote.textContent = '';
          errorNode.textContent = error.message;
          errorNode.hidden = false;
        }
        sendButton.disabled = false;
        sendButton.textContent = 'Send code';
      });

      deleteButton.addEventListener('click', async () => {
        const code = codeInput.value.trim();
        errorNode.hidden = true;
        if (code.length !== 6) {
          errorNode.textContent = 'Type the six digits from the mail.';
          errorNode.hidden = false;
          return;
        }
        deleteButton.disabled = true;
        deleteButton.textContent = 'Deleting…';
        try {
          await request('/api/account/delete', { method: 'POST', body: { code } });
          close();
          const { signOut } = await import('./auth.js');
          await signOut({ wipe: true });
          toast('Your account and all its records are deleted.');
          setTimeout(() => window.location.replace('/auth'), 900);
        } catch (error) {
          errorNode.textContent = error.message;
          errorNode.hidden = false;
          deleteButton.disabled = false;
          deleteButton.textContent = 'Delete permanently';
        }
      });
    },
  });
}

async function clearData(root) {
  const { confirmSheet } = await import('../ui.js');
  const ok = await confirmSheet({
    title: 'Delete all data?',
    message: 'Transactions, budgets, wallets and settings on this device are removed. Export a backup first if you might need them.',
    confirmLabel: 'Delete everything',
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
  toast('All local data deleted.');
  setTimeout(() => window.location.assign('/?reset=1'), 600);
}
