/**
 * Settings: money defaults, appearance, wallets, categories, recurring bills,
 * local data, and the optional server connection.
 */

import {
  loadAll, walletBalances, defaultWallet,
} from '../store.js';
import {
  escapeHtml, fmtMoney, fmtDate, icon, openSheet, closeSheet, toast, setBusy,
  parseAmountToMinor, currencyInfo, CURRENCIES, todayInputValue,
} from '../ui.js';
import {
  getSettings, saveSettings, putRow, softDeleteRow, exportAll, importAll,
  getAll, outboxCount, getMeta, getActiveAccount,
} from '../db-offline.js';
import { syncNow } from '../api.js';

const ACCENTS = [
  { id: 'teal', label: 'Teal', color: '#0f6f5c' },
  { id: 'blue', label: 'Blue', color: '#1c5fa8' },
  { id: 'clay', label: 'Clay', color: '#a1502f' },
  { id: 'plum', label: 'Plum', color: '#6d4a7c' },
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

const ICON_CHOICES = ['tag', 'coin', 'briefcase', 'cutlery', 'basket', 'bus', 'book', 'gamepad', 'heart', 'bag', 'piggy', 'gift', 'wallet', 'home', 'flag', 'sparkles'];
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
  const pending = await outboxCount();
  const lastSync = await getMeta('last_sync', 0);
  const recurring = data.recurring.slice().sort((a, b) => a.note?.localeCompare(b.note || '') || 0);
  const account = getActiveAccount();

  root.className = 'view view-settings';
  root.innerHTML = `
    <header class="settings-head">
      <button class="settings-back" type="button" data-back aria-label="Back to home">${icon('arrowLeft', 20)}</button>
      <h1 class="settings-head-title">Settings</h1>
    </header>
    <p class="settings-lede">Stored on this device. Sync is optional.</p>

    <p class="settings-section-title">Money</p>
    <div class="list-card">
      <button class="setting-row" type="button" data-income>
        <span class="setting-icon setting-icon-mint">${icon('wallet', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">Monthly income</span>
          <span class="setting-sub">Used for safe to spend when no budget is set</span>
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
          <span class="setting-icon" style="background:${escapeHtml(wallet.color_hex)};color:#fff">${icon('wallet', 20)}</span>
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(wallet.name)}</span>
            <span class="setting-sub">${escapeHtml(wallet.type)}${wallet.is_default ? ' · default' : ''}</span>
          </span>
          <span class="setting-value">${fmtMoney(balance)}</span>
          <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        </button>`).join('')}
      <button class="setting-row" type="button" data-add-wallet>
        <span class="setting-icon setting-icon-soft">${icon('plus', 20)}</span>
        <span class="setting-main"><span class="setting-title">Add wallet</span><span class="setting-sub">Cash, bank, card or savings</span></span>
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
        <span class="setting-icon setting-icon-mint">${escapeHtml(((account?.name || account?.email) || '?').trim().charAt(0).toUpperCase())}</span>
        <span class="setting-main">
          <span class="setting-title">${escapeHtml(account?.name || 'Signed in')}</span>
          <span class="setting-sub">${escapeHtml(account?.email || '')}${account?.role ? ` · ${escapeHtml(account.role)}` : ''}</span>
        </span>
      </div>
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
      <button class="setting-row" type="button" data-export-json>
        <span class="setting-icon setting-icon-blue">${icon('download', 20)}</span>
        <span class="setting-main"><span class="setting-title">Export backup</span><span class="setting-sub">All records as a JSON file</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <label class="setting-row setting-row-file">
        <span class="setting-icon setting-icon-blue">${icon('upload', 20)}</span>
        <span class="setting-main"><span class="setting-title">Import backup</span><span class="setting-sub">Merges records by id</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
        <input type="file" id="import-file" accept="application/json,.json" class="sr-only" />
      </label>
      <button class="setting-row" type="button" data-export-csv>
        <span class="setting-icon setting-icon-clay">${icon('file', 20)}</span>
        <span class="setting-main"><span class="setting-title">Export CSV</span><span class="setting-sub">For a spreadsheet</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="setting-row" type="button" data-clear>
        <span class="setting-icon setting-icon-danger">${icon('trash', 20)}</span>
        <span class="setting-main"><span class="setting-title danger-text">Delete all data</span><span class="setting-sub">Removes records and settings from this device</span></span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <p class="settings-section-title">Sync (optional)</p>
    <div class="list-card">
      <div class="setting-row setting-row-wrap">
        <span class="setting-icon setting-icon-mint">${icon('cloud', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">Backup server</span>
          <span class="setting-sub">${pending ? `${pending} change${pending === 1 ? '' : 's'} waiting` : 'All changes saved locally'} · last sync ${lastSync ? escapeHtml(fmtDate(lastSync)) : 'never'}</span>
        </span>
        <button class="btn sm" type="button" data-sync-now>${icon('refresh', 14)} Sync now</button>
      </div>
      <div class="setting-row setting-row-form">
        <div class="field">
          <label class="label" for="api-base">Server URL</label>
          <input class="input" id="api-base" type="url" inputmode="url" placeholder="https://wallet-planner.example.workers.dev"
            value="${escapeHtml(settings.api_base)}" autocomplete="off" />
        </div>
        <div class="field">
          <span class="label">Session</span>
          <p class="field-hint">Signed in as ${escapeHtml(account?.email || 'this device')}. Syncing uses your account token.</p>
        </div>
        <button class="btn" type="button" data-save-sync>Save connection</button>
      </div>
    </div>

    <p class="settings-section-title">About</p>
    <div class="list-card">
      <div class="setting-row">
        <span class="setting-icon setting-icon-soft">${icon('info', 20)}</span>
        <span class="setting-main">
          <span class="setting-title">WalletPlanner 1.0.5</span>
          <span class="setting-sub">Offline first. Your entries stay in this browser until you sync or export them.</span>
        </span>
      </div>
      <div class="setting-row">
        <span class="setting-main"><span class="setting-sub">Built on the data model of the Budget Planner Android app. Money is kept in ${escapeHtml(currencyInfo(settings.currency).label.toLowerCase())} minor units.</span></span>
      </div>
    </div>

    <p class="settings-foot">WalletPlanner · v1.0.5</p>`;

  root.querySelector('[data-back]').addEventListener('click', () => {
    import('../router.js').then(({ navigate }) => navigate('/'));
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
  root.querySelector('[data-export-json]').addEventListener('click', exportJson);
  root.querySelector('[data-export-csv]').addEventListener('click', () => exportCsv(data));
  root.querySelector('#import-file').addEventListener('change', (event) => importJson(event, root));
  root.querySelector('[data-clear]').addEventListener('click', () => clearData(root));

  /* Sync */
  root.querySelector('[data-save-sync]').addEventListener('click', () => {
    saveSettings({
      api_base: root.querySelector('#api-base').value.trim(),
    });
    toast('Connection saved. Syncing now.');
    syncNow();
  });
  root.querySelector('[data-sync-now]').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    setBusy(button, true, 'Syncing');
    const result = await syncNow();
    setBusy(button, false);
    if (result.skipped) toast('You are offline. Changes stay queued.', 'error');
    else if (result.ok) toast('Everything is up to date.');
    else toast(`Sync failed. ${result.error}`, 'error');
    render(root);
  });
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
          <p class="field-hint">Safe to spend uses this when the month has no budget cap.</p>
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
        <div class="form-row">
          <div class="field"><label class="label" for="w-type">Type</label>
            <select class="select" id="w-type">
              ${['cash', 'bank', 'card', 'savings'].map((type) => `<option value="${type}" ${wallet?.type === type ? 'selected' : ''}>${type[0].toUpperCase()}${type.slice(1)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="label" for="w-opening">Opening balance</label>
            <input class="input" id="w-opening" inputmode="decimal"
              value="${wallet ? (wallet.opening_balance_minor / 10 ** currencyInfo(getSettings().currency).decimals).toFixed(2) : '0.00'}" />
          </div>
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
            type: sheet.querySelector('#w-type').value,
            opening_balance_minor: parseAmountToMinor(sheet.querySelector('#w-opening').value || '0'),
            is_default: makeDefault ? 1 : (wallet?.is_default ? 1 : 0),
            color_hex: wallet?.color_hex || '#0f6f5c',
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

function exportCsv(data) {
  const categories = new Map(data.categories.map((row) => [row.id, row.name]));
  const wallets = new Map(data.wallets.map((row) => [row.id, row.name]));
  const header = ['date', 'type', 'category', 'wallet', 'amount_minor', 'amount', 'title'];
  const lines = [header.join(',')];
  for (const tx of data.transactions.slice().sort((a, b) => a.transaction_at - b.transaction_at)) {
    const cells = [
      new Date(tx.transaction_at).toISOString().slice(0, 10),
      tx.type,
      categories.get(tx.category_id) || '',
      wallets.get(tx.wallet_id) || '',
      tx.amount_minor,
      (tx.amount_minor / 100).toFixed(2),
      tx.note || '',
    ];
    lines.push(cells.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','));
  }
  download(`wallet-planner-${todayInputValue()}.csv`, lines.join('\n'), 'text/csv');
  toast('CSV downloaded.');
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
