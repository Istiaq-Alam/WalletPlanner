/**
 * Home: gradient balance hero, monthly budget strip, goals and recent
 * activity for the selected month.
 */

import {
  loadAll, totalBalance, walletBalances, budgetProgress, transactionsBetween, totals, goalProgress, safeToSpend,
} from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMoneyShort, fmtWalletMoney, fmtMonth, fmtDate, icon, monthBounds, currencySymbol,
  currentMonth, shiftMonth, openSheet, closeSheet, toast, setBusy, parseAmountToMinor,
  currencyInfo,
} from '../ui.js';
import { putRow, softDeleteRow, getSettings } from '../db-offline.js';
import { t, localizeDigits, translateCategoryName, translateWalletName } from '../i18n.js';
import { openEntrySheet, openTransactionDetail } from './entry-sheet.js';
import { animateMoneyIn, animateBars, staggerIn } from '../animate.js';
import { mrtCardWallets, applyMrtScanResult, mrtCardType } from '../mrt.js';
import { getMrtNfcStatus, scanMrtCard, cancelMrtScan } from '../mrt-nfc-bridge.js';
import {
  openMrtRideSheet, openMrtTopUpSheet, openMrtReconcileSheet, openMrtSetupSheet,
} from './mrt-sheets.js';

let month = currentMonth();
const HIDE_KEY = 'wp_hide_balance';

/** Name of the category that holds most of the money for one side of the ledger. */
function topCategoryName(list, categoryMap) {
  const byCategory = new Map();
  for (const tx of list) {
    const key = tx.category_id || '';
    byCategory.set(key, (byCategory.get(key) || 0) + Number(tx.amount_minor || 0));
  }
  let bestId = '';
  let best = -1;
  for (const [id, total] of byCategory) {
    if (total > best) { best = total; bestId = id; }
  }
  return translateCategoryName(categoryMap.get(bestId)) || '';
}

function withCategory(label, categoryName) {
  return categoryName ? `${label} (${escapeHtml(categoryName)})` : label;
}

export async function render(root) {
  const data = await loadAll();
  const { start, end } = monthBounds(month.year, month.month);
  const monthTx = transactionsBetween(data.transactions, start, end)
    .sort((a, b) => b.transaction_at - a.transaction_at);
  const stats = totals(monthTx);
  const budgets = budgetProgress(data, month.year, month.month);
  const safe = safeToSpend(data, month.year, month.month);
  const goals = goalProgress(data);
  const categories = new Map(data.categories.map((category) => [category.id, category]));
  const topIncome = topCategoryName(monthTx.filter((tx) => tx.type === 'income'), categories);
  const topExpense = topCategoryName(monthTx.filter((tx) => tx.type === 'expense'), categories);
  const recent = monthTx.slice(0, 6);
  const now = new Date();
  const isCurrent = now.getFullYear() === month.year && now.getMonth() + 1 === month.month;
  const hidden = localStorage.getItem(HIDE_KEY) === '1';
  const install = !localStorage.getItem('wp_install_dismissed') && window.__wpInstallPrompt;
  const firstRun = data.transactions.length === 0;
  const total = totalBalance(data);
  const symbol = currencySymbol();
  const mrtWallet = mrtCardWallets(data)[0] || null;
  const mrtBalance = mrtWallet
    ? (walletBalances(data).find((row) => row.wallet.id === mrtWallet.id)?.balance ?? 0)
    : 0;

  root.className = 'view view-home';
  root.innerHTML = `
    <div class="col-main">
      ${install ? `
        <div class="install-banner">
          <div class="main">
            <strong>${t('dashboard.installTitle')}</strong>
            <span>${t('dashboard.installBody')}</span>
          </div>
          <button class="btn sm primary" type="button" data-install>${t('common.install')}</button>
          <button class="icon-btn" type="button" data-install-dismiss aria-label="${t('common.notNow')}">${icon('close', 18)}</button>
        </div>` : ''}

      <div class="card-deck" data-card-deck>
        <div class="card-deck-inner">
          <section class="hero card-face card-face-front" aria-labelledby="balance-label">
            <div class="hero-top">
              <div class="month-pill" role="group" aria-label="${t('dashboard.changeMonth')}">
                <button type="button" data-month="-1" aria-label="${t('dashboard.previousMonth')}">${icon('arrowLeft', 14)}</button>
                <span>${escapeHtml(fmtMonth(month.year, month.month))}</span>
                <button type="button" data-month="1" aria-label="${t('dashboard.nextMonth')}" ${isCurrent ? 'disabled' : ''}>${icon('arrowRight', 14)}</button>
              </div>
              <div class="hero-tools">
                <button class="hero-metro-btn pressable" type="button" data-mrt-flip aria-label="${t('mrt.openMetroAria')}">
                  ${icon('bus', 15)}<span>${escapeHtml(t('mrt.cardLabel'))}</span>
                </button>
                <button class="glass-btn pressable" type="button" data-toggle-balance aria-pressed="${hidden}"
                  aria-label="${hidden ? t('dashboard.showBalance') : t('dashboard.hideBalance')}">${icon(hidden ? 'eyeOff' : 'eye', 18)}</button>
              </div>
            </div>
            <p class="hero-label" id="balance-label">${t('dashboard.yourBalance')}</p>
            <p class="hero-amount ${hidden ? 'is-masked' : ''}">
              <span class="balance-real" data-money-minor="${total}">${escapeHtml(fmtMoney(total))}</span>
              <span class="balance-mask" aria-hidden="true">${escapeHtml(symbol)}••••••</span>
            </p>
            <p class="hero-note">${escapeHtml(t('dashboard.thisMonth', {
              wallets: `${localizeDigits(data.wallets.length)} ${t(data.wallets.length === 1 ? 'common.wallet' : 'common.wallets')}`,
              entries: `${localizeDigits(monthTx.length)} ${t(monthTx.length === 1 ? 'common.entry' : 'common.entries')}`,
            }))}</p>
            <div class="hero-split ${hidden ? 'is-masked' : ''}">
              <div class="hero-half hero-half-income">
                <span class="glass-circle hero-arrow-income">${icon('arrowUp', 16)}</span>
                <div>
                  <p class="hero-sub">${withCategory(t('dashboard.income'), topIncome)}</p>
                  <p class="hero-sub-amount" data-money-minor="${stats.income}">${escapeHtml(fmtMoney(stats.income))}</p>
                </div>
              </div>
              <div class="hero-half hero-half-expense">
                <span class="glass-circle hero-arrow-expense">${icon('arrowDown', 16)}</span>
                <div>
                  <p class="hero-sub">${withCategory(t('dashboard.expense'), topExpense)}</p>
                  <p class="hero-sub-amount" data-money-minor="${stats.expense}">${escapeHtml(fmtMoney(stats.expense))}</p>
                </div>
              </div>
            </div>
          </section>
          ${mrtWallet ? metroCardHtml(mrtWallet, mrtBalance) : metroEmptyHtml()}
        </div>
      </div>

      <a class="budget-strip card pressable" href="/budgets" data-route="/budgets" aria-label="${t('dashboard.openBudgets')}">
        <span class="tile tile-teal">${icon('budget', 22)}</span>
        <span class="strip-main">
          <span class="strip-title">${t('dashboard.monthlyBudget')}</span>
          <span class="strip-sub">
            ${budgets.overall
              ? `${t('dashboard.spent')} <span class="text-expense">${escapeHtml(fmtMoneyShort(budgets.overall.spent))}</span> / ${escapeHtml(fmtMoneyShort(budgets.overall.amount))}`
              : `${t('dashboard.spent')} ${escapeHtml(fmtMoneyShort(stats.expense))} · ${t('dashboard.noCapSet')}`}
          </span>
        </span>
        <span class="strip-end">
          ${budgets.overall
            ? `<span class="${budgets.overall.over ? 'over' : 'strip-left'}">${budgets.overall.over ? t('dashboard.overBy', { amount: fmtMoneyShort(-budgets.overall.remaining) }) : t('dashboard.left', { amount: fmtMoneyShort(Math.max(budgets.overall.remaining, 0)) })}</span>`
            : `<span class="strip-left">${t('dashboard.setCap')}</span>`}
          ${icon('chevronRight', 16)}
        </span>
      </a>

      <div class="section-head">
        <h2 class="section-title">${t('dashboard.myGoals')}</h2>
        ${goals.length ? `<button class="pill-action" type="button" data-add-goal>${icon('plus', 14)} ${t('dashboard.addGoal')}</button>` : ''}
      </div>
      ${goals.length ? `
        <div class="goal-list">
          ${goals.map((item) => goalCard(item)).join('')}
        </div>` : `
        <div class="card empty-goal">
          <span class="empty-goal-icon" role="img" aria-label="${t('dashboard.goal')}"></span>
          <h3 class="empty-goal-title">${t('dashboard.firstGoal')}</h3>
          <p class="empty-goal-sub">${t('dashboard.firstGoalSub')}</p>
          <button class="btn mint block" type="button" data-add-goal>${icon('plus', 16)} ${t('dashboard.addGoal')}</button>
        </div>`}

      <div class="section-head">
        <h2 class="section-title">${t('dashboard.recent')}</h2>
        <a class="link-btn" href="/transactions" data-route="/transactions">${t('dashboard.viewAll')} ${icon('chevronRight', 14)}</a>
      </div>
      ${firstRun ? firstRunCard() : recent.length ? `
        <div class="tx-list">
          ${recent.map((tx) => transactionRow(tx, categories)).join('')}
        </div>` : `
        <div class="empty">
          <div class="empty-icon">${icon('inbox', 24)}</div>
          <h3>${t('dashboard.nothingRecorded', { month: fmtMonth(month.year, month.month) })}</h3>
          <p>${t('dashboard.emptyBody')}</p>
          <button class="btn primary" type="button" data-add="expense">${t('dashboard.addExpense')}</button>
        </div>`}
    </div>

    <aside class="col-side">
      <section class="card safe-card" aria-labelledby="safe-title">
        <p class="card-title" id="safe-title">${t('dashboard.safeToSpend')}</p>
        <p class="safe-amount">${escapeHtml(fmtMoney(Math.max(safe.daily, 0)))}<span class="field-hint"> ${t('dashboard.perDay')}</span></p>
        <p class="safe-hint ${safe.over ? 'bad' : ''}">${escapeHtml(safeCopy(safe, isCurrent))}</p>
        ${safe.plan > 0 ? `
          <div class="bar" role="img" aria-label="${t('dashboard.planUsed', { percent: Math.round(safe.percent) })}">
            <div class="bar-fill ${safe.over ? 'bad' : safe.percent > 85 ? 'warn' : ''}" data-fill="${Math.min(safe.percent, 100) / 100}"></div>
          </div>` : `<a class="btn sm block" href="/settings" data-route="/settings">${t('dashboard.setIncome')}</a>`}
      </section>

      <section class="card">
        <p class="card-title">${t('dashboard.wallets')}</p>
        <div class="stack-sm">${walletLines(data)}</div>
        <a class="link-btn" href="/settings" data-route="/settings">${t('dashboard.manageWallets')} ${icon('chevronRight', 14)}</a>
      </section>

      ${budgets.categories.length ? `
        <section class="card">
          <p class="card-title">${t('dashboard.categoryCaps')}</p>
          ${budgets.categories.slice(0, 4).map((row) => `
            <div class="budget-row">
              <div class="budget-line">
                <span class="budget-name"><span class="dot" style="background:${escapeHtml(row.category.color_hex)}"></span>${escapeHtml(translateCategoryName(row.category))}</span>
                <span class="budget-values">${escapeHtml(fmtMoney(row.spent))} / ${escapeHtml(fmtMoney(row.amount))}</span>
              </div>
              <div class="bar" role="img" aria-label="${escapeHtml(t('dashboard.categoryUsed', { name: translateCategoryName(row.category), percent: Math.round(row.percent) }))}">
                <div class="bar-fill ${row.over ? 'bad' : row.percent > 85 ? 'warn' : ''}" data-fill="${Math.min(row.percent, 100) / 100}"></div>
              </div>
            </div>`).join('')}
        </section>` : ''}
    </aside>`;

  staggerIn(root.querySelector('.col-main'), ':scope > *');
  animateMoneyIn(root, (value) => fmtMoney(value));
  animateBars(root);
  wire(root, data);
}

function wire(root, data) {
  root.querySelectorAll('[data-month]').forEach((button) => {
    button.addEventListener('click', () => {
      month = shiftMonth(month, Number(button.dataset.month));
      render(root);
    });
  });

  const deck = wireCardDeck(root);
  const mrtWallet = mrtCardWallets(data)[0] || null;
  root.querySelector('[data-mrt-add]')?.addEventListener('click', () => openMrtSetupSheet({ root, onDone: () => render(root) }));
  root.querySelector('[data-mrt-ride]')?.addEventListener('click', () => openMrtRideSheet({ wallet: mrtWallet, root, onDone: () => render(root) }));
  root.querySelector('[data-mrt-topup]')?.addEventListener('click', () => openMrtTopUpSheet({ wallet: mrtWallet, root, onDone: () => render(root) }));
  root.querySelector('[data-mrt-sync]')?.addEventListener('click', async (event) => {
    // NFC is only live while the flipped Metro Card is open.
    if (!deck?.classList.contains('is-flipped')) return;
    // Without the native FeliCa reader, the balance is checked by hand at the gate.
    if (!getMrtNfcStatus().supported) {
      openMrtReconcileSheet({ wallet: mrtWallet, root, onDone: () => render(root) });
      return;
    }
    const button = event.currentTarget;
    setBusy(button, true, t('mrt.scanButton'));
    try {
      const scan = await scanMrtCard();
      const result = await applyMrtScanResult(scan, data);
      toast(t('mrt.scanSaved', {
        balance: fmtWalletMoney(result.balance, 'MRT'),
        imported: localizeDigits(result.imported),
      }));
      render(root);
    } catch (error) {
      setBusy(button, false);
      // Closing the card cancels the read; that is not an error to show.
      if (!deck.classList.contains('is-flipped') || error?.code === 'cancelled' || error?.code === 'canceled') return;
      toast(error?.key ? t(error.key) : error.message, 'error');
    }
  });

  root.querySelector('[data-toggle-balance]')?.addEventListener('click', (event) => {
    const button = event.currentTarget;
    const hidden = localStorage.getItem(HIDE_KEY) !== '1';
    localStorage.setItem(HIDE_KEY, hidden ? '1' : '0');
    button.setAttribute('aria-pressed', String(hidden));
    button.setAttribute('aria-label', hidden ? t('dashboard.showBalance') : t('dashboard.hideBalance'));
    button.innerHTML = icon(hidden ? 'eyeOff' : 'eye', 18);
    root.querySelector('.hero-split')?.classList.toggle('is-masked', hidden);
    root.querySelector('.hero-amount')?.classList.toggle('is-masked', hidden);
  });

  root.querySelectorAll('[data-add]').forEach((button) => {
    button.addEventListener('click', () => openEntrySheet({ type: button.dataset.add }));
  });
  root.querySelectorAll('[data-add-goal]').forEach((button) => {
    button.addEventListener('click', () => openGoalSheet({ root }));
  });
  root.querySelectorAll('[data-edit-goal]').forEach((button) => {
    button.addEventListener('click', () => {
      const item = goalProgress(data).find((row) => row.goal.id === button.dataset.editGoal);
      if (item) openGoalSheet({ item, root });
    });
  });
  root.querySelectorAll('[data-fund-goal]').forEach((button) => {
    button.addEventListener('click', () => {
      const item = goalProgress(data).find((row) => row.goal.id === button.dataset.fundGoal);
      if (item) openFundSheet({ item, root });
    });
  });

  root.querySelectorAll('[data-route]').forEach((link) => {
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      import('../router.js').then(({ navigate }) => navigate(link.getAttribute('data-route')));
    });
  });
  root.querySelectorAll('[data-tx]').forEach((button) => {
    button.addEventListener('click', async () => {
      const tx = data.transactions.find((row) => row.id === button.dataset.tx);
      if (tx) await openTransactionDetail(tx);
    });
  });
  root.querySelector('[data-install]')?.addEventListener('click', async () => {
    const prompt = window.__wpInstallPrompt;
    if (!prompt) return;
    prompt.prompt();
    await prompt.userChoice;
    window.__wpInstallPrompt = null;
    render(root);
  });
  root.querySelector('[data-install-dismiss]')?.addEventListener('click', () => {
    localStorage.setItem('wp_install_dismissed', '1');
    render(root);
  });
}

/** Card details are stored as one JSON string on the wallet row. */
function mrtDetails(wallet) {
  try {
    const value = JSON.parse(wallet?.details || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/* Show the last four digits only, like the rest of the app. */
function mrtMaskedSerial(wallet) {
  const digits = String(mrtDetails(wallet).cardNumber || wallet.card_idm || '').replace(/\W/g, '');
  return digits.length >= 4 ? `•••• ${localizeDigits(digits.slice(-4))}` : '';
}

/**
 * RapidPass-style picture for the Metro card: light blue sky, Dhaka skyline,
 * lotus, cable bridge, water, train, bus and boat. Inline SVG keeps it sharp
 * and works offline without a network request.
 */
function metroArt() {
  return `
    <svg class="metro-art" viewBox="0 0 600 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="metro-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#f3fbff"/>
          <stop offset="0.55" stop-color="#addff7"/>
          <stop offset="1" stop-color="#3fa9dd"/>
        </linearGradient>
        <linearGradient id="metro-train" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#ffffff"/>
          <stop offset="1" stop-color="#bfe4fa"/>
        </linearGradient>
      </defs>
      <rect width="600" height="300" fill="url(#metro-sky)"/>
      <circle cx="78" cy="58" r="52" fill="#ffffff" opacity="0.45"/>
      <circle cx="530" cy="64" r="64" fill="#ffffff" opacity="0.3"/>
      <g fill="#2b8ebb">
        <rect x="6" y="112" width="34" height="100"/>
        <rect x="44" y="86" width="26" height="126"/>
        <rect x="74" y="128" width="40" height="84"/>
        <rect x="118" y="100" width="24" height="112"/>
        <rect x="146" y="140" width="46" height="72"/>
        <rect x="392" y="122" width="30" height="90"/>
        <rect x="426" y="92" width="28" height="120"/>
        <rect x="458" y="134" width="42" height="78"/>
        <rect x="504" y="106" width="30" height="106"/>
        <rect x="538" y="130" width="56" height="82"/>
      </g>
      <g fill="#1c6e96" opacity="0.85">
        <rect x="20" y="150" width="52" height="62"/>
        <rect x="152" y="166" width="52" height="46"/>
        <rect x="412" y="156" width="58" height="56"/>
        <rect x="512" y="164" width="66" height="48"/>
      </g>
      <g fill="#e9f7ff" opacity="0.65">
        <rect x="54" y="98" width="6" height="6"/>
        <rect x="54" y="112" width="6" height="6"/>
        <rect x="436" y="104" width="6" height="6"/>
        <rect x="436" y="118" width="6" height="6"/>
        <rect x="514" y="120" width="8" height="8"/>
        <rect x="514" y="136" width="8" height="8"/>
      </g>
      <g transform="translate(220 160)">
        <path d="M0 26 C-6 10 -4 -6 0 -16 C4 -6 6 10 0 26Z" fill="#ffffff"/>
        <path d="M-2 26 C-20 16 -30 2 -30 -12 C-16 -4 -6 10 -2 26Z" fill="#f4fbff"/>
        <path d="M2 26 C20 16 30 2 30 -12 C16 -4 6 10 2 26Z" fill="#f4fbff"/>
        <path d="M-4 26 C-26 24 -38 14 -42 2 C-26 6 -12 16 -4 26Z" fill="#d6effc"/>
        <path d="M4 26 C26 24 38 14 42 2 C26 6 12 16 4 26Z" fill="#d6effc"/>
        <rect x="-14" y="26" width="28" height="10" rx="3" fill="#1c6e96"/>
      </g>
      <g fill="none" stroke="#155f85" stroke-linejoin="round" stroke-linecap="round">
        <path d="M352 206 L438 104 L524 206" stroke-width="4"/>
        <path d="M438 104 L408 150 M438 104 L420 128 M438 104 L456 128 M438 104 L468 150" stroke-width="2" opacity="0.7"/>
        <path d="M344 206 H544" stroke-width="5"/>
        <path d="M354 212 H544" stroke-width="2" opacity="0.55"/>
      </g>
      <rect y="206" width="600" height="94" fill="#1e88bd"/>
      <path d="M0 236 C70 226 120 246 190 236 C260 226 320 246 390 236 C460 226 520 246 600 236 V300 H0Z" fill="#37a6d9" opacity="0.8"/>
      <g transform="translate(430 236)">
        <path d="M0 18 H96 L82 34 H14Z" fill="#f4fbff"/>
        <rect x="28" y="6" width="40" height="12" rx="2" fill="#0f5f8a"/>
        <rect x="34" y="0" width="12" height="8" rx="1" fill="#e3242b"/>
        <rect x="52" y="14" width="36" height="4" fill="#e3242b"/>
      </g>
      <g transform="translate(96 210)">
        <rect x="0" y="0" width="220" height="58" rx="14" fill="url(#metro-train)"/>
        <rect x="0" y="36" width="220" height="9" fill="#e3242b"/>
        <rect x="8" y="46" width="204" height="12" rx="6" fill="#0d547c"/>
        <rect x="20" y="10" width="34" height="18" rx="4" fill="#4fb5e4"/>
        <rect x="62" y="10" width="34" height="18" rx="4" fill="#4fb5e4"/>
        <rect x="104" y="10" width="34" height="18" rx="4" fill="#4fb5e4"/>
        <rect x="146" y="10" width="34" height="18" rx="4" fill="#4fb5e4"/>
        <rect x="188" y="10" width="22" height="18" rx="4" fill="#0d547c"/>
        <path d="M4 58 L-8 68 M216 58 L228 68" stroke="#0d547c" stroke-width="6" stroke-linecap="round"/>
      </g>
      <g transform="translate(330 218)">
        <rect width="86" height="44" rx="10" fill="#f4fbff"/>
        <rect y="26" width="86" height="8" fill="#e3242b"/>
        <rect x="8" y="8" width="18" height="12" rx="3" fill="#4fb5e4"/>
        <rect x="32" y="8" width="18" height="12" rx="3" fill="#4fb5e4"/>
        <rect x="56" y="8" width="18" height="12" rx="3" fill="#4fb5e4"/>
        <circle cx="18" cy="44" r="8" fill="#0b3550"/>
        <circle cx="68" cy="44" r="8" fill="#0b3550"/>
      </g>
      <rect y="278" width="600" height="8" fill="#e3242b"/>
      <rect y="286" width="600" height="14" fill="#0d4c72"/>
    </svg>`;
}

/** Back face of the balance deck: the Metro Card, opened after a double tap. */
function metroCardHtml(wallet, balance) {
  const nfc = getMrtNfcStatus().supported;
  const rapid = mrtCardType(wallet) === 'Rapid Pass Card';
  const serial = mrtMaskedSerial(wallet);
  const name = wallet.name || t('mrt.passDefaultName');
  const lastSync = wallet.last_nfc_sync_at
    ? t('mrt.lastSynced', { when: fmtDate(wallet.last_nfc_sync_at) })
    : '';
  return `
    <article class="metro-card metro-${rapid ? 'rapid' : 'mrt'} card-face card-face-back" aria-labelledby="mrt-title" aria-hidden="true" inert>
      ${metroArt()}
      <div class="metro-body">
        <div class="metro-head">
          <button class="metro-back-btn pressable" type="button" data-mrt-flip-back aria-label="${escapeHtml(t('mrt.backToBalanceAria'))}">${icon('arrowLeft', 16)}</button>
          <div class="metro-brand">
            <span class="metro-mark" aria-hidden="true"><i></i><i></i><i></i></span>
            <p class="metro-wordmark" id="mrt-title">${escapeHtml(t(rapid ? 'mrt.cardTypeRapid' : 'mrt.cardTypeMrt'))}</p>
          </div>
          <span class="metro-badge">${escapeHtml(t(nfc ? 'mrt.nfcBadge' : 'mrt.manualBadge'))}</span>
        </div>
        <div class="metro-meta">
          <span class="metro-name">${escapeHtml(name)}</span>
          ${serial ? `<span class="metro-serial">${escapeHtml(serial)}</span>` : ''}
        </div>
        <div class="metro-mid">
          <p class="metro-label">${escapeHtml(t('mrt.currentBalance'))}</p>
          <p class="metro-balance">${escapeHtml(fmtWalletMoney(balance, 'MRT'))}</p>
          <div class="metro-tags">
            <span class="metro-tag">${escapeHtml(t('mrt.separatePill'))}</span>
            ${lastSync ? `<span class="metro-tag metro-tag-sync">${escapeHtml(lastSync)}</span>` : ''}
          </div>
        </div>
        <div class="metro-actions">
          <button class="metro-action" type="button" data-mrt-ride>${icon('bus', 16)}<span>${escapeHtml(t('mrt.logRide'))}</span></button>
          <button class="metro-action" type="button" data-mrt-topup>${icon('plus', 16)}<span>${escapeHtml(t('mrt.topUp'))}</span></button>
          <button class="metro-action" type="button" data-mrt-sync>${icon(nfc ? 'card' : 'refresh', 16)}<span>${escapeHtml(t(nfc ? 'mrt.scanCardAction' : 'mrt.scanSync'))}</span></button>
        </div>
      </div>
    </article>`;
}

/** Back face when there is no Metro Card yet. */
function metroEmptyHtml() {
  return `
    <article class="metro-card metro-empty card-face card-face-back" aria-hidden="true" inert>
      ${metroArt()}
      <div class="metro-body">
        <div class="metro-head">
          <button class="metro-back-btn pressable" type="button" data-mrt-flip-back aria-label="${escapeHtml(t('mrt.backToBalanceAria'))}">${icon('arrowLeft', 16)}</button>
          <span class="metro-badge">${escapeHtml(t('mrt.cardLabel'))}</span>
        </div>
        <div class="metro-empty-main">
          <span class="metro-empty-icon">${icon('bus', 22)}</span>
          <div>
            <p class="metro-wordmark">${escapeHtml(t('mrt.addMrt'))}</p>
            <p class="metro-empty-hint">${escapeHtml(t('mrt.emptyBackHint'))}</p>
          </div>
        </div>
        <div class="metro-actions">
          <button class="metro-action" type="button" data-mrt-add>${icon('plus', 16)}<span>${escapeHtml(t('mrt.addMrt'))}</span></button>
        </div>
      </div>
    </article>`;
}

/**
 * Wire the balance/Metro flip deck. A double tap on the balance card (or the
 * Metro button) flips it in 3D. The front face is `inert` while the back is
 * open, so the card's own controls only work on the visible side.
 */
function wireCardDeck(root) {
  const deck = root.querySelector('[data-card-deck]');
  if (!deck) return null;
  const front = deck.querySelector('.card-face-front');
  const back = deck.querySelector('.card-face-back');
  const openBtn = deck.querySelector('[data-mrt-flip]');
  const closeBtn = deck.querySelector('[data-mrt-flip-back]');
  const setFlipped = (flipped) => {
    if (deck.classList.contains('is-flipped') === flipped) return;
    const hadFocus = deck.contains(document.activeElement);
    deck.classList.toggle('is-flipped', flipped);
    front?.toggleAttribute('inert', flipped);
    back?.toggleAttribute('inert', !flipped);
    front?.setAttribute('aria-hidden', String(flipped));
    back?.setAttribute('aria-hidden', String(!flipped));
    // NFC reads are cancelled when the card closes; they only run while open.
    if (!flipped) cancelMrtScan();
    if (hadFocus) {
      // Keep keyboard focus on the visible face after the flip.
      const target = flipped ? closeBtn : openBtn;
      target?.focus({ preventScroll: true });
    }
  };
  openBtn?.addEventListener('click', () => setFlipped(true));
  closeBtn?.addEventListener('click', () => setFlipped(false));
  // Double-click flips the deck both ways, except on the card's own buttons.
  let lastTouchFlip = 0;
  deck.addEventListener('dblclick', (event) => {
    if (Date.now() - lastTouchFlip < 700) return;
    if (event.target.closest('button, a, input')) return;
    setFlipped(!deck.classList.contains('is-flipped'));
  });
  // Touch browsers do not send dblclick reliably; two quick taps do the same.
  let lastTap = 0;
  let lastX = 0;
  let lastY = 0;
  deck.addEventListener('pointerup', (event) => {
    if (event.pointerType === 'mouse' || !event.target.closest('.card-face')) return;
    if (event.target.closest('button, a, input, [inert]')) return;
    const now = Date.now();
    const near = Math.abs(event.clientX - lastX) <= 32 && Math.abs(event.clientY - lastY) <= 32;
    if (now - lastTap <= 420 && near) {
      lastTap = 0;
      lastTouchFlip = now;
      setFlipped(!deck.classList.contains('is-flipped'));
      return;
    }
    lastTap = now;
    lastX = event.clientX;
    lastY = event.clientY;
  });
  return deck;
}

function goalCard({ goal, saved, target, ratio, done }) {
  return `
    <article class="card goal-card">
      <div class="goal-top">
        <span class="tile tile-${escapeHtml(goal.color_key || 'teal')}">${icon(goal.icon_key || 'target', 20)}</span>
        <div class="goal-main">
          <p class="card-title">${escapeHtml(goal.name)}</p>
          <p class="budget-values">${t('dashboard.goalOf', { saved: fmtMoney(saved), target: fmtMoney(target) })}${done ? ` · <span class="text-income">${t('dashboard.reached')}</span>` : ''}</p>
        </div>
        <button class="icon-btn" type="button" data-edit-goal="${escapeHtml(goal.id)}" aria-label="${escapeHtml(t('dashboard.editGoalAria', { name: goal.name }))}">${icon('edit', 16)}</button>
      </div>
      <div class="bar" role="img" aria-label="${t('dashboard.percentSaved', { percent: Math.round(ratio * 100) })}">
        <div class="bar-fill ${done ? 'good' : ''}" data-fill="${ratio}"></div>
      </div>
      <button class="btn mint sm block" type="button" data-fund-goal="${escapeHtml(goal.id)}" ${done ? 'disabled' : ''}>${icon('plus', 14)} ${t('dashboard.addFunds')}</button>
    </article>`;
}

function openGoalSheet({ item, root }) {
  const goal = item?.goal || null;
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  const title = goal ? t('dashboard.editGoal') : t('dashboard.addGoalTitle');
  openSheet({
    title,
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${title}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="g-name">${t('common.name')}</label>
          <input class="input" id="g-name" maxlength="60" autocomplete="off" placeholder="${t('dashboard.goalNameHint')}" value="${escapeHtml(goal?.name || '')}" />
          <p class="field-error" id="g-name-error" hidden>${t('dashboard.goalNameError')}</p>
        </div>
        <div class="field">
          <label class="label" for="g-target">${t('dashboard.targetAmount')}</label>
          <input class="input" id="g-target" inputmode="decimal" autocomplete="off" placeholder="0.00"
            value="${goal ? localizeDigits((Number(goal.target_amount_minor) / decimals).toFixed(2)) : ''}" />
          <p class="field-error" id="g-target-error" hidden>${t('dashboard.amountPositiveError')}</p>
        </div>
        <div class="sheet-actions">
          ${goal ? `<button class="btn danger" type="button" data-act="delete">${t('common.remove')}</button>` : ''}
          <button class="btn primary" type="button" data-act="save">${t('dashboard.saveGoal')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const name = sheet.querySelector('#g-name').value.trim();
        const target = parseAmountToMinor(sheet.querySelector('#g-target').value);
        sheet.querySelector('#g-name-error').hidden = Boolean(name);
        sheet.querySelector('#g-target-error').hidden = Boolean(target && target > 0);
        if (!name || !target || target <= 0) return;
        const saved = item ? item.saved : 0;
        const save = event.currentTarget;
        setBusy(save, true);
        try {
          await putRow('goals', {
            ...(goal || {}),
            name,
            target_amount_minor: target,
            saved_amount_minor: saved,
            icon_key: goal?.icon_key || 'target',
            color_key: goal?.color_key || 'teal',
            is_completed: saved >= target ? 1 : 0,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('dashboard.goalSaved'));
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(t('common.couldNotSave', { message: error.message }), 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('goals', goal.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast(t('dashboard.goalRemoved'));
        render(root);
      });
    },
  });
}

function openFundSheet({ item, root }) {
  const { goal, saved, target } = item;
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  const remaining = Math.max(target - saved, 0);
  openSheet({
    title: t('dashboard.addFundsTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('dashboard.addFundsTo', { name: goal.name })}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="f-amount">${t('common.amount')}</label>
          <input class="input" id="f-amount" inputmode="decimal" autocomplete="off" placeholder="0.00"
            value="${remaining ? localizeDigits((remaining / decimals).toFixed(2)) : ''}" />
          <p class="field-hint">${escapeHtml(t('dashboard.leftToTarget', { amount: fmtMoney(remaining) }))}</p>
          <p class="field-error" id="f-error" hidden>${t('dashboard.amountPositiveError')}</p>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('dashboard.addFundsTitle')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const amount = parseAmountToMinor(sheet.querySelector('#f-amount').value);
        if (!amount || amount <= 0) {
          sheet.querySelector('#f-error').hidden = false;
          return;
        }
        const save = event.currentTarget;
        setBusy(save, true);
        try {
          const nextSaved = saved + amount;
          await putRow('goal_details', {
            goal_id: goal.id,
            amount_minor: amount,
            type: 'contribution',
            created_at: Date.now(),
          });
          await putRow('goals', {
            ...goal,
            saved_amount_minor: nextSaved,
            is_completed: nextSaved >= target ? 1 : 0,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('dashboard.fundsAdded'));
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(t('common.couldNotSave', { message: error.message }), 'error');
        }
      });
    },
  });
}

function safeCopy(safe, isCurrent) {
  if (safe.over) return t('dashboard.shortBy', { amount: fmtMoney(-safe.remaining) });
  if (safe.remaining <= 0) return t('dashboard.safeEmpty');
  if (!isCurrent) return t('dashboard.leftAtEnd', { amount: fmtMoney(safe.remaining) });
  return t('dashboard.leftForDays', {
    amount: fmtMoney(safe.remaining),
    count: safe.daysLeft,
    unit: t(safe.daysLeft === 1 ? 'common.day' : 'common.days'),
  });
}

function walletLines(data) {
  return walletBalances(data)
    .filter(({ wallet }) => wallet.id)
    .map(({ wallet, balance, currency }) => `
      <div class="budget-line">
        <span class="budget-name"><span class="dot" style="background:${escapeHtml(wallet.color_hex)}"></span>${escapeHtml(translateWalletName(wallet))}</span>
        <span class="setting-value">${escapeHtml(fmtWalletMoney(balance, currency))}</span>
      </div>`).join('');
}

function transactionRow(tx, categories) {
  const category = categories.get(tx.category_id);
  const color = category?.color_hex || '#7b857f';
  return `
    <button class="tx-row pressable" type="button" data-tx="${escapeHtml(tx.id)}">
      <span class="tile tile-sm" style="background:${escapeHtml(color)}">${icon(category?.icon_key || 'tag', 20)}</span>
      <span class="tx-main">
        <span class="tx-title">${escapeHtml(tx.note || translateCategoryName(category) || t('dashboard.transaction'))}</span>
        <span class="tx-meta">${escapeHtml(fmtDate(tx.transaction_at))}</span>
      </span>
      <span class="tx-amount ${tx.type}">${tx.type === 'income' ? '+' : '−'}${escapeHtml(fmtMoney(tx.amount_minor))}</span>
    </button>`;
}

function firstRunCard() {
  return `
    <div class="card empty-goal">
      <span class="tile tile-teal tile-lg">${icon('sparkles', 24)}</span>
      <h3 class="card-title">${t('dashboard.oneEntryTitle')}</h3>
      <p class="page-sub">${t('dashboard.oneEntryBody')}</p>
      <button class="btn primary block" type="button" data-add="expense">${t('dashboard.firstExpense')}</button>
      <p class="field-hint">${t('dashboard.firstExpenseHint')}</p>
    </div>`;
}
