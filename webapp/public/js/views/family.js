/**
 * WalletFamily view: shared feed, monthly household insights and member
 * settings. Every read comes from the local IndexedDB mirror; sub-tab actions
 * write locally first and api.js drains the family queue when online.
 */

import { loadAll } from '../store.js';
import {
  getFamilyState, getMeta, setMeta, getActiveAccount, getActiveUserId, getLocalFile, getSettings,
  getFamilyQueue, removeFamilyQueueItems, removeFamilyLocal,
} from '../db-offline.js';
import {
  activeFamilies, familyMembersById, familySummary, canCreateFamily, isFamilyWritable,
} from '../family-store.js';
import {
  applyFamilyUpdate, queueFamilyDelete, queueFamilyReassign, queueFamilyMemberUpdate,
} from '../family-actions.js';
import { request, syncNow, isOnline, receiptObjectUrl, refreshPremiumCache } from '../api.js';
import {
  escapeHtml, fmtMoney, fmtDate, fmtMonth, icon, openSheet, toast, setBusy,
  parseAmountToMinor, inputValueToMs, todayInputValue, currencyInfo, currencyName,
  walletCurrency, donutChart, currentMonth, shiftMonth,
} from '../ui.js';
import { animateBars, staggerIn } from '../animate.js';
import { t, localizeDigits, translateCategoryName, translateWalletName } from '../i18n.js';
import { openEntrySheet } from './entry-sheet.js';
import { downloadBlobFile, exportHtmlReport } from '../export-utils.js';
import { navigate } from '../router.js';

const state = {
  tab: 'feed',
  familyId: null,
  month: currentMonth(),
};
let openReceiptObjectUrl = null;

function live(rows) {
  return (rows || []).filter((row) => !row.deleted_at);
}

function memberName(member) {
  return String(member?.nickname || '').trim() || member?.name || t('family.memberFallback');
}

function monthKeyOf({ year, month }) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function isSameMonth(a, b) {
  return a.year === b.year && a.month === b.month;
}

function planLabel(entitlements) {
  if (!entitlements) return t('plans.status.free');
  if (entitlements.status === 'grace') return t('plans.status.grace');
  if (entitlements.status === 'expired') return t('plans.status.expired');
  if (entitlements.plan_code === 'bundle') return t('plans.bundleName');
  if (entitlements.plan_code === 'trip') return t('plans.tripName');
  if (entitlements.plan_code === 'family') return t('plans.familyName');
  if (entitlements.plan_code === 'plan_2') return t('plans.plan2Name');
  return t('plans.status.free');
}

function walletIsEligible(wallet, familyCurrency) {
  const raw = String(wallet?.currency || '').toUpperCase();
  if (raw === 'MRT') return false;
  return walletCurrency(wallet) === familyCurrency;
}

function walletLabel(wallet) {
  const suffix = wallet.type === 'bank' || wallet.type === 'card' ? ` (${walletCurrency(wallet)})` : '';
  return `${translateWalletName(wallet)}${suffix}`;
}

function walletOptions(wallets, selectedId = '') {
  return wallets.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === selectedId ? 'selected' : ''}>${escapeHtml(walletLabel(wallet))}</option>`).join('');
}

function minorText(minor, currency) {
  const decimals = currencyInfo(currency).decimals;
  return (Number(minor || 0) / 10 ** decimals).toFixed(decimals);
}

function creatorName(tx, members, currentUserId) {
  if (tx.created_by_user_id === currentUserId) {
    return getActiveAccount()?.name || t('family.you');
  }
  const member = members.find((row) => row.user_id === tx.created_by_user_id);
  return member ? memberName(member) : t('family.memberFallback');
}

export async function render(root) {
  const base = await loadAll();
  const fam = await getFamilyState();
  const invitesCacheRaw = await getMeta('family_invites_cache', {});
  const invitesCache = invitesCacheRaw && typeof invitesCacheRaw === 'object' ? invitesCacheRaw : {};
  const currentUserId = getActiveUserId();
  const entitlements = fam.entitlements || {
    plan_code: 'free', status: 'active', features: {}, max_family_members: 0, writable: false,
  };
  const summaryData = {
    families: fam.families, members: fam.members, transactions: fam.transactions, categories: base.categories,
  };
  const plansRaw = await getMeta('plans_cache', []);
  const plans = Array.isArray(plansRaw) ? plansRaw : [];
  const familyPlan = plans.find((row) => row.code === 'family' && Number(row.price_minor) > 0)
    || plans.find((row) => row.code !== 'free' && Number(row.price_minor) > 0)
    || { price_minor: 19900, currency: 'BDT' };
  const families = activeFamilies(summaryData).filter((family) => (
    fam.members.some((member) => member.family_id === family.id
      && member.user_id === currentUserId && member.status === 'active')
  ));

  if (!families.length) {
    renderNonMember({ root, base, entitlements, familyPlan });
    return;
  }

  let family = families.find((row) => row.id === state.familyId) || families[0];
  state.familyId = family.id;
  if (state.tab === 'members' && !isFamilyWritable(family, entitlements)) {
    // Read-only archive still allows member self-settings and leaving.
  }
  const members = familyMembersById(summaryData, family.id);
  const me = members.find((member) => member.user_id === currentUserId) || null;
  const writable = isFamilyWritable(family, entitlements);
  const pendingCount = fam.queue.filter((item) => (item.action || item)?.family_id === family.id).length;
  const invites = Array.isArray(invitesCache[family.id]) ? invitesCache[family.id] : [];

  root.className = 'view view-family';
  const switchHtml = families.length > 1 ? `
      <div class="field family-switch-field">
        <label class="label" for="family-switch">${t('family.switchFamily')}</label>
        <select class="select" id="family-switch">
          ${families.map((row) => `<option value="${escapeHtml(row.id)}" ${row.id === family.id ? 'selected' : ''}>${escapeHtml(row.name)}</option>`).join('')}
        </select>
      </div>` : '';
  const pendingHtml = pendingCount ? `<p class="family-pending-note" role="status">${icon('cloudOff', 16)}
      <span>${escapeHtml(t('family.pendingSync', { count: localizeDigits(pendingCount) }))}</span></p>` : '';

  if (!writable) {
    const isOwner = family.role === 'owner';
    root.innerHTML = `
      <div class="page-head family-head">
        <div class="page-head-main">
          <h1 class="page-title">${t('family.title')}</h1>
          <p class="page-sub">${escapeHtml(t('family.subtitle', { name: family.name }))}</p>
        </div>
      </div>
      ${switchHtml}
      ${pendingHtml}
      <section class="card family-locked-card" role="status">
        <span class="family-locked-icon">${icon('lock', 26)}</span>
        <h2>${escapeHtml(t('family.lockedTitle'))}</h2>
        <p>${escapeHtml(t(isOwner ? 'family.lockedBodyOwner' : 'family.lockedBodyMember'))}</p>
        <div class="family-locked-actions">
          ${isOwner ? `<button class="btn primary block" type="button" data-family-premium>${icon('sparkles', 16)} ${escapeHtml(t('family.lockedRenew'))}</button>` : ''}
          <button class="btn block" type="button" data-family-export>${icon('download', 16)} ${escapeHtml(t('family.exportButton'))}</button>
          ${isOwner
            ? `<button class="btn danger block" type="button" data-family-delete-family>${icon('trash', 16)} ${escapeHtml(t('family.deleteFamily'))}</button>`
            : `<button class="btn danger block" type="button" data-family-leave>${icon('arrowLeft', 15)} ${escapeHtml(t('family.leave'))}</button>`}
        </div>
      </section>`;
    wireLockedFamily(root, { base, fam, families, family, members, currentUserId });
    return;
  }

  root.innerHTML = `
    <div class="page-head family-head">
      <div class="page-head-main">
        <h1 class="page-title">${t('family.title')}</h1>
        <p class="page-sub">${escapeHtml(t('family.subtitle', { name: family.name }))}</p>
      </div>
      <div class="family-head-actions">
        <button class="btn sm" type="button" data-family-export>${icon('download', 16)} ${t('settings.export')}</button>
        <button class="btn sm" type="button" data-family-entry>${icon('plus', 16)} ${t('family.addEntry')}</button>
        <button class="btn sm primary" type="button" data-family-transfer>${icon('walletArrow', 16)} ${t('family.transfer')}</button>
      </div>
    </div>

    ${switchHtml}

    ${pendingHtml}

    <div class="segmented segmented-wide family-tabs" role="tablist" aria-label="${escapeHtml(t('family.tabsAria'))}">
      ${[['feed', t('family.tabFeed')], ['insights', t('family.tabInsights')], ['members', t('family.tabMembers')]].map(([id, label]) => `
        <button class="seg" type="button" role="tab" data-family-tab="${id}" aria-pressed="${state.tab === id}">${escapeHtml(label)}</button>`).join('')}
    </div>

    <div class="family-tab-body">
      ${state.tab === 'feed' ? feedHtml({ family, fam, members, base, currentUserId, writable })
        : state.tab === 'insights' ? insightsHtml({ family, summaryData, base, currentUserId, writable, members })
        : membersHtml({ family, members, me, entitlements, invites, currentUserId, writable, base })}
    </div>`;

  staggerIn(root.querySelector('.family-tab-body'), ':scope > *');
  animateBars(root);
  wireFamily(root, {
    base, fam, families, family, members, me, entitlements, invites, currentUserId, writable,
  });
}

/* ------------------------------ non-member ------------------------------- */

function renderNonMember({ root, base, entitlements, familyPlan }) {
  const wallets = live(base.wallets).filter((wallet) => String(wallet.currency || '').toUpperCase() !== 'MRT');
  const defaultCurrency = getSettings().currency || 'BDT';
  const canCreate = canCreateFamily(entitlements);
  root.className = 'view view-family view-family-auth';
  root.innerHTML = `
    <div class="page-head family-head">
      <div class="page-head-main">
        <h1 class="page-title">${t('family.title')}</h1>
        <p class="page-sub">${t('family.joinSubtitle')}</p>
      </div>
    </div>
    <section class="hero family-hero family-intro">
      <div class="hero-top">
        <p class="hero-label">${t('family.introLabel')}</p>
        <span class="month-pill month-pill-static">${icon('subscription', 14)}<span>${escapeHtml(planLabel(entitlements))}</span></span>
      </div>
      <p class="hero-amount hero-amount-sm family-intro-title">${t('family.introTitle')}</p>
      <p class="hero-note">${t('family.introBody')}</p>
    </section>

    <div class="family-auth-grid" data-auth-choose>
      <button class="card family-choice-card" type="button" data-auth-step="join">
        <span class="tile tile-teal">${icon('walletArrow', 22)}</span>
        <span class="family-choice-main">
          <strong>${t('family.joinTitle')}</strong>
          <span class="field-hint">${t('family.joinHint')}</span>
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
      <button class="card family-choice-card" type="button" data-auth-step="create">
        <span class="tile tile-teal">${icon('plus', 22)}</span>
        <span class="family-choice-main">
          <strong>${t('family.createTitle')}</strong>
          <span class="field-hint">${t('family.createHint')}</span>
          ${canCreate ? '' : `<span class="premium-badge">${icon('sparkles', 12)} ${t('premium.badge')}</span>`}
        </span>
        <span class="setting-chevron">${icon('chevronRight', 18)}</span>
      </button>
    </div>

    <section class="card family-join-card" data-auth-panel="join" hidden aria-labelledby="family-join-title">
      <button class="btn sm family-panel-back" type="button" data-auth-back>${icon('arrowLeft', 15)} ${t('family.back')}</button>
      <div class="family-card-head">
        <span class="tile tile-teal">${icon('walletArrow', 22)}</span>
        <div>
          <h2 class="card-title" id="family-join-title">${t('family.joinTitle')}</h2>
          <p class="chart-sub">${t('family.joinHint')}</p>
        </div>
      </div>
      ${wallets.length ? `<form class="family-form" id="family-join-form" novalidate>
        <div class="field">
          <label class="label" for="join-code">${t('family.joinCodeLabel')}</label>
          <input class="input family-code-input" id="join-code" inputmode="text" autocomplete="off"
            maxlength="7" placeholder="${t('family.joinCodePlaceholder')}" aria-describedby="join-error" />
        </div>
        <div class="field">
          <label class="label" for="join-wallet">${t('family.defaultWallet')}</label>
          <select class="select" id="join-wallet">
            ${walletOptions(wallets, wallets.find((wallet) => wallet.is_default)?.id || wallets[0]?.id)}
          </select>
          <p class="field-hint">${t('family.defaultWalletHint')}</p>
        </div>
        <p class="field-error" id="join-error" role="alert" hidden></p>
        <button class="btn primary block" type="submit">${icon('check', 18)} ${t('family.joinButton')}</button>
      </form>` : `<p class="field-hint">${t('family.addWalletFirst')}</p>`}
    </section>

    ${canCreate ? `
    <section class="card family-create-card" data-auth-panel="create" hidden aria-labelledby="family-create-title">
      <button class="btn sm family-panel-back" type="button" data-auth-back>${icon('arrowLeft', 15)} ${t('family.back')}</button>
      <div class="family-card-head">
        <span class="tile tile-teal">${icon('plus', 22)}</span>
        <div>
          <h2 class="card-title" id="family-create-title">${t('family.createTitle')}</h2>
          <p class="chart-sub">${t('family.createHint')}</p>
        </div>
      </div>
      <form class="family-form" id="family-create-form" novalidate>
        <div class="field">
          <label class="label" for="create-family-name">${t('family.familyName')}</label>
          <input class="input" id="create-family-name" maxlength="80" autocomplete="off"
            placeholder="${t('family.familyNamePlaceholder')}" />
        </div>
        <div class="form-row">
          <div class="field">
            <label class="label" for="create-family-currency">${t('family.currency')}</label>
            <select class="select" id="create-family-currency">
              ${['BDT', 'INR', 'USD', 'EUR', 'GBP', 'SAR', 'AED', 'MYR', 'SGD'].map((code) => `<option value="${code}" ${code === defaultCurrency ? 'selected' : ''}>${escapeHtml(code)} · ${escapeHtml(currencyName(code))}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label class="label" for="create-family-budget">${t('family.monthlyBudget')} <span class="field-hint">${t('dashboard.optional')}</span></label>
            <input class="input" id="create-family-budget" inputmode="decimal" autocomplete="off" placeholder="0" />
          </div>
        </div>
        <div class="field">
          <label class="label" for="create-family-wallet">${t('family.defaultWallet')}</label>
          <select class="select" id="create-family-wallet"></select>
          <p class="field-hint">${t('family.defaultWalletHint')}</p>
        </div>
        <p class="field-error" id="create-error" role="alert" hidden></p>
        <button class="btn primary block" type="submit">${icon('plus', 18)} ${t('family.createButton')}</button>
      </form>
    </section>` : ''}`;

  wireNonMember(root, { wallets, base, entitlements });
}

function wireNonMember(root, { wallets, base, entitlements }) {
  const choose = root.querySelector('[data-auth-choose]');
  const panels = root.querySelectorAll('[data-auth-panel]');
  const showStep = (step) => {
    if (choose) choose.hidden = Boolean(step);
    panels.forEach((panel) => { panel.hidden = panel.dataset.authPanel !== step; });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  root.querySelectorAll('[data-auth-step]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.authStep === 'join') { showStep('join'); return; }
      if (canCreateFamily(entitlements)) { showStep('create'); return; }
      openPremiumSheet({ root, planCode: 'family' });
    });
  });
  root.querySelectorAll('[data-auth-back]').forEach((button) => {
    button.addEventListener('click', () => showStep(''));
  });
  root.querySelectorAll('[data-family-premium]').forEach((button) => {
    button.addEventListener('click', () => openPremiumSheet({ root, planCode: 'family' }));
  });
  const joinForm = root.querySelector('#family-join-form');
  if (joinForm) {
    joinForm.querySelector('#join-code').addEventListener('input', (event) => {
      event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    });
    joinForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const errorBox = joinForm.querySelector('#join-error');
      const code = joinForm.querySelector('#join-code').value.trim().toUpperCase();
      const walletId = joinForm.querySelector('#join-wallet').value;
      const showError = (message) => { errorBox.textContent = message; errorBox.hidden = false; };
      errorBox.hidden = true;
      if (!/^[A-Z0-9]{6}$/.test(code)) { showError(t('family.codeRequired')); return; }
      if (!walletId) { showError(t('family.walletRequired')); return; }
      if (!isOnline()) { showError(t('family.needsOnline')); return; }
      const button = joinForm.querySelector('button[type="submit"]');
      setBusy(button, true, t('family.joining'));
      try {
        await request('/api/family/invites/accept', {
          method: 'POST', body: { invite_code: code, default_wallet_id: walletId },
        });
        await syncNow({ force: true });
        toast(t('family.joined'));
        window.dispatchEvent(new Event('wp:changed'));
      } catch (error) {
        showError(error.message || t('family.joinFailed'));
        setBusy(button, false);
      }
    });
  }

  const createForm = root.querySelector('#family-create-form');
  if (!createForm) return;
  const currencySelect = createForm.querySelector('#create-family-currency');
  const walletSelect = createForm.querySelector('#create-family-wallet');
  function paintCreateWallets() {
    const currency = currencySelect.value;
    const options = wallets.filter((wallet) => walletIsEligible(wallet, currency));
    walletSelect.innerHTML = options.length
      ? walletOptions(options, options.find((wallet) => wallet.is_default)?.id || options[0]?.id)
      : `<option value="">${t('family.noMatchingWallet')}</option>`;
  }
  currencySelect.addEventListener('change', paintCreateWallets);
  paintCreateWallets();

  createForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = createForm.querySelector('#create-error');
    const name = createForm.querySelector('#create-family-name').value.trim();
    const currency = currencySelect.value;
    const budgetText = createForm.querySelector('#create-family-budget').value.trim();
    const budgetMinor = budgetText ? parseAmountToMinor(budgetText, currency) : 0;
    const walletId = walletSelect.value;
    const showError = (message) => { errorBox.textContent = message; errorBox.hidden = false; };
    errorBox.hidden = true;
    if (!name) { showError(t('family.nameRequired')); return; }
    if (!walletId) { showError(t('family.walletRequiredForCurrency', { currency })); return; }
    if (budgetMinor < 0) { showError(t('family.budgetInvalid')); return; }
    if (!isOnline()) { showError(t('family.needsOnline')); return; }
    const button = createForm.querySelector('button[type="submit"]');
    setBusy(button, true, t('family.creating'));
    try {
      await request('/api/family', {
        method: 'POST',
        body: { name, currency, monthly_budget_minor: budgetMinor, default_wallet_id: walletId },
      });
      await syncNow({ force: true });
      toast(t('family.created'));
      window.dispatchEvent(new Event('wp:changed'));
    } catch (error) {
      showError(error.message || t('family.createFailed'));
      setBusy(button, false);
    }
  });
}

/* --------------------------------- feed ---------------------------------- */

function feedHtml({ family, fam, members, base, currentUserId, writable }) {
  const rows = live(fam.transactions)
    .filter((tx) => tx.family_id === family.id)
    .sort((a, b) => Number(b.transaction_at) - Number(a.transaction_at));
  if (!rows.length) {
    return `<div class="empty">
      <div class="empty-icon">${icon('walletArrow', 24)}</div>
      <h3>${t('family.feedEmptyTitle')}</h3>
      <p>${t('family.feedEmptyBody')}</p>
      ${writable ? `<button class="btn primary" type="button" data-family-entry>${icon('plus', 16)} ${t('family.addEntry')}</button>` : ''}
    </div>`;
  }
  const categories = new Map(base.categories.map((category) => [category.id, category]));
  const grouped = new Map();
  for (const tx of rows) {
    const key = new Date(Number(tx.transaction_at)).toDateString();
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(tx);
  }
  const canEdit = (tx) => writable && (family.role === 'owner' || family.role === 'admin' || tx.created_by_user_id === currentUserId);
  return [...grouped.entries()].map(([, list]) => `
    <div class="family-day-group">
      <div class="tx-group-label"><span>${escapeHtml(fmtDate(list[0].transaction_at))}</span></div>
      <div class="family-feed-list">
        ${list.map((tx) => feedRow({ tx, family, members, categories, currentUserId, canEdit: canEdit(tx), writable })).join('')}
      </div>
    </div>`).join('');
}

function feedRow({ tx, family, members, categories, currentUserId, canEdit, writable }) {
  const amount = Number(tx.amount_minor) || 0;
  const isTransfer = tx.kind === 'transfer';
  const category = categories.get(tx.category_id) || null;
  const actorName = tx.actor_name_snapshot
    || memberName(members.find((row) => row.user_id === tx.actor_user_id));
  const counterpartyName = tx.counterparty_name_snapshot
    || memberName(members.find((row) => row.user_id === tx.counterparty_user_id));
  const delegated = !isTransfer && tx.created_by_user_id && tx.created_by_user_id !== tx.actor_user_id;
  const loggedBy = delegated ? creatorName(tx, members, currentUserId) : '';
  const color = isTransfer ? '#0f766e' : (category?.color_hex || (tx.kind === 'income' ? '#16a34a' : '#64706b'));
  const iconKey = isTransfer ? 'walletArrow' : (category?.icon_key || (tx.kind === 'income' ? 'arrowDown' : 'tag'));
  let title;
  let meta;
  if (isTransfer) {
    title = `${actorName} → ${counterpartyName}`;
    meta = tx.note ? String(tx.note) : '';
  } else {
    title = tx.category_name_snapshot || (category ? translateCategoryName(category) : t('transactions.uncategorised'));
    meta = tx.note ? String(tx.note) : '';
  }
  const isReceiver = isTransfer && tx.counterparty_user_id === currentUserId;
  const sign = isTransfer ? '' : (tx.kind === 'income' ? '+' : '−');
  return `
    <article class="card family-tx${tx.status === 'pending' ? ' is-pending' : ''}">
      <span class="tile tile-sm" style="background:${escapeHtml(color)}">${icon(iconKey, 20)}</span>
      <div class="family-tx-main">
        <div class="family-tx-title-row">
          <strong class="family-tx-title">${escapeHtml(title)}</strong>
          ${tx.status === 'pending' ? `<span class="family-badge">${t('family.pendingBadge')}</span>` : ''}
          ${isTransfer ? `<span class="family-badge family-badge-transfer">${t('family.transferBadge')}</span>` : ''}
        </div>
        <p class="family-tx-meta">
          ${isTransfer
            ? escapeHtml(meta || t('family.transferMeta'))
            : `${escapeHtml(t('family.paidBy', { name: actorName }))}${delegated ? ` · ${escapeHtml(t('family.loggedBy', { name: loggedBy }))}` : ''}${meta ? ` · ${escapeHtml(meta)}` : ''}`}
        </p>
        ${tx.receipt_key ? `<button class="btn sm family-receipt-btn" type="button" data-family-receipt="${escapeHtml(tx.id)}">${icon('receipt', 15)} ${t('family.viewReceipt')}</button>` : ''}
        ${(canEdit || (writable && isReceiver)) ? `<div class="family-tx-actions">
          ${isReceiver && writable ? `<button class="btn sm" type="button" data-family-reassign="${escapeHtml(tx.id)}">${icon('wallet', 15)} ${t('family.changeWallet')}</button>` : ''}
          ${canEdit ? `<button class="btn sm" type="button" data-family-edit="${escapeHtml(tx.id)}">${icon('edit', 15)} ${t('common.edit')}</button>` : ''}
          ${canEdit ? `<button class="btn sm danger" type="button" data-family-delete="${escapeHtml(tx.id)}">${icon('trash', 15)} ${t('common.delete')}</button>` : ''}
        </div>` : ''}
      </div>
      <span class="family-tx-amount ${isTransfer ? 'transfer' : (tx.kind === 'income' ? 'income' : 'expense')}">
        ${sign}${escapeHtml(fmtMoney(amount, { currency: family.currency }))}
      </span>
    </article>`;
}

/* ------------------------------- insights -------------------------------- */

function insightsHtml({ family, summaryData, currentUserId, writable, members }) {
  const summary = familySummary(summaryData, family.id, monthKeyOf(state.month));
  const currency = family.currency;
  const now = currentMonth();
  const canEditBudget = writable && ['owner', 'admin'].includes(family.role);
  const budgetPct = summary.budgetMinor > 0
    ? Math.min(Math.round((summary.expenseMinor / summary.budgetMinor) * 100), 999) : 0;
  const budgetRatio = summary.budgetMinor > 0 ? Math.min(summary.expenseMinor / summary.budgetMinor, 1) : 0;
  const maxMemberIncome = Math.max(1, ...summary.memberStats.map((row) => row.incomeMinor));
  const maxMemberExpense = Math.max(1, ...summary.memberStats.map((row) => row.expenseMinor));
  const categoryTotal = summary.categoryBreakdown.reduce((sum, row) => sum + row.value, 0);

  return `
    <div class="family-month-bar" role="group" aria-label="${escapeHtml(t('family.changeMonth'))}">
      <button class="icon-btn" type="button" data-family-month="-1" aria-label="${escapeHtml(t('dashboard.previousMonth'))}">${icon('arrowLeft', 16)}</button>
      <span class="family-month-label">${escapeHtml(fmtMonth(state.month.year, state.month.month))}</span>
      <button class="icon-btn" type="button" data-family-month="1" aria-label="${escapeHtml(t('dashboard.nextMonth'))}" ${isSameMonth(state.month, now) ? 'disabled' : ''}>${icon('arrowRight', 16)}</button>
    </div>

    <section class="hero hero-compact family-hero" aria-labelledby="family-net-label">
      <div class="hero-top">
        <p class="hero-label" id="family-net-label">${t('family.householdNet')}</p>
        <span class="month-pill month-pill-static">${icon('calendar', 14)}<span>${escapeHtml(fmtMonth(state.month.year, state.month.month))}</span></span>
      </div>
      <p class="hero-amount hero-amount-sm">${escapeHtml(fmtMoney(summary.netMinor, { currency }))}</p>
      <div class="hero-split">
        <div class="hero-half hero-half-income">
          <span class="glass-circle hero-arrow-income">${icon('arrowDown', 16)}</span>
          <div>
            <p class="hero-sub">${t('family.householdIncome')}</p>
            <p class="hero-sub-amount">${escapeHtml(fmtMoney(summary.incomeMinor, { currency }))}</p>
          </div>
        </div>
        <div class="hero-half hero-half-expense">
          <span class="glass-circle hero-arrow-expense">${icon('arrowUp', 16)}</span>
          <div>
            <p class="hero-sub">${t('family.householdExpense')}</p>
            <p class="hero-sub-amount">${escapeHtml(fmtMoney(summary.expenseMinor, { currency }))}</p>
          </div>
        </div>
      </div>
    </section>

    <section class="card family-budget-card" aria-labelledby="family-budget-title">
      <div class="chart-head">
        <div class="chart-title-group">
          <p class="card-title" id="family-budget-title">${t('family.budgetTitle')}</p>
          <p class="chart-sub">${summary.budgetMinor > 0
            ? escapeHtml(t('family.budgetProgress', {
              spent: fmtMoney(summary.expenseMinor, { currency }),
              budget: fmtMoney(summary.budgetMinor, { currency }),
            }))
            : t('family.noBudgetSet')}</p>
        </div>
        ${canEditBudget ? `<button class="pill-mint pressable" type="button" data-family-budget>${icon('edit', 14)} ${t('family.setBudget')}</button>` : ''}
      </div>
      ${summary.budgetMinor > 0 ? `
        <div class="bar" role="img" aria-label="${escapeHtml(t('family.budgetUsedAria', { percent: budgetPct }))}">
          <div class="bar-fill ${summary.expenseMinor > summary.budgetMinor ? 'bad' : budgetPct > 85 ? 'warn' : ''}" data-fill="${budgetRatio}"></div>
        </div>
        <p class="family-budget-note ${summary.expenseMinor > summary.budgetMinor ? 'text-expense' : ''}">
          ${summary.expenseMinor > summary.budgetMinor
            ? escapeHtml(t('family.budgetOver', { amount: fmtMoney(summary.expenseMinor - summary.budgetMinor, { currency }) }))
            : escapeHtml(t('family.budgetLeft', { amount: fmtMoney(summary.budgetMinor - summary.expenseMinor, { currency }) }))}
        </p>` : ''}
    </section>

    <section class="card family-transfers-card" aria-labelledby="family-transfers-title">
      <div class="chart-head">
        <div class="chart-title-group">
          <p class="card-title" id="family-transfers-title">${t('family.transfersTitle')}</p>
          <p class="chart-sub">${t('family.transfersSub')}</p>
        </div>
        <span class="family-total-pill">${escapeHtml(fmtMoney(summary.transferMinor, { currency }))}</span>
      </div>
      ${summary.transferPairs.length ? summary.transferPairs.map((pair) => `
        <div class="family-pair-row">
          <span class="family-pair-names">${escapeHtml(pair.fromName)} → ${escapeHtml(pair.toName)}</span>
          <span class="family-pair-amount">${escapeHtml(fmtMoney(pair.totalMinor, { currency }))} <span class="field-hint">· ${localizeDigits(pair.count)}×</span></span>
        </div>`).join('') : `<p class="field-hint">${t('family.noTransfers')}</p>`}
      <p class="field-hint">${t('family.transfersExcluded')}</p>
    </section>

    <section class="card family-members-card" aria-labelledby="family-member-breakdown-title">
      <p class="card-title" id="family-member-breakdown-title">${t('family.memberBreakdown')}</p>
      ${summary.memberStats.length ? summary.memberStats.map((row) => `
        <div class="family-member-stat">
          <div class="family-member-stat-head">
            <strong>${escapeHtml(row.name)}</strong>
            <span class="field-hint">${escapeHtml(t('family.memberNetLine', {
              income: fmtMoney(row.incomeMinor, { currency }),
              expense: fmtMoney(row.expenseMinor, { currency }),
            }))}</span>
          </div>
          <div class="family-stat-bars">
            <div class="family-stat-bar-row">
              <span>${t('family.memberIncomeShort')}</span>
              <div class="bar"><div class="bar-fill good" data-fill="${Math.max(0, Math.min(1, row.incomeMinor / maxMemberIncome))}"></div></div>
            </div>
            <div class="family-stat-bar-row">
              <span>${t('family.memberExpenseShort')}</span>
              <div class="bar"><div class="bar-fill bad" data-fill="${Math.max(0, Math.min(1, row.expenseMinor / maxMemberExpense))}"></div></div>
            </div>
          </div>
        </div>`).join('') : `<p class="field-hint">${t('family.noMembersBreakdown')}</p>`}
    </section>

    <section class="card chart-card family-category-card" aria-labelledby="family-category-title">
      <p class="card-title" id="family-category-title">${t('family.categoryBreakdown')}</p>
      ${summary.expenseMinor > 0 && summary.categoryBreakdown.length ? `
        <div class="donut-wrap">
          ${donutChart(summary.categoryBreakdown.slice(0, 6).map((row) => ({ value: row.value, color: row.colorHex })), {
            centerLabel: t('common.spent'), centerValue: fmtMoney(summary.expenseMinor, { compact: true, currency }),
          })}
          <div class="legend">
            ${summary.categoryBreakdown.slice(0, 6).map((row) => `
              <div class="legend-row">
                <span class="legend-dot" style="background:${escapeHtml(row.colorHex)}"></span>
                <span class="legend-name">${escapeHtml(translateCategoryLabel(row, summaryData.categories))}</span>
                <span class="legend-value">${escapeHtml(fmtMoney(row.value, { currency }))} · ${localizeDigits(Math.round((row.value / categoryTotal) * 100))}%</span>
              </div>`).join('')}
          </div>
        </div>` : `<p class="field-hint">${t('family.noCategorySpending')}</p>`}
    </section>

    <section class="card chart-card family-daily-card" aria-labelledby="family-daily-title">
      <div class="chart-title-group">
        <p class="card-title" id="family-daily-title">${t('family.dailyChartTitle')}</p>
        <p class="chart-sub">${t('family.dailyChartSub')}</p>
      </div>
      ${dailyChart(summary.dailySeries, currency)}
    </section>`;
}

function translateCategoryLabel(row, categories) {
  const category = (categories || []).find((item) => item.id === row.categoryId);
  if (category && category.name === row.name) return translateCategoryName(category);
  return row.name;
}

function dailyChart(series, currency) {
  const max = Math.max(1, ...series.map((day) => Math.max(day.incomeMinor, day.expenseMinor)));
  if (!series.some((day) => day.incomeMinor > 0 || day.expenseMinor > 0)) {
    return `<div class="empty family-chart-empty"><div class="empty-icon">${icon('chart', 22)}</div><p class="field-hint">${t('family.noDailyData')}</p></div>`;
  }
  const W = 320;
  const H = 150;
  const left = 8;
  const right = 8;
  const top = 12;
  const bottom = 24;
  const innerW = W - left - right;
  const innerH = H - top - bottom;
  const count = series.length || 1;
  const step = innerW / count;
  const barW = Math.max(1.2, step * 0.28);
  const bars = series.map((day, index) => {
    const x = left + index * step;
    const incomeH = (day.incomeMinor / max) * innerH;
    const expenseH = (day.expenseMinor / max) * innerH;
    const incomeY = top + innerH - incomeH;
    const expenseY = top + innerH - expenseH;
    return `${day.incomeMinor > 0 ? `<rect x="${(x + step * 0.12).toFixed(2)}" y="${incomeY.toFixed(2)}" width="${barW.toFixed(2)}" height="${Math.max(incomeH, 1).toFixed(2)}" rx="1" fill="var(--accent-primary)" />` : ''}
      ${day.expenseMinor > 0 ? `<rect x="${(x + step * 0.12 + barW + 1).toFixed(2)}" y="${expenseY.toFixed(2)}" width="${barW.toFixed(2)}" height="${Math.max(expenseH, 1).toFixed(2)}" rx="1" fill="#E53935" />` : ''}`;
  }).join('');
  const labelIndexes = [...new Set([0, Math.floor((count - 1) / 2), count - 1])];
  const labels = labelIndexes.map((index) => {
    const day = series[index]?.day;
    if (!day) return '';
    const x = left + index * step + step / 2;
    return `<text x="${x.toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="10" fill="var(--text-tertiary)">${escapeHtml(localizeDigits(String(day)))}</text>`;
  }).join('');
  return `<div class="family-daily-chart">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(t('family.dailyChartAria', { currency }))}" preserveAspectRatio="xMidYMid meet">
      <line x1="${left}" y1="${top}" x2="${W - right}" y2="${top}" stroke="var(--border-subtle)" stroke-dasharray="3 4" />
      <line x1="${left}" y1="${top + innerH / 2}" x2="${W - right}" y2="${top + innerH / 2}" stroke="var(--border-subtle)" stroke-dasharray="3 4" />
      <line x1="${left}" y1="${top + innerH}" x2="${W - right}" y2="${top + innerH}" stroke="var(--border-subtle)" />
      ${bars}${labels}
    </svg>
    <div class="family-chart-legend">
      <span><i style="background:var(--accent-primary)"></i>${t('dashboard.income')}</span>
      <span><i style="background:#E53935"></i>${t('dashboard.expense')}</span>
    </div>
  </div>`;
}

/* -------------------------------- members -------------------------------- */

function membersHtml({ family, members, me, entitlements, invites, currentUserId, writable, base }) {
  const isOwner = family.role === 'owner';
  const isAdmin = isOwner || family.role === 'admin';
  const ownWallets = live(base.wallets).filter((wallet) => walletIsEligible(wallet, family.currency));
  return `
    ${isAdmin ? `
      <section class="card family-invite-card" aria-labelledby="family-invite-title">
        <div class="chart-head">
          <div class="chart-title-group">
            <p class="card-title" id="family-invite-title">${t('family.invitesTitle')}</p>
            <p class="chart-sub">${t('family.invitesSub')}</p>
          </div>
          ${writable ? `<button class="pill-mint pressable" type="button" data-family-invite>${icon('plus', 14)} ${t('family.inviteButton')}</button>` : ''}
        </div>
        ${invites.length ? invites.map((invite) => `
          <div class="family-invite-row">
            <div class="family-invite-code">
              <strong>${escapeHtml(invite.invite_code)}</strong>
              <span class="field-hint">${invite.target_email ? escapeHtml(invite.target_email) : t('family.openCode')} · ${escapeHtml(t('family.expiresOn', { date: fmtDate(invite.expires_at, 'long') }))}</span>
            </div>
            <div class="family-invite-actions">
              <button class="btn sm" type="button" data-family-copy-invite="${escapeHtml(invite.invite_code)}">${icon('copy', 15)} ${t('family.copyCode')}</button>
              ${isAdmin ? `<button class="btn sm danger" type="button" data-family-revoke-invite="${escapeHtml(invite.id)}">${t('family.revoke')}</button>` : ''}
            </div>
          </div>`).join('') : `<p class="field-hint">${t('family.noInvites')}</p>`}
        <p class="field-hint">${t('family.inviteLimit', { count: localizeDigits(entitlements.max_family_members || 6) })}</p>
      </section>` : ''}

    <section class="card premium-mini-card" aria-label="${escapeHtml(t('premium.planTitle'))}">
      <div class="chart-head">
        <div class="chart-title-group">
          <p class="card-title">${t('premium.planTitle')}</p>
          <p class="chart-sub">${escapeHtml(t('premium.currentPlan', { plan: planLabel(entitlements) }))}</p>
        </div>
        <button class="pill-mint pressable" type="button" data-family-premium>${icon('sparkles', 14)} ${t('premium.openButton')}</button>
      </div>
    </section>

    <div class="family-member-list">
      ${members.map((member) => {
        const self = member.user_id === currentUserId;
        const name = memberName(member);
        const isTargetOwner = member.role === 'owner';
        const canRemove = !self && !isTargetOwner && isAdmin && (isOwner || member.role === 'member');
        const canRole = !self && !isTargetOwner && isOwner && (member.role === 'admin' || member.role === 'member');
        return `
          <article class="card family-member-card${self ? ' is-self' : ''}">
            <span class="family-avatar">${escapeHtml(name.charAt(0).toUpperCase())}</span>
            <div class="family-member-body">
              <div class="family-member-head">
                <strong>${escapeHtml(name)}</strong>
                <span class="family-role-pill role-${escapeHtml(member.role || 'member')}">${escapeHtml(t(`family.role.${member.role || 'member'}`))}</span>
                ${self ? `<span class="family-badge">${t('family.you')}</span>` : ''}
              </div>
              <p class="family-tx-meta">${escapeHtml(t(`family.roleHint.${member.role || 'member'}`))}${Number(member.allow_delegate_entry) ? ` · ${escapeHtml(t('family.delegateOn'))}` : ''}</p>

              ${self ? `
                <div class="family-self-settings">
                  <div class="field">
                    <label class="label" for="member-default-wallet">${t('family.defaultWallet')}</label>
                    <select class="select" id="member-default-wallet" data-family-self-wallet>
                      ${ownWallets.length ? walletOptions(ownWallets, member.default_wallet_id || '') : `<option value="">${t('family.noMatchingWallet')}</option>`}
                    </select>
                    <p class="field-hint">${t('family.defaultWalletHint')}</p>
                  </div>
                  <label class="family-toggle-row">
                    <input type="checkbox" data-family-delegate-toggle ${Number(member.allow_delegate_entry) ? 'checked' : ''} ${!writable ? 'disabled' : ''} />
                    <span>
                      <strong>${t('family.allowDelegate')}</strong>
                      <span class="field-hint">${t('family.allowDelegateHint')}</span>
                    </span>
                  </label>
                  ${!isTargetOwner ? `<button class="btn sm danger" type="button" data-family-leave>${icon('arrowLeft', 15)} ${t('family.leave')}</button>` : ''}
                </div>` : ''}

              ${(canRemove || canRole) ? `<div class="family-tx-actions">
                ${canRole ? `<button class="btn sm" type="button" data-family-role="${member.role === 'admin' ? 'member' : 'admin'}" data-member-id="${escapeHtml(member.user_id)}">${icon('settings', 15)} ${escapeHtml(member.role === 'admin' ? t('family.makeMember') : t('family.makeAdmin'))}</button>` : ''}
                ${canRemove ? `<button class="btn sm danger" type="button" data-family-remove-member="${escapeHtml(member.user_id)}">${icon('trash', 15)} ${t('family.removeMember')}</button>` : ''}
              </div>` : ''}
            </div>
          </article>`;
      }).join('')}
    </div>`;
}

/* -------------------------------- wiring --------------------------------- */

function wireLockedFamily(root, ctx) {
  const { base, fam, family, members, currentUserId } = ctx;
  root.querySelector('#family-switch')?.addEventListener('change', (event) => {
    state.familyId = event.target.value;
    render(root);
  });
  root.querySelectorAll('[data-family-premium]').forEach((button) => {
    button.addEventListener('click', () => openPremiumSheet({ root, planCode: 'family' }));
  });
  root.querySelectorAll('[data-family-export]').forEach((button) => {
    button.addEventListener('click', () => openFamilyExportSheet({ family, fam, base, members }));
  });
  root.querySelectorAll('[data-family-delete-family]').forEach((button) => {
    button.addEventListener('click', () => deleteFamilyFlow({ root, family }));
  });
  root.querySelectorAll('[data-family-leave]').forEach((button) => {
    button.addEventListener('click', async () => {
      const { confirmSheet } = await import('../ui.js');
      const ok = await confirmSheet({
        title: t('family.leaveTitle'), message: t('family.leaveMessage'),
        confirmLabel: t('family.leave'), danger: true,
      });
      if (!ok) return;
      try {
        await queueFamilyMemberUpdate({
          familyId: family.id, memberUserId: currentUserId, data: { leave: true, status: 'left' },
        });
        toast(t(isOnline() ? 'family.left' : 'family.leftQueued'));
        window.dispatchEvent(new Event('wp:changed'));
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });
}

async function deleteFamilyFlow({ root, family }) {
  const { confirmSheet } = await import('../ui.js');
  const ok = await confirmSheet({
    title: t('family.deleteFamilyTitle'), message: t('family.deleteFamilyMessage'),
    confirmLabel: t('family.deleteFamily'), danger: true,
  });
  if (!ok) return;
  if (!isOnline()) { toast(t('family.needsOnline'), 'error'); return; }
  try {
    await request(`/api/family/${encodeURIComponent(family.id)}`, { method: 'DELETE' });
    const queue = await getFamilyQueue();
    const seqs = queue
      .filter((item) => (item.action || item)?.family_id === family.id)
      .map((item) => item.seq);
    if (seqs.length) await removeFamilyQueueItems(seqs);
    await removeFamilyLocal(family.id);
    if (state.familyId === family.id) state.familyId = null;
    state.tab = 'feed';
    await syncNow();
    toast(t('family.deletedFamily'));
    const { navigate } = await import('../router.js');
    navigate('/');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function wireFamily(root, ctx) {
  const { base, fam, families, family, members, me, entitlements, invites, currentUserId, writable } = ctx;
  const allWallets = live(base.wallets);

  root.querySelector('#family-switch')?.addEventListener('change', (event) => {
    state.familyId = event.target.value;
    render(root);
  });

  root.querySelectorAll('[data-family-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      state.tab = button.dataset.familyTab;
      render(root);
    });
  });

  root.querySelectorAll('[data-family-entry]').forEach((button) => {
    button.addEventListener('click', () => openEntrySheet({
      type: 'expense', defaults: { family_id: family.id, familyMode: 'family-expense' },
    }));
  });
  root.querySelectorAll('[data-family-transfer]').forEach((button) => {
    button.addEventListener('click', () => openEntrySheet({
      type: 'transfer', defaults: { family_id: family.id, familyMode: 'family-transfer' },
    }));
  });

  root.querySelectorAll('[data-family-month]').forEach((button) => {
    button.addEventListener('click', () => {
      const next = shiftMonth(state.month, Number(button.dataset.familyMonth));
      const now = currentMonth();
      if (next.year > now.year || (next.year === now.year && next.month > now.month)) return;
      state.month = next;
      render(root);
    });
  });

  root.querySelectorAll('[data-family-edit]').forEach((button) => {
    button.addEventListener('click', () => {
      const tx = live(fam.transactions).find((row) => row.id === button.dataset.familyEdit);
      if (tx) openFamilyEditSheet({ tx, family, base, members, root });
    });
  });

  root.querySelectorAll('[data-family-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const tx = live(fam.transactions).find((row) => row.id === button.dataset.familyDelete);
      if (!tx) return;
      const { confirmSheet } = await import('../ui.js');
      const ok = await confirmSheet({
        title: t('family.deleteTitle'), message: t('family.deleteMessage'),
        confirmLabel: t('common.delete'), danger: true,
      });
      if (!ok) return;
      try {
        await queueFamilyDelete({ familyId: family.id, txId: tx.id });
        toast(t('family.entryDeleted'));
        window.dispatchEvent(new Event('wp:changed'));
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-family-reassign]').forEach((button) => {
    button.addEventListener('click', () => {
      const tx = live(fam.transactions).find((row) => row.id === button.dataset.familyReassign);
      if (tx) openFamilyReassignSheet({ tx, family, wallets: allWallets, root });
    });
  });

  root.querySelectorAll('[data-family-receipt]').forEach((button) => {
    button.addEventListener('click', () => {
      const tx = live(fam.transactions).find((row) => row.id === button.dataset.familyReceipt);
      if (tx) openFamilyReceiptSheet(tx);
    });
  });

  root.querySelector('[data-family-budget]')?.addEventListener('click', () => openFamilyBudgetSheet({ family, root }));
  root.querySelectorAll('[data-family-premium]').forEach((button) => {
    button.addEventListener('click', () => openPremiumSheet({ root, planCode: 'family' }));
  });
  root.querySelectorAll('[data-family-export]').forEach((button) => {
    button.addEventListener('click', () => openFamilyExportSheet({ family, fam, base, members }));
  });

  root.querySelector('[data-family-invite]')?.addEventListener('click', () => openFamilyInviteSheet({
    family, root, writable: writable || family.can_write === 1,
  }));

  root.querySelectorAll('[data-family-copy-invite]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.familyCopyInvite);
        toast(t('family.codeCopied'));
      } catch { toast(button.dataset.familyCopyInvite); }
    });
  });

  root.querySelectorAll('[data-family-revoke-invite]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!isOnline()) { toast(t('family.needsOnline'), 'error'); return; }
      const inviteId = button.dataset.familyRevokeInvite;
      button.disabled = true;
      try {
        await request(`/api/family/${encodeURIComponent(family.id)}/invites/${encodeURIComponent(inviteId)}`, { method: 'DELETE' });
        await syncNow();
        toast(t('family.inviteRevoked'));
        window.dispatchEvent(new Event('wp:changed'));
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    });
  });

  root.querySelector('[data-family-self-wallet]')?.addEventListener('change', async (event) => {
    const walletId = event.target.value;
    if (!walletId || !currentUserId) return;
    try {
      await queueFamilyMemberUpdate({
        familyId: family.id, memberUserId: currentUserId, data: { default_wallet_id: walletId },
      });
      toast(t(isOnline() ? 'family.preferenceSaved' : 'family.preferenceQueued'));
      window.dispatchEvent(new Event('wp:changed'));
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  root.querySelector('[data-family-delegate-toggle]')?.addEventListener('change', async (event) => {
    try {
      await queueFamilyMemberUpdate({
        familyId: family.id, memberUserId: currentUserId,
        data: { allow_delegate_entry: event.target.checked ? 1 : 0 },
      });
      toast(t(isOnline() ? 'family.preferenceSaved' : 'family.preferenceQueued'));
      window.dispatchEvent(new Event('wp:changed'));
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  root.querySelector('[data-family-leave]')?.addEventListener('click', async () => {
    const { confirmSheet } = await import('../ui.js');
    const ok = await confirmSheet({
      title: t('family.leaveTitle'), message: t('family.leaveMessage'),
      confirmLabel: t('family.leave'), danger: true,
    });
    if (!ok) return;
    try {
      await queueFamilyMemberUpdate({
        familyId: family.id, memberUserId: currentUserId, data: { leave: true, status: 'left' },
      });
      toast(t(isOnline() ? 'family.left' : 'family.leftQueued'));
      window.dispatchEvent(new Event('wp:changed'));
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  root.querySelectorAll('[data-family-role]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!isOnline()) { toast(t('family.needsOnline'), 'error'); return; }
      button.disabled = true;
      try {
        await request(`/api/family/${encodeURIComponent(family.id)}/members/${encodeURIComponent(button.dataset.memberId)}`, {
          method: 'PATCH', body: { role: button.dataset.familyRole },
        });
        await syncNow();
        toast(t('family.roleUpdated'));
        window.dispatchEvent(new Event('wp:changed'));
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    });
  });

  root.querySelectorAll('[data-family-remove-member]').forEach((button) => {
    button.addEventListener('click', async () => {
      const { confirmSheet } = await import('../ui.js');
      const ok = await confirmSheet({
        title: t('family.removeTitle'), message: t('family.removeMessage'),
        confirmLabel: t('family.removeMember'), danger: true,
      });
      if (!ok) return;
      if (!isOnline()) { toast(t('family.needsOnline'), 'error'); return; }
      button.disabled = true;
      try {
        await request(`/api/family/${encodeURIComponent(family.id)}/members/${encodeURIComponent(button.dataset.familyRemoveMember)}`, {
          method: 'PATCH', body: { status: 'removed' },
        });
        await syncNow();
        toast(t('family.memberRemoved'));
        window.dispatchEvent(new Event('wp:changed'));
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    });
  });
}

/* --------------------------------- sheets -------------------------------- */

function openFamilyEditSheet({ tx, family, base, members, root }) {
  const isTransfer = tx.kind === 'transfer';
  const currentUserId = getActiveUserId();
  const actorSelf = tx.actor_user_id === currentUserId;
  const wallets = live(base.wallets).filter((wallet) => walletIsEligible(wallet, family.currency));
  const categories = base.categories.filter((category) => category.type === (tx.kind === 'income' ? 'income' : 'expense'));
  let categoryOptions = categories.map((category) => `<option value="${escapeHtml(category.id)}" ${category.id === tx.category_id ? 'selected' : ''}>${escapeHtml(translateCategoryName(category))}</option>`).join('');
  if (!isTransfer && tx.category_id && !categories.some((category) => category.id === tx.category_id)) {
    categoryOptions = `<option value="${escapeHtml(tx.category_id)}" selected>${escapeHtml(tx.category_name_snapshot || tx.category_id)}</option>${categoryOptions}`;
  }
  openSheet({
    title: t('family.editTitle'),
    render: () => `
      <div class="sheet-head">
        <div>
          <p class="field-hint">${escapeHtml(fmtDate(tx.transaction_at, 'long'))}</p>
          <h2 class="sheet-title">${t('family.editTitle')}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="family-edit-amount">${t('common.amount')}</label>
          <input class="input" id="family-edit-amount" inputmode="decimal" autocomplete="off"
            value="${escapeHtml(minorText(tx.amount_minor, family.currency))}" />
        </div>
        ${!isTransfer ? `<div class="field">
          <label class="label" for="family-edit-category">${t('entry.category')}</label>
          <select class="select" id="family-edit-category">${categoryOptions}</select>
        </div>` : ''}
        ${isTransfer && actorSelf && wallets.length ? `<div class="field">
          <label class="label" for="family-edit-wallet">${t('entry.fromWallet')}</label>
          <select class="select" id="family-edit-wallet">${walletOptions(wallets, tx.actor_wallet_id || '')}</select>
        </div>` : ''}
        <div class="field">
          <label class="label" for="family-edit-note">${t('entry.note')}</label>
          <input class="input" id="family-edit-note" maxlength="500" autocomplete="off" value="${escapeHtml(tx.note || '')}" />
        </div>
        <div class="field">
          <label class="label" for="family-edit-date">${t('entry.date')}</label>
          <input class="input" id="family-edit-date" type="date" value="${todayInputValue(tx.transaction_at)}" />
        </div>
        <p class="field-error" id="family-edit-error" role="alert" hidden></p>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('common.save')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const errorBox = sheet.querySelector('#family-edit-error');
        const amount = parseAmountToMinor(sheet.querySelector('#family-edit-amount').value.trim(), family.currency);
        if (amount <= 0) { errorBox.textContent = t('family.amountPositive'); errorBox.hidden = false; return; }
        const updates = {
          amount_minor: amount,
          note: sheet.querySelector('#family-edit-note').value.trim(),
          transaction_at: inputValueToMs(sheet.querySelector('#family-edit-date').value, tx.transaction_at),
        };
        if (!isTransfer) {
          const categoryId = sheet.querySelector('#family-edit-category').value;
          const category = categories.find((row) => row.id === categoryId);
          updates.category_id = categoryId;
          updates.category_name_snapshot = category ? category.name : (tx.category_name_snapshot || null);
        }
        const walletId = sheet.querySelector('#family-edit-wallet')?.value;
        if (isTransfer && actorSelf && walletId) updates.wallet_id = walletId;
        setBusy(button, true);
        try {
          await applyFamilyUpdate({ familyId: family.id, tx, updates });
          close();
          toast(t('family.entryUpdated'));
          window.dispatchEvent(new Event('wp:changed'));
        } catch (error) {
          errorBox.textContent = error.message;
          errorBox.hidden = false;
          setBusy(button, false);
        }
      });
    },
  });
}

function openFamilyReassignSheet({ tx, family, wallets, root }) {
  const currentUserId = getActiveUserId();
  const eligible = wallets.filter((wallet) => walletIsEligible(wallet, family.currency));
  if (!eligible.length) {
    toast(t('family.noMatchingWallet'), 'error');
    return;
  }
  openSheet({
    title: t('family.reassignTitle'),
    render: () => `
      <div class="sheet-head">
        <div>
          <h2 class="sheet-title">${t('family.reassignTitle')}</h2>
          <p class="field-hint">${t('family.reassignHint')}</p>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="family-reassign-wallet">${t('family.newReceivingWallet')}</label>
          <select class="select" id="family-reassign-wallet">
            ${walletOptions(eligible, tx.counterparty_wallet_id || eligible.find((wallet) => wallet.is_default)?.id || eligible[0].id)}
          </select>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('common.save')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const walletId = sheet.querySelector('#family-reassign-wallet').value;
        if (!walletId) return;
        setBusy(button, true);
        try {
          await queueFamilyReassign({
            familyId: family.id, txId: tx.id, walletId,
          });
          close();
          toast(t('family.reassigned'));
          window.dispatchEvent(new Event('wp:changed'));
        } catch (error) {
          toast(error.message, 'error');
          setBusy(button, false);
        }
      });
    },
  });
}

async function openFamilyReceiptSheet(tx) {
  if (!tx.receipt_key) return;
  let url = null;
  try {
    if (tx.receipt_key.startsWith('loc_')) {
      const local = await getLocalFile(tx.receipt_key);
      if (local) url = URL.createObjectURL(local.blob);
    } else {
      url = await receiptObjectUrl(tx.receipt_key);
    }
  } catch { url = null; }
  if (openReceiptObjectUrl) URL.revokeObjectURL(openReceiptObjectUrl);
  openReceiptObjectUrl = tx.receipt_key.startsWith('loc_') ? url : null;
  if (!url) { toast(t('family.receiptUnavailable'), 'error'); return; }
  openSheet({
    title: t('family.receiptTitle'),
    render: () => `
      <div class="sheet-head">
        <h2 class="sheet-title">${t('family.receiptTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <img class="receipt-image" src="${escapeHtml(url)}" alt="${t('entry.receiptAlt')}" />
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.close')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
    },
  });
}

function openFamilyBudgetSheet({ family, root }) {
  const currency = family.currency;
  openSheet({
    title: t('family.budgetTitle'),
    render: () => `
      <div class="sheet-head">
        <h2 class="sheet-title">${t('family.budgetTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="family-budget-input">${t('family.monthlyBudget')}</label>
          <input class="input" id="family-budget-input" inputmode="decimal" autocomplete="off"
            value="${escapeHtml(minorText(family.monthly_budget_minor || 0, currency))}" />
          <p class="field-hint">${t('family.budgetSheetHint')}</p>
        </div>
        <p class="field-error" id="family-budget-error" role="alert" hidden></p>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('common.save')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const errorBox = sheet.querySelector('#family-budget-error');
        const value = sheet.querySelector('#family-budget-input').value.trim();
        const minor = value ? parseAmountToMinor(value, currency) : 0;
        if (minor < 0) { errorBox.textContent = t('family.budgetInvalid'); errorBox.hidden = false; return; }
        if (!isOnline()) { errorBox.textContent = t('family.needsOnline'); errorBox.hidden = false; return; }
        setBusy(button, true);
        try {
          await request(`/api/family/${encodeURIComponent(family.id)}`, {
            method: 'PATCH', body: { monthly_budget_minor: minor },
          });
          await syncNow();
          close();
          toast(t('family.budgetSaved'));
          window.dispatchEvent(new Event('wp:changed'));
        } catch (error) {
          errorBox.textContent = error.message;
          errorBox.hidden = false;
          setBusy(button, false);
        }
      });
    },
  });
}

/* ------------------------------- export ---------------------------------- */

async function downloadFamilyFile(filename, content, type) {
  try {
    await downloadBlobFile(filename, content, type);
    return true;
  } catch (error) {
    console.error('Family download failed', error);
    toast(error.message || t('common.error'), 'error');
    return false;
  }
}

function familyExportRows({ family, fam, members, base }) {
  const categories = new Map((base.categories || []).map((category) => [category.id, category]));
  const currency = family.currency || 'BDT';
  const decimals = currencyInfo(currency).decimals;
  const rows = live(fam.transactions)
    .filter((tx) => tx.family_id === family.id)
    .sort((a, b) => Number(a.transaction_at) - Number(b.transaction_at));
  return rows.map((tx) => {
    const actor = tx.actor_name_snapshot
      || memberName(members.find((member) => member.user_id === tx.actor_user_id));
    const counterparty = tx.counterparty_name_snapshot
      || memberName(members.find((member) => member.user_id === tx.counterparty_user_id));
    const isTransfer = tx.kind === 'transfer';
    const category = categories.get(tx.category_id) || null;
    const categoryLabel = isTransfer
      ? `${actor} → ${counterparty}`
      : (tx.category_name_snapshot || (category ? translateCategoryName(category) : t('transactions.uncategorised')));
    return {
      date: new Date(Number(tx.transaction_at)).toISOString().slice(0, 10),
      type: isTransfer ? t('family.transferBadge') : tx.kind === 'income' ? t('settings.typeIncome') : t('settings.typeExpense'),
      member: actor,
      category: categoryLabel,
      amount: ((Number(tx.amount_minor) || 0) / 10 ** decimals).toFixed(decimals),
      currency,
      note: tx.note || '',
    };
  });
}

function familyExportHeaders() {
  return [
    t('settings.reportDate'), t('settings.reportType'), t('family.exportMember'),
    t('family.exportCategory'), t('settings.reportAmount'), t('settings.reportCurrency'),
    t('settings.reportNote'),
  ];
}

function familyExportLine(row) {
  return [row.date, row.type, row.member, row.category, row.amount, row.currency, row.note];
}

async function exportFamilyCsv(rows) {
  const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const lines = [familyExportHeaders().map(csvCell).join(',')];
  for (const row of rows) lines.push(familyExportLine(row).map(csvCell).join(','));
  if (await downloadFamilyFile(
    `${t('family.exportFilePrefix')}-${todayInputValue()}.csv`,
    '\ufeff' + lines.join('\r\n'),
    'text/csv;charset=utf-8',
  )) {
    toast(t('family.csvDownloaded'));
  }
}

async function exportFamilyExcel({ family, rows }) {
  const cell = (value, style = 'body', numeric = false) => `<Cell ss:StyleID="${style}"><Data ss:Type="${numeric ? 'Number' : 'String'}">${escapeHtml(String(value ?? ''))}</Data></Cell>`;
  const line = (values) => `<Row>${values.join('')}</Row>`;
  const head = line(familyExportHeaders().map((value) => cell(value, 'head')));
  const body = rows.map((row) => line([
    cell(row.date), cell(row.type), cell(row.member), cell(row.category),
    cell(row.amount, 'body', true), cell(row.currency), cell(row.note),
  ])).join('\n   ');
  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="title"><Font ss:Bold="1" ss:Size="14"/></Style>
  <Style ss:ID="head"><Font ss:Bold="1"/><Interior ss:Color="#FBF0D9" ss:Pattern="Solid"/></Style>
  <Style ss:ID="body"/>
 </Styles>
 <Worksheet ss:Name="WalletFamily">
  <Table>
   ${line([cell(`${family.name} — ${t('family.exportTitle')}`, 'title')])}
   ${head}
   ${body}
  </Table>
 </Worksheet>
</Workbook>`;
  if (await downloadFamilyFile(
    `${t('family.exportFilePrefix')}-${todayInputValue()}.xls`,
    xml, 'application/vnd.ms-excel',
  )) {
    toast(t('family.excelDownloaded'));
  }
}

async function exportFamilyPdf({ family, rows }) {
  const head = [
    t('settings.reportDate'), t('settings.reportType'), t('family.exportMember'),
    t('family.exportCategory'), t('settings.reportAmount'), t('settings.reportNote'),
  ].map((value, index) => `<th${index === 4 ? ' class="num"' : ''}>${escapeHtml(value)}</th>`).join('');
  const body = rows.map((row) => `<tr>
    <td>${escapeHtml(row.date)}</td>
    <td>${escapeHtml(row.type)}</td>
    <td>${escapeHtml(row.member)}</td>
    <td>${escapeHtml(row.category)}</td>
    <td class="num">${escapeHtml(row.currency + ' ' + row.amount)}</td>
    <td>${escapeHtml(row.note)}</td>
  </tr>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(family.name)} — ${escapeHtml(t('family.exportTitle'))}</title>
  <style>
    body { font: 12px/1.5 -apple-system, Segoe UI, Roboto, sans-serif; color: #1E2422; padding: 28px; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    p.meta { color: #64706B; margin: 0 0 18px; }
    table { width: 100%; border-collapse: collapse; }
    tr { page-break-inside: avoid; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #E8ECEA; }
    th { background: #FBF0D9; color: #8A5A00; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
    td.num, th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
    @media print { body { padding: 0; } }
  </style></head><body>
  <h1>${escapeHtml(family.name)}</h1>
  <p class="meta">${escapeHtml(t('family.exportTitle'))} · ${escapeHtml(todayInputValue())} · ${escapeHtml(localizeDigits(String(rows.length)))}</p>
  <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
  </body></html>`;
  try {
    const filename = `${t('family.exportFilePrefix')}-${todayInputValue()}.pdf`;
    const mode = await exportHtmlReport(html, filename);
    if (mode === 'blocked') toast(t('settings.pdfBlocked'), 'error');
    else if (mode === 'downloaded') toast(t('family.pdfDownloaded'));
    else toast(t('family.pdfReady'));
  } catch (error) {
    console.error('Family PDF export failed', error);
    toast(t('common.error'), 'error');
  }
}

function openFamilyExportSheet({ family, fam, base, members }) {
  const rows = familyExportRows({ family, fam, members, base });
  const data = { family, rows };
  const option = (format, title, sub, color) => `
    <button class="export-option" type="button" data-format="${format}">
      <span class="setting-icon setting-icon-${color}">${icon('file', 20)}</span>
      <span class="setting-main"><span class="setting-title">${title}</span><span class="setting-sub">${sub}</span></span>
      <span class="setting-chevron">${icon('chevronRight', 18)}</span>
    </button>`;
  openSheet({
    title: t('family.exportTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(t('family.exportTitle'))}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <p class="sheet-hint">${escapeHtml(t('family.exportHint'))}</p>
        ${rows.length ? `<div class="export-list">
          ${option('csv', 'CSV', t('settings.csvSub'), 'mint')}
          ${option('xls', t('settings.excelName'), t('settings.excelSub'), 'blue')}
          ${option('pdf', t('settings.pdfName'), t('settings.pdfSub'), 'plum')}
        </div>` : `<p class="field-hint">${escapeHtml(t('family.exportEmpty'))}</p>`}
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelectorAll('[data-format]').forEach((button) => {
        button.addEventListener('click', () => {
          const format = button.dataset.format;
          close();
          if (format === 'csv') exportFamilyCsv(data.rows);
          else if (format === 'xls') exportFamilyExcel(data);
          else exportFamilyPdf(data);
        });
      });
    },
  });
}

export async function openPremiumSheet({ root, planCode = 'bundle' }) {
  const loadInfo = async () => {
    let plans = await getMeta('plans_cache', []);
    let payment = await getMeta('payment_config', {});
    let orders = await getMeta('subscription_orders_cache', []);
    if (isOnline()) {
      await refreshPremiumCache();
      plans = await getMeta('plans_cache', plans);
      payment = await getMeta('payment_config', payment);
      orders = await getMeta('subscription_orders_cache', orders);
    }
    return {
      plans: Array.isArray(plans) ? plans : [],
      payment: payment && typeof payment === 'object' ? payment : {},
      orders: Array.isArray(orders) ? orders : [],
      entitlements: await getMeta('entitlements', null),
    };
  };
  const info = await loadInfo();
  const fallbackPlans = {
    family: { code: 'family', name_en: 'WalletFamily', price_minor: 19900, currency: 'BDT', billing_days: 30, max_family_members: 6 },
    trip: { code: 'trip', name_en: 'WalletTrip', price_minor: 19900, currency: 'BDT', billing_days: 30, max_family_members: 0 },
    bundle: { code: 'bundle', name_en: 'WalletPremium Bundle', price_minor: 34900, currency: 'BDT', billing_days: 30, max_family_members: 6 },
  };
  const paidPlans = info.plans.filter((row) => row.code !== 'free' && Number(row.price_minor) > 0);
  const normalizePlan = (row) => {
    const fallback = fallbackPlans[row.code] || fallbackPlans.family;
    if (!Number(row.price_minor) || Number(row.price_minor) <= 0) {
      return { ...row, ...fallback, code: row.code || fallback.code };
    }
    return row;
  };
  const options = (paidPlans.length ? paidPlans : Object.values(fallbackPlans)).map(normalizePlan);
  const chosenCode = fallbackPlans[planCode] ? planCode : 'bundle';
  let plan = options.find((row) => row.code === chosenCode)
    || options.find((row) => row.code === 'bundle')
    || options.find((row) => row.code === 'family')
    || options[0]
    || fallbackPlans.bundle;
  const payment = info.payment;
  const orders = info.orders;
  const entitlements = info.entitlements;
  const planName = (code) => code === 'family' ? t('plans.familyName')
    : code === 'trip' ? t('plans.tripName')
      : code === 'bundle' ? t('plans.bundleName') : t('premium.planName');
  const featureKeys = (code) => (code === 'trip'
    ? ['premium.tripFeature1', 'premium.tripFeature2', 'premium.tripFeature3', 'premium.tripFeature4']
    : code === 'bundle'
      ? [
          'premium.feature1', 'premium.feature2', 'premium.feature3', 'premium.feature4', 'premium.feature5', 'premium.feature6',
          'premium.tripFeature1', 'premium.tripFeature2', 'premium.tripFeature3', 'premium.tripFeature4',
          'premium.walletnerFeature',
        ]
      : ['premium.feature1', 'premium.feature2', 'premium.feature3', 'premium.feature4', 'premium.feature5', 'premium.feature6']);
  const taglineKey = (code) => (code === 'trip'
    ? 'premium.tripTagline'
    : code === 'bundle' ? 'premium.bundleTagline' : 'premium.familyTagline');
  const planIcon = (code) => (code === 'trip' ? 'plane' : code === 'family' ? 'family' : 'sparkles');
  const planCurrency = (row = plan) => row.currency || 'BDT';
  const billingDaysFor = (row = plan) => Math.max(1, Number(row.billing_days || 30));
  const durations = [1, 3, 12];
  const monthLabel = (months) => (months === 1
    ? t('premium.monthOne')
    : t('premium.months', { count: localizeDigits(months) }));
  const methodLabel = (method) => t(`premium.method.${method}`);
  let selectedMonths = 1;
  let selectedMethod = payment.bkash_number || !payment.nagad_number ? 'bkash' : 'nagad';

  // Paid (or admin free-premium) users get a dedicated member page instead of
  // the purchase flow.
  const isPremiumMember = Boolean(entitlements && (
    entitlements.free_premium === true
    || (entitlements.plan_code && entitlements.plan_code !== 'free'
      && ['active', 'grace'].includes(entitlements.status))
  ));
  if (isPremiumMember) {
    const isFreeAccess = entitlements.free_premium === true;
    const memberPlanCode = entitlements.plan_code === 'trip' ? 'trip'
      : entitlements.plan_code === 'family' ? 'family' : 'bundle';
    const memberPlanName = planName(memberPlanCode);
    const expiresAt = Number(entitlements.expires_at || 0);
    const validityText = expiresAt
      ? fmtDate(expiresAt, 'long')
      : (isFreeAccess ? t('premium.memberNoExpiry') : t('premium.memberActive'));
    openSheet({
      title: t('premium.memberTopTitle'),
      fullscreen: true,
      className: 'premium-full-sheet premium-member-sheet',
      render: () => `
        <div class="sheet-head">
          <h2 class="sheet-title">${escapeHtml(t('premium.memberTopTitle'))}</h2>
          <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
        </div>
        <div class="sheet-body premium-sheet premium-member-body">
          <section class="premium-member-hero">
            <p class="premium-member-eyebrow">${icon('check', 13)} ${escapeHtml(isFreeAccess ? t('premium.memberFreeAccess') : t('premium.memberActive'))}</p>
            <div class="premium-member-hero-row">
              <div class="premium-member-hero-text">
                <h1 class="premium-member-title">${escapeHtml(t('premium.memberCongrats'))}</h1>
                <p class="premium-member-sub">${escapeHtml(t('premium.memberCongratsBody'))}</p>
              </div>
              <span class="premium-member-seal" aria-hidden="true"><img src="/icons/icon-premium-gold.png" alt="" width="42" height="42" /></span>
            </div>
            <div class="premium-member-plan">
              <span class="premium-member-plan-icon" aria-hidden="true"><img src="/icons/icon-premium-gold.png" alt="" width="24" height="24" /></span>
              <div>
                <strong>${escapeHtml(memberPlanName)}</strong>
                <span>${escapeHtml(t('premium.memberPlanActive'))}</span>
              </div>
              <span class="premium-member-active-badge">${escapeHtml(t('premium.memberBadge'))}</span>
            </div>
          </section>

          <section class="premium-member-card">
            <h2 class="premium-member-card-title">${escapeHtml(t('premium.memberIncluded'))}</h2>
            <ul class="premium-member-features">
              ${featureKeys('bundle').map((key, index) => `<li style="--feature-index:${index}">
                <span class="premium-member-check" aria-hidden="true">${icon('check', 14)}</span>
                <span>${escapeHtml(t(key, { members: localizeDigits(entitlements.max_family_members || 6) }))}</span>
              </li>`).join('')}
            </ul>
          </section>

          <section class="premium-member-meta">
            <div>
              <span>${escapeHtml(t('premium.memberStatusLabel'))}</span>
              <strong>${escapeHtml(t('premium.memberBadge'))}</strong>
            </div>
            <div>
              <span>${escapeHtml(t('premium.memberValidity'))}</span>
              <strong>${escapeHtml(validityText)}</strong>
            </div>
          </section>
          ${isFreeAccess ? `<p class="premium-member-note">${icon('info', 15)} ${escapeHtml(t('premium.memberFreeNote'))}</p>` : ''}

          <div class="premium-member-actions">
            <button class="btn primary" type="button" data-member-go="/family">${icon('family', 17)} ${escapeHtml(t('premium.memberOpenFamily'))}</button>
            <button class="btn primary" type="button" data-member-go="/trips">${icon('plane', 17)} ${escapeHtml(t('premium.memberOpenTrips'))}</button>
            <button class="btn ghost premium-member-close" type="button" data-act="close">${escapeHtml(t('common.close'))}</button>
          </div>
        </div>`,
      mount: (sheet, close) => {
        sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
        sheet.querySelectorAll('[data-member-go]').forEach((button) => {
          button.addEventListener('click', () => {
            const target = button.dataset.memberGo || '/';
            close();
            navigate(target);
          });
        });
      },
    });
    return;
  }

  function instructionsHtml(months, method, row = plan) {
    const amount = fmtMoney(Number(row.price_minor) * months, { currency: planCurrency(row) });
    const number = method === 'bkash' ? payment.bkash_number : method === 'nagad' ? payment.nagad_number : '';
    const support = payment.support_email || t('premium.supportFallback');
    let body;
    if (method === 'bank') {
      body = t('premium.bankInstructions', { email: support });
    } else if (number) {
      body = t('premium.sendToNumber', {
        amount, method: methodLabel(method), number,
      });
    } else {
      body = `${t('premium.noNumber')} ${t('premium.contactSupport', { email: support })}`;
    }
    return `<strong>${escapeHtml(t('premium.payAmount', { amount }))}</strong><p>${escapeHtml(body)}</p>
      ${number ? `<button class="btn sm premium-copy-btn" type="button" data-copy-number="${escapeHtml(number)}">${icon('copy', 15)} ${escapeHtml(t('premium.copyNumber'))}</button>` : ''}`;
  }

  function planCardHtml(row) {
    const currency = planCurrency(row);
    return `
      <div class="premium-plan-head">
        <span class="tile tile-teal">${icon(planIcon(row.code), 22)}</span>
        <div>
          <h3>${escapeHtml(planName(row.code))}</h3>
          <p class="field-hint">${escapeHtml(t(taglineKey(row.code)))}</p>
        </div>
      </div>
      <p class="premium-price">${escapeHtml(fmtMoney(Number(row.price_minor), { currency }))}<span>${escapeHtml(t('premium.perMonth'))}</span></p>
      <p class="field-hint">${escapeHtml(t('premium.monthlyBilling', { days: localizeDigits(billingDaysFor(row)) }))}</p>
      <ul class="premium-features">
        ${featureKeys(row.code).map((key, index) => `<li style="--feature-index:${index}">${icon('check', 16)} ${escapeHtml(t(key, { members: localizeDigits(row.max_family_members || 6) }))}</li>`).join('')}
      </ul>`;
  }

  function durationOptionsHtml(row) {
    const currency = planCurrency(row);
    return durations.map((months) => `
      <button class="premium-price-option" type="button" data-premium-months="${months}" aria-pressed="${months === selectedMonths}">
        <strong>${escapeHtml(monthLabel(months))}</strong>
        <span>${escapeHtml(fmtMoney(Number(row.price_minor) * months, { currency }))}</span>
      </button>`).join('');
  }

  openSheet({
    title: t('premium.title'),
    fullscreen: true,
    className: 'premium-full-sheet',
    render: () => `
      <div class="sheet-head">
        <div>
          <p class="field-hint">${escapeHtml(t('premium.currentPlan', { plan: planLabel(entitlements) }))}</p>
          <h2 class="sheet-title">${t('premium.title')}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body premium-sheet">
        ${options.length > 1 ? `<div class="field">
          <span class="label">${t('premium.choosePlan')}</span>
          <div class="premium-plan-options" role="tablist" aria-label="${escapeHtml(t('premium.choosePlan'))}">
            ${options.map((row) => `<button class="premium-plan-option" type="button" role="tab" data-premium-plan="${escapeHtml(row.code)}" aria-pressed="${row.code === plan.code}" aria-selected="${row.code === plan.code}" tabindex="${row.code === plan.code ? '0' : '-1'}">
              <span class="premium-plan-option-head">
                <span class="tile tile-teal">${icon(planIcon(row.code), 16)}</span>
                <strong>${escapeHtml(planName(row.code))}</strong>
              </span>
              <span class="premium-plan-option-price">${escapeHtml(fmtMoney(Number(row.price_minor), { currency: planCurrency(row) }))}<small>${escapeHtml(t('premium.perMonth'))}</small></span>
              <span class="field-hint">${escapeHtml(t(taglineKey(row.code)))}</span>
            </button>`).join('')}
          </div>
        </div>` : ''}
        <section class="premium-plan-card" data-tour="premium-plan" aria-live="polite">
          ${planCardHtml(plan)}
        </section>

        <div class="field">
          <span class="label">${t('premium.durationLabel')}</span>
          <div class="premium-price-grid" id="premium-durations" role="group" aria-label="${escapeHtml(t('premium.durationLabel'))}">
            ${durationOptionsHtml(plan)}
          </div>
        </div>

        <div class="field">
          <span class="label">${t('premium.paymentMethod')}</span>
          <div class="chips" id="premium-methods" role="group" aria-label="${escapeHtml(t('premium.paymentMethod'))}">
            ${['bkash', 'nagad', 'bank'].map((method) => `
              <button class="chip" type="button" data-premium-method="${method}" aria-pressed="${method === selectedMethod}">${escapeHtml(methodLabel(method))}</button>`).join('')}
          </div>
        </div>

        <div class="premium-instructions" id="premium-instructions" aria-live="polite">
          ${instructionsHtml(selectedMonths, selectedMethod)}
        </div>

        <form class="family-form" id="premium-order-form" novalidate>
          <div class="form-row">
            <div class="field">
              <label class="label" for="premium-sender">${t('premium.senderLabel')}</label>
              <input class="input" id="premium-sender" maxlength="80" autocomplete="off" placeholder="${escapeHtml(t('premium.senderPlaceholder'))}" />
            </div>
            <div class="field">
              <label class="label" for="premium-trx">${t('premium.trxLabel')}</label>
              <input class="input" id="premium-trx" maxlength="120" autocomplete="off" placeholder="${escapeHtml(t('premium.trxPlaceholder'))}" />
            </div>
          </div>
          <p class="field-error" id="premium-error" role="alert" hidden></p>
          <button class="btn primary block" type="submit" id="premium-submit">${t('premium.submitOrder')}</button>
        </form>

        ${orders.length ? `
          <div class="premium-orders">
            <p class="label">${t('premium.yourOrders')}</p>
            ${orders.slice(0, 8).map((order) => `
              <div class="premium-order-row">
                <div>
                  <strong>${escapeHtml(planName(order.plan_code))} · ${escapeHtml(monthLabel(Math.max(1, Math.round(Number(order.duration_days || billingDaysFor(plan)) / billingDaysFor(plan)))))}</strong>
                  <span class="field-hint">${escapeHtml(fmtDate(order.created_at, 'long'))} · ${escapeHtml(fmtMoney(order.amount_minor, { currency: order.currency || planCurrency(plan) }))} · ${escapeHtml(methodLabel(order.payment_method))}</span>
                  ${order.admin_note ? `<span class="field-hint">${escapeHtml(order.admin_note)}</span>` : ''}
                </div>
                <span class="premium-status status-${escapeHtml(order.status || 'pending')}">${escapeHtml(t(`premium.orderStatus.${order.status || 'pending'}`))}</span>
              </div>`).join('')}
          </div>` : ''}
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      const planCard = sheet.querySelector('.premium-plan-card');
      const durationsBox = sheet.querySelector('#premium-durations');
      const instructions = sheet.querySelector('#premium-instructions');
      const errorBox = sheet.querySelector('#premium-error');
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

      instructions.addEventListener('click', async (event) => {
        const button = event.target.closest('[data-copy-number]');
        if (!button) return;
        try {
          await navigator.clipboard.writeText(button.dataset.copyNumber);
          toast(t('premium.numberCopied'));
        } catch { toast(button.dataset.copyNumber); }
      });

      function paintChoice() {
        sheet.querySelectorAll('[data-premium-months]').forEach((button) => {
          button.setAttribute('aria-pressed', String(Number(button.dataset.premiumMonths) === selectedMonths));
        });
        sheet.querySelectorAll('[data-premium-method]').forEach((button) => {
          button.setAttribute('aria-pressed', String(button.dataset.premiumMethod === selectedMethod));
        });
        instructions.innerHTML = instructionsHtml(selectedMonths, selectedMethod);
      }

      function bindDurationButtons() {
        durationsBox.querySelectorAll('[data-premium-months]').forEach((button) => {
          button.addEventListener('click', () => {
            selectedMonths = Number(button.dataset.premiumMonths) || 1;
            paintChoice();
          });
        });
      }

      function paintPlan(direction = 0) {
        sheet.querySelectorAll('[data-premium-plan]').forEach((button) => {
          const active = button.dataset.premiumPlan === plan.code;
          button.setAttribute('aria-pressed', String(active));
          button.setAttribute('aria-selected', String(active));
          button.setAttribute('tabindex', active ? '0' : '-1');
        });
        planCard.style.setProperty('--premium-swap-x', `${direction * 26}px`);
        planCard.innerHTML = planCardHtml(plan);
        durationsBox.innerHTML = durationOptionsHtml(plan);
        bindDurationButtons();
        paintChoice();
        planCard.classList.remove('is-swapping');
        if (!reduceMotion) {
          void planCard.offsetWidth;
          planCard.classList.add('is-swapping');
        }
      }

      planCard.addEventListener('animationend', () => planCard.classList.remove('is-swapping'));

      sheet.querySelectorAll('[data-premium-plan]').forEach((button) => {
        button.addEventListener('click', () => {
          const nextCode = button.dataset.premiumPlan;
          if (!nextCode || nextCode === plan.code) return;
          const nextPlan = options.find((row) => row.code === nextCode);
          if (!nextPlan) return;
          const oldIndex = options.findIndex((row) => row.code === plan.code);
          const newIndex = options.findIndex((row) => row.code === nextCode);
          plan = nextPlan;
          errorBox.hidden = true;
          paintPlan(newIndex >= oldIndex ? 1 : -1);
        });
      });

      // Arrow keys move between plan tabs, like a real tab bar.
      sheet.querySelector('.premium-plan-options')?.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const buttons = [...sheet.querySelectorAll('[data-premium-plan]')];
        const current = buttons.findIndex((button) => button.dataset.premiumPlan === plan.code);
        if (current < 0 || buttons.length < 2) return;
        event.preventDefault();
        let next = current;
        if (event.key === 'ArrowRight') next = (current + 1) % buttons.length;
        if (event.key === 'ArrowLeft') next = (current - 1 + buttons.length) % buttons.length;
        if (event.key === 'Home') next = 0;
        if (event.key === 'End') next = buttons.length - 1;
        buttons[next].focus();
        buttons[next].click();
      });

      bindDurationButtons();
      sheet.querySelectorAll('[data-premium-method]').forEach((button) => {
        button.addEventListener('click', () => {
          selectedMethod = button.dataset.premiumMethod;
          paintChoice();
        });
      });

      const form = sheet.querySelector('#premium-order-form');
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorBox.hidden = true;
        const sender = sheet.querySelector('#premium-sender').value.trim();
        const trx = sheet.querySelector('#premium-trx').value.trim();
        if (!sender) { errorBox.textContent = t('premium.senderRequired'); errorBox.hidden = false; return; }
        if (!trx) { errorBox.textContent = t('premium.trxRequired'); errorBox.hidden = false; return; }
        if (!isOnline()) { errorBox.textContent = t('premium.needsOnline'); errorBox.hidden = false; return; }
        const button = sheet.querySelector('#premium-submit');
        setBusy(button, true, t('premium.submitting'));
        try {
          const response = await request('/api/subscription/orders', {
            method: 'POST',
            body: {
              plan_code: plan.code,
              duration_days: selectedMonths * billingDaysFor(plan),
              payment_method: selectedMethod,
              sender_number: sender,
              transaction_id: trx,
            },
          });
          const order = response?.data?.order;
          const latestOrders = await getMeta('subscription_orders_cache', []);
          const nextOrders = order
            ? [order, ...(Array.isArray(latestOrders) ? latestOrders : []).filter((row) => row.id !== order.id)]
            : latestOrders;
          await setMeta('subscription_orders_cache', nextOrders);
          await refreshPremiumCache();
          close();
          toast(t('premium.orderSubmitted'));
          window.dispatchEvent(new Event('wp:changed'));
        } catch (error) {
          errorBox.textContent = error.message || t('premium.orderFailed');
          errorBox.hidden = false;
          setBusy(button, false);
        }
      });
    },
  });
}

function openFamilyInviteSheet({ family, root }) {
  openSheet({
    title: t('family.inviteTitle'),
    render: () => `
      <div class="sheet-head">
        <div>
          <h2 class="sheet-title">${t('family.inviteTitle')}</h2>
          <p class="field-hint">${t('family.inviteHint')}</p>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <form class="family-form" id="family-invite-form" novalidate>
          <div class="field">
            <label class="label" for="invite-email">${t('family.inviteEmail')} <span class="field-hint">${t('dashboard.optional')}</span></label>
            <input class="input" id="invite-email" type="email" autocomplete="off"
              placeholder="${t('family.inviteEmailPlaceholder')}" />
            <p class="field-hint">${t('family.inviteEmailHint')}</p>
          </div>
          <p class="field-error" id="family-invite-error" role="alert" hidden></p>
          <button class="btn primary block" type="submit">${icon('gift', 18)} ${t('family.createInvite')}</button>
        </form>
        <div id="family-invite-result" hidden></div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.close')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      const form = sheet.querySelector('#family-invite-form');
      const errorBox = sheet.querySelector('#family-invite-error');
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorBox.hidden = true;
        if (!isOnline()) { errorBox.textContent = t('family.needsOnline'); errorBox.hidden = false; return; }
        const email = sheet.querySelector('#invite-email').value.trim();
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
          errorBox.textContent = t('family.invalidEmail'); errorBox.hidden = false; return;
        }
        const button = form.querySelector('button[type="submit"]');
        setBusy(button, true, t('family.creatingInvite'));
        try {
          const response = await request(`/api/family/${encodeURIComponent(family.id)}/invites`, {
            method: 'POST', body: { target_email: email || null },
          });
          const invite = response?.data?.invite;
          if (!invite) throw new Error(t('family.inviteFailed'));
          form.hidden = true;
          const result = sheet.querySelector('#family-invite-result');
          result.hidden = false;
          result.innerHTML = `
            <div class="family-invite-result">
              <p class="field-hint">${t('family.inviteCreated')}</p>
              <div class="family-code-display">${escapeHtml(invite.invite_code)}</div>
              <p class="field-hint">${escapeHtml(t('family.expiresOn', { date: fmtDate(invite.expires_at, 'long') }))}</p>
              ${response.data.mail_sent ? `<p class="field-hint">${t('family.inviteMailSent')}</p>` : (email ? `<p class="field-hint">${t('family.inviteMailNotSent')}</p>` : '')}
              <button class="btn primary block" type="button" data-copy-new-invite>${icon('copy', 16)} ${t('family.copyCode')}</button>
            </div>`;
          result.querySelector('[data-copy-new-invite]').addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(invite.invite_code);
              toast(t('family.codeCopied'));
            } catch { toast(invite.invite_code); }
          });
          await syncNow();
          window.dispatchEvent(new Event('wp:changed'));
        } catch (error) {
          errorBox.textContent = error.message || t('family.inviteFailed');
          errorBox.hidden = false;
          setBusy(button, false);
        }
      });
    },
  });
}
