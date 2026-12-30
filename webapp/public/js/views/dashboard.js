/**
 * Home: gradient balance hero, monthly budget strip, goals and recent
 * activity for the selected month.
 */

import {
  loadAll, totalBalance, walletBalances, budgetProgress, transactionsBetween, totals, goalProgress, safeToSpend,
  transactionCurrency, isCardTransaction, isCardWallet, activityRows,
} from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMoneyShort, fmtWalletMoney, fmtMonth, fmtDate, icon, monthBounds, currencySymbol,
  currentMonth, shiftMonth, openSheet, closeSheet, toast, setBusy, parseAmountToMinor,
  currencyInfo, walletCurrency,
} from '../ui.js';
import {
  getAll, putRow, softDeleteRow, getSettings, getFamilyState, getActiveUserId, getTripState,
} from '../db-offline.js';
import { activeFamilies, familySummary, isFamilyWritable } from '../family-store.js';
import { tripSummary } from '../trip-store.js';
import { processAutomations } from '../automation.js';
import { t, localizeDigits, translateCategoryName, translateWalletName } from '../i18n.js';
import { openEntrySheet, openTransactionDetail, openTransferDetail } from './entry-sheet.js';
import { animateMoneyIn, animateBars, staggerIn } from '../animate.js';
import { haptic } from '../motion.js';
import {
  mrtCardWallets, applyMrtScanResult, mrtCardType, mrtInTransit, mrtCardMode, setMrtCardMode, transactionIconKey,
  mrtCardNumber, mrtChipId, maskMrtIdentifier,
} from '../mrt.js';
import { getMrtNfcStatus, scanMrtCard, cancelMrtScan } from '../mrt-nfc-bridge.js';
import {
  openMrtRideSheet, openMrtTopUpSheet, openMrtReconcileSheet, openMrtSetupSheet,
} from './mrt-sheets.js';

let month = currentMonth();
const HIDE_KEY = 'wp_hide_balance';

const METRO_HOLD_MS = 2500;
const METRO_RETRY_MS = 900;

// Metro NFC tap loop. It runs only while the flipped Metro Card is open.
let metroOpen = false;
let metroScanRun = 0;
let metroScanTimer = null;
let metroHoldUntil = 0;
// Set by wire(): opens a sheet over the Metro card, and closes the card.
let metroSheetOpener = null;
let metroFinish = null;
// Assigned by wire() so the tour can open the Metro card without a double tap.
let tourMrtOpener = null;

if (typeof window !== 'undefined') {
  window.addEventListener('wp:tour-mrt-open', () => { tourMrtOpener?.(); });
}

function stopMetroScan() {
  metroScanRun += 1;
  if (metroScanTimer) {
    clearTimeout(metroScanTimer);
    metroScanTimer = null;
  }
  cancelMrtScan();
}

function setMetroScanUi(root, scanning) {
  const card = root.querySelector('.card-deck.is-flipped .metro-card');
  if (!card) return;
  card.classList.toggle('is-scanning', scanning);
  card.querySelectorAll('[data-mrt-scanning]').forEach((el) => { el.hidden = !scanning; });
  card.querySelectorAll('[data-mrt-scan-idle]').forEach((el) => { el.hidden = scanning; });
}

function armMetroScan(root, data, delayMs = 0) {
  stopMetroScan();
  // Manual mode: no tap loop, the user enters amounts by hand.
  if (mrtCardMode(mrtCardWallets(data)[0]) === 'manual') {
    setMetroScanUi(root, false);
    return;
  }
  const run = metroScanRun;
  const start = () => {
    metroScanTimer = null;
    if (run !== metroScanRun || !metroOpen) return;
    runMetroScan(root, data, run);
  };
  if (delayMs > 0) metroScanTimer = setTimeout(start, delayMs);
  else start();
}

async function runMetroScan(root, data, run) {
  if (run !== metroScanRun || !metroOpen) return;
  if (mrtCardMode(mrtCardWallets(data)[0]) === 'manual') return;
  const status = getMrtNfcStatus();
  if (!status.supported) return;
  if (!status.enabled) {
    setMetroScanUi(root, false);
    return;
  }
  setMetroScanUi(root, true);
  try {
    const scan = await scanMrtCard();
    if (run !== metroScanRun || !metroOpen) return;
    const result = await applyMrtScanResult(scan, data);
    if (run !== metroScanRun || !metroOpen) return;
    if (result.balanceKnown === false) {
      // Web NFC reads the card ID only. Ask for the balance shown at the gate.
      toast(t('mrt.scanIdOnly', { imported: localizeDigits(result.imported) }));
      metroHoldUntil = 0;
      if (metroSheetOpener) {
        metroSheetOpener(() => openMrtReconcileSheet({ wallet: result.wallet, root, onDone: metroFinish }));
      } else {
        render(root, { keepMetro: true });
      }
      return;
    }
    toast(t('mrt.scanSaved', {
      balance: fmtWalletMoney(result.balance, walletCurrency(result.wallet)),
      imported: localizeDigits(result.imported),
    }));
    // Keep the fresh balance on screen for a moment, then listen again.
    metroHoldUntil = Date.now() + METRO_HOLD_MS;
    render(root, { keepMetro: true });
  } catch (error) {
    if (run !== metroScanRun || !metroOpen) return;
    const code = error?.code || '';
    if (code === 'cancelled' || code === 'canceled') return;
    if (code === 'felica_unsupported') {
      // Web NFC cannot read a FeliCa card: stop tapping, keep the card in
      // manual mode and ask for the balance shown at the gate.
      setMetroScanUi(root, false);
      metroHoldUntil = 0;
      const card = mrtCardWallets(data)[0] || null;
      if (card) await setMrtCardMode(card, 'manual');
      toast(t(error.key), 'error');
      if (metroSheetOpener) {
        if (card) metroSheetOpener(() => openMrtReconcileSheet({ wallet: card, root, onDone: metroFinish }));
        else metroSheetOpener(() => openMrtSetupSheet({ root, onDone: metroFinish }));
      }
      return;
    }
    if (code === 'timeout' || code === 'removed' || code === 'card_removed' || code === 'no_card') {
      // No card on the reader yet: listen again without a message.
      metroScanTimer = setTimeout(() => {
        metroScanTimer = null;
        if (run !== metroScanRun || !metroOpen) return;
        runMetroScan(root, data, run);
      }, METRO_RETRY_MS);
      return;
    }
    setMetroScanUi(root, false);
    toast(error?.key ? t(error.key) : error.message, 'error');
  }
}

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

export async function render(root, { keepMetro = false } = {}) {
  if (!keepMetro) {
    metroOpen = false;
    stopMetroScan();
  }
  const data = await loadAll();
  const famState = await getFamilyState();
  const currentUserId = getActiveUserId();
  const familyList = activeFamilies({
    families: famState.families, members: famState.members, transactions: famState.transactions,
  }).filter((family) => famState.members.some((member) => (
    member.family_id === family.id && member.user_id === currentUserId && member.status === 'active'
  )));
  const activeFamily = familyList[0] || null;
  const familyMonthKey = `${month.year}-${String(month.month).padStart(2, '0')}`;
  const familySum = activeFamily ? familySummary({
    families: famState.families, members: famState.members, transactions: famState.transactions, categories: data.categories,
  }, activeFamily.id, familyMonthKey) : null;
  const familyPending = famState.queue.filter((item) => (
    !activeFamily || (item.action || item)?.family_id === activeFamily.id
  )).length;
  const familyWritable = activeFamily ? isFamilyWritable(activeFamily, famState.entitlements) : false;
  const tripState = await getTripState();
  const activeTrip = (tripState.trips || [])
    .filter((trip) => (tripState.members || []).some((member) => member.trip_id === trip.id && member.user_id === currentUserId))
    .sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0))[0] || null;
  const tripSum = activeTrip ? tripSummary(activeTrip, tripState.members, tripState.categoryBudgets, tripState.transactions) : null;
  const tripUnread = (tripState.notifications || []).filter((row) => !row.read_at).length;
  // Show premium home cards only for the features the current plan includes.
  const entitlements = famState.entitlements || tripState.entitlements || null;
  const planActive = Boolean(entitlements && (entitlements.status === 'active' || entitlements.status === 'grace'));
  const planFeatures = planActive && entitlements?.features && typeof entitlements.features === 'object'
    ? entitlements.features : {};
  // Added members see their active family/trip card even when their own plan
  // does not include the feature; the card is gated only when it is empty.
  const showWalletnerCard = planActive && (Boolean(planFeatures.walletner_ai) || entitlements?.free_premium === true);
  const showFamilyCard = Boolean(activeFamily) || (planActive && Boolean(planFeatures.wallet_family));
  // Bundle/premium users see the trip card only after they add a trip.
  const showTripCard = Boolean(activeTrip) || (planActive && Boolean(planFeatures.wallet_trip) && !showWalletnerCard);
  const { start, end } = monthBounds(month.year, month.month);
  const wallets = new Map(data.wallets.map((wallet) => [wallet.id, wallet]));
  const monthTx = transactionsBetween(data.transactions, start, end)
    .sort((a, b) => b.transaction_at - a.transaction_at);
  // The balance card counts the main wallets only. Card rows stay in Recent
  // activity, but they never change the main balance card figures.
  const mainTx = monthTx.filter((tx) => wallets.has(tx.wallet_id) && !isCardTransaction(tx, wallets));
  const stats = totals(monthTx, wallets, { scope: 'main' });
  const budgets = budgetProgress(data, month.year, month.month);
  const safe = safeToSpend(data, month.year, month.month);
  const goals = goalProgress(data);
  const categories = new Map(data.categories.map((category) => [category.id, category]));
  const topIncome = topCategoryName(mainTx.filter((tx) => tx.type === 'income'), categories);
  const topExpense = topCategoryName(mainTx.filter((tx) => tx.type === 'expense'), categories);
  const mainWalletCount = data.wallets.filter((wallet) => !isCardWallet(wallet)).length;
  const monthActivity = activityRows(data).filter((row) => row.transaction_at >= start && row.transaction_at <= end);
  const recent = monthActivity.slice(0, 6);
  const now = new Date();
  const isCurrent = now.getFullYear() === month.year && now.getMonth() + 1 === month.month;
  const hidden = localStorage.getItem(HIDE_KEY) === '1';
  const install = !localStorage.getItem('wp_install_dismissed') && window.__wpInstallPrompt;
  const firstRun = data.transactions.length === 0 && data.transfers.length === 0;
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

      <div class="card-deck ${metroOpen ? 'is-flipped' : ''}" data-card-deck>
        <div class="card-deck-inner">
          <section class="hero card-face card-face-front" aria-labelledby="balance-label" data-tour="balance-card">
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
                <button class="glass-btn pressable" type="button" data-paste-sms
                  aria-label="${escapeHtml(t('clipboardTx.pasteAction'))}" title="${escapeHtml(t('clipboardTx.pasteAction'))}">${icon('copy', 15)}</button>
                <button class="glass-btn pressable" type="button" data-toggle-balance aria-pressed="${hidden}"
                  aria-label="${hidden ? t('dashboard.showBalance') : t('dashboard.hideBalance')}">${icon(hidden ? 'eyeOff' : 'eye', 15)}</button>
              </div>
            </div>
            <p class="hero-label" id="balance-label">${t('dashboard.yourBalance')}</p>
            <p class="hero-amount ${hidden ? 'is-masked' : ''}">
              <span class="balance-real" data-money-minor="${total}">${escapeHtml(fmtMoney(total))}</span>
              <span class="balance-mask" aria-hidden="true">${escapeHtml(symbol)}••••••</span>
            </p>
            <p class="hero-note">${escapeHtml(t('dashboard.thisMonth', {
              wallets: `${localizeDigits(mainWalletCount)} ${t(mainWalletCount === 1 ? 'common.wallet' : 'common.wallets')}`,
              entries: `${localizeDigits(mainTx.length)} ${t(mainTx.length === 1 ? 'common.entry' : 'common.entries')}`,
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

      ${showWalletnerCard ? `
        <a class="budget-strip card pressable walletner-strip" href="/walletner" data-route="/walletner" aria-label="${escapeHtml(t('walletner.homeTitle'))}">
          <span class="tile tile-teal wn-tile-img"><img src="/img/walletner-avatar.jpeg" alt="" width="40" height="40" loading="lazy" decoding="async"></span>
          <span class="strip-main">
            <span class="strip-title">${escapeHtml(t('walletner.homeTitle'))}</span>
            <span class="strip-sub">${escapeHtml(t('walletner.homeSub'))}</span>
          </span>
          <span class="strip-end">${escapeHtml(t('walletner.homeCta'))} ${icon('chevronRight', 16)}</span>
        </a>` : ''}

      ${showFamilyCard ? (activeFamily ? `
        <section class="card family-strip" aria-label="${escapeHtml(t('family.title'))}">
          <a class="family-strip-main pressable" href="/family" data-route="/family">
            <span class="tile tile-teal">${icon('family', 22)}</span>
            <span class="strip-main">
              <span class="strip-title">${escapeHtml(activeFamily.name)}${familyPending ? ` <span class="family-badge">${t('family.pendingBadge')} ${localizeDigits(familyPending)}</span>` : ''}</span>
              <span class="strip-sub">${escapeHtml(t('family.dashboardSub', {
                spent: fmtMoneyShort(familySum?.expenseMinor || 0, activeFamily.currency),
                month: fmtMonth(month.year, month.month),
              }))}</span>
            </span>
          </a>
          <div class="family-strip-actions">
            ${familyWritable ? `<button class="btn sm primary family-strip-icon-btn" type="button" data-family-quick-transfer aria-label="${escapeHtml(t('family.transfer'))}" title="${escapeHtml(t('family.transfer'))}">${icon('walletArrow', 18)}</button>` : `<span class="strip-end" aria-hidden="true">${icon('chevronRight', 18)}</span>`}
          </div>
        </section>` : `
        <a class="budget-strip card pressable family-strip-empty" href="/family" data-route="/family" aria-label="${escapeHtml(t('family.title'))}">
          <span class="tile tile-teal">${icon('family', 22)}</span>
          <span class="strip-main">
            <span class="strip-title">${escapeHtml(t('family.title'))}</span>
            <span class="strip-sub">${escapeHtml(t('family.dashboardPrompt'))}</span>
          </span>
          <span class="strip-end">${escapeHtml(t('family.open'))} ${icon('chevronRight', 16)}</span>
        </a>`) : ''}

      ${showTripCard ? (activeTrip ? `
        <section class="card family-strip trip-strip" aria-label="${escapeHtml(t('trip.title'))}">
          <a class="family-strip-main pressable" href="/trip/${escapeHtml(activeTrip.id)}" data-route="/trip/${escapeHtml(activeTrip.id)}">
            <span class="tile tile-teal">${icon('plane', 22)}</span>
            <span class="strip-main">
              <span class="strip-title">${escapeHtml(activeTrip.name)}${tripUnread ? ` <span class="family-badge">${icon('bell', 11)} ${localizeDigits(String(tripUnread))}</span>` : ''}</span>
              <span class="strip-sub">${escapeHtml(t('trip.dashboardSub', {
                remaining: fmtMoneyShort(tripSum?.netRemainingMinor || 0, activeTrip.currency),
                members: localizeDigits(String(tripSum?.actualMembers || 0)),
              }))}</span>
            </span>
          </a>
          <div class="family-strip-actions">
            <a class="btn sm trip-strip-icon-btn" href="/trips" data-route="/trips" aria-label="${escapeHtml(t('trip.allTrips'))}" title="${escapeHtml(t('trip.allTrips'))}">${icon('plane', 16)}</a>
          </div>
        </section>` : `
        <a class="budget-strip card pressable trip-strip-empty" href="/trips" data-route="/trips" aria-label="${escapeHtml(t('trip.title'))}">
          <span class="tile tile-teal">${icon('plane', 22)}</span>
          <span class="strip-main">
            <span class="strip-title">${escapeHtml(t('trip.title'))}</span>
            <span class="strip-sub">${escapeHtml(t('trip.dashboardPrompt'))}</span>
          </span>
          <span class="strip-end">${escapeHtml(t('trip.open'))} ${icon('chevronRight', 16)}</span>
        </a>`) : ''}

      <div class="tour-goals" data-tour="goals-section">
        <div class="section-head">
          <h2 class="section-title">${t('dashboard.myGoals')}</h2>
          ${goals.length ? `<button class="pill-action" type="button" data-add-goal>${icon('plus', 14)} ${t('dashboard.addGoal')}</button>` : ''}
        </div>
        ${goals.length ? `
          <div class="goal-list">
            ${goals.map((item) => goalCard(item, wallets)).join('')}
          </div>` : `
          <div class="card empty-goal">
            <span class="empty-goal-icon" role="img" aria-label="${t('dashboard.goal')}"></span>
            <h3 class="empty-goal-title">${t('dashboard.firstGoal')}</h3>
            <p class="empty-goal-sub">${t('dashboard.firstGoalSub')}</p>
            <button class="btn mint block" type="button" data-add-goal>${icon('plus', 16)} ${t('dashboard.addGoal')}</button>
          </div>`}
      </div>

      <div class="section-head">
        <h2 class="section-title">${t('dashboard.recent')}</h2>
        <a class="link-btn" href="/transactions" data-route="/transactions">${t('dashboard.viewAll')} ${icon('chevronRight', 14)}</a>
      </div>
      ${firstRun ? firstRunCard() : recent.length ? `
        <div class="tx-list">
          ${recent.map((tx) => transactionRow(tx, categories, wallets)).join('')}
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
  wire(root, data, activeFamily);
}

function wire(root, data, activeFamily = null) {
  root.querySelector('[data-paste-sms]')?.addEventListener('click', () => {
    import('../clipboard-tx.js').then(({ openManualPasteSms }) => openManualPasteSms()).catch(() => {});
  });
  root.querySelectorAll('[data-month]').forEach((button) => {
    button.addEventListener('click', () => {
      month = shiftMonth(month, Number(button.dataset.month));
      render(root);
    });
  });

  const deck = wireCardDeck(root, (open) => {
    metroOpen = open;
    if (open) {
      metroHoldUntil = 0;
      armMetroScan(root, data);
    } else {
      stopMetroScan();
      setMetroScanUi(root, false);
    }
  }, () => {
    window.dispatchEvent(new CustomEvent('wp:mrt-opened', { detail: { hasCard: Boolean(mrtCardWallets(data)[0]) } }));
    // Without a card there is no back face to manage: open setup directly.
    if (!mrtCardWallets(data)[0]) {
      openMetroSheet(() => openMrtSetupSheet({ root, onDone: done }));
      return true;
    }
    return false;
  });
  const mrtWallet = mrtCardWallets(data)[0] || null;
  const done = () => {
    metroOpen = false;
    stopMetroScan();
    render(root);
  };
  // Pause the tap loop while a sheet is open; start it again if the sheet closes unsaved.
  const openMetroSheet = (open) => {
    stopMetroScan();
    setMetroScanUi(root, false);
    Promise.resolve()
      .then(open)
      .catch(() => {})
      .then(() => {
        if (metroOpen && deck?.classList.contains('is-flipped')) armMetroScan(root, data);
      });
  };
  metroSheetOpener = openMetroSheet;
  metroFinish = done;
  tourMrtOpener = () => {
    if (!mrtWallet) {
      if (!document.querySelector('.sheet-backdrop')) {
        openMetroSheet(() => openMrtSetupSheet({ root, onDone: done }));
      }
      return;
    }
    if (!deck?.classList.contains('is-flipped')) deck?.querySelector('[data-mrt-flip]')?.click();
  };
  root.querySelector('[data-mrt-add]')?.addEventListener('click', () => openMetroSheet(() => openMrtSetupSheet({ root, onDone: done })));
  root.querySelector('[data-mrt-ride]')?.addEventListener('click', () => openMetroSheet(() => openMrtRideSheet({ wallet: mrtWallet, root, onDone: done })));
  root.querySelector('[data-mrt-topup]')?.addEventListener('click', () => openMetroSheet(() => openMrtTopUpSheet({ wallet: mrtWallet, root, onDone: done })));
  root.querySelector('[data-mrt-sync]')?.addEventListener('click', () => {
    // NFC is only live while the flipped Metro Card is open.
    if (!deck?.classList.contains('is-flipped')) return;
    // In manual mode, or without NFC, the balance is checked by hand at the gate.
    if (metroMode(mrtWallet) !== 'nfc' || !getMrtNfcStatus().supported) {
      openMetroSheet(() => openMrtReconcileSheet({ wallet: mrtWallet, root, onDone: done }));
      return;
    }
    metroHoldUntil = 0;
    armMetroScan(root, data);
  });
  root.querySelector('[data-mrt-mode]')?.addEventListener('click', async () => {
    if (!mrtWallet) return;
    const next = metroMode(mrtWallet) === 'nfc' ? 'manual' : 'nfc';
    if (next === 'nfc' && !getMrtNfcStatus().supported) {
      toast(t('mrt.errors.nfcUnsupported'), 'error');
      return;
    }
    stopMetroScan();
    setMetroScanUi(root, false);
    await setMrtCardMode(mrtWallet, next);
    metroHoldUntil = 0;
    render(root, { keepMetro: true });
    toast(t(next === 'nfc' ? 'mrt.nfcModeOn' : 'mrt.manualModeOn'));
  });
  // A flipped Metro Card listens for a tap at once; after a scan it re-arms.
  if (metroOpen) armMetroScan(root, data, Math.max(0, metroHoldUntil - Date.now()));

  root.querySelector('[data-toggle-balance]')?.addEventListener('click', (event) => {
    const button = event.currentTarget;
    const hidden = localStorage.getItem(HIDE_KEY) !== '1';
    localStorage.setItem(HIDE_KEY, hidden ? '1' : '0');
    button.setAttribute('aria-pressed', String(hidden));
    button.setAttribute('aria-label', hidden ? t('dashboard.showBalance') : t('dashboard.hideBalance'));
    button.innerHTML = icon(hidden ? 'eyeOff' : 'eye', 15);
    root.querySelector('.hero-split')?.classList.toggle('is-masked', hidden);
    root.querySelector('.hero-amount')?.classList.toggle('is-masked', hidden);
  });

  root.querySelectorAll('[data-add]').forEach((button) => {
    button.addEventListener('click', () => openEntrySheet({ type: button.dataset.add }));
  });
  root.querySelectorAll('[data-family-quick-transfer]').forEach((button) => {
    button.addEventListener('click', () => openEntrySheet({
      type: 'transfer', defaults: { family_id: activeFamily?.id, familyMode: 'family-transfer' },
    }));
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
  root.querySelectorAll('[data-withdraw-goal]').forEach((button) => {
    button.addEventListener('click', () => {
      const item = goalProgress(data).find((row) => row.goal.id === button.dataset.withdrawGoal);
      if (item) openWithdrawSheet({ item, root });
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
  root.querySelectorAll('[data-transfer]').forEach((button) => {
    button.addEventListener('click', async () => {
      const transfer = data.transfers.find((row) => row.id === button.dataset.transfer);
      if (transfer) await openTransferDetail(transfer);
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

/** Reading mode of one card: saved mode, or the phone's NFC support by default. */
function metroMode(wallet) {
  const stored = mrtCardMode(wallet);
  if (stored) return stored;
  return getMrtNfcStatus().supported ? 'nfc' : 'manual';
}

/*
 * Show the last four characters of the saved card number. Until a printed
 * number is saved, show the scanned chip ID with its own label so the two are
 * never confused.
 */
function mrtMaskedSerial(wallet) {
  const number = maskMrtIdentifier(mrtCardNumber(wallet));
  if (number) return { text: localizeDigits(number), chip: false };
  const chip = maskMrtIdentifier(mrtChipId(wallet));
  if (chip) return { text: `${t('mrt.chipIdShort')} ${localizeDigits(chip)}`, chip: true };
  return null;
}

/** Back face of the balance deck: the Metro Card, opened after a double tap. */
function metroCardHtml(wallet, balance) {
  const nfc = metroMode(wallet) === 'nfc' && getMrtNfcStatus().supported;
  const rapid = mrtCardType(wallet) === 'Rapid Pass Card';
  const serial = mrtMaskedSerial(wallet);
  const name = wallet.name || t('mrt.passDefaultName');
  const lastSync = wallet.last_nfc_sync_at
    ? t('mrt.lastSynced', { when: fmtDate(wallet.last_nfc_sync_at) })
    : '';
  const transit = mrtInTransit(wallet);
  const transitTag = transit
    ? escapeHtml(transit.fromStationId
      ? t('mrt.inTransitFrom', { station: t(`mrt.stations.${transit.fromStationId}`) })
      : t('mrt.inTransit'))
    : '';
  return `
    <article class="metro-card metro-${rapid ? 'rapid' : 'mrt'} card-face card-face-back" aria-labelledby="mrt-title" aria-hidden="true" inert>
      <div class="metro-body">
        <div class="metro-head">
          <button class="metro-back-btn pressable" type="button" data-mrt-flip-back aria-label="${escapeHtml(t('mrt.backToBalanceAria'))}">${icon('arrowLeft', 16)}</button>
          <div class="metro-brand">
            <span class="metro-mark" aria-hidden="true"><i></i><i></i><i></i></span>
            <p class="metro-wordmark" id="mrt-title">${escapeHtml(t(rapid ? 'mrt.cardTypeRapid' : 'mrt.cardTypeMrt'))}</p>
          </div>
          <button class="metro-badge metro-mode-toggle pressable" type="button" data-mrt-mode
            aria-label="${escapeHtml(t(nfc ? 'mrt.switchToManual' : 'mrt.switchToNfc'))}">${escapeHtml(t(nfc ? 'mrt.nfcBadge' : 'mrt.manualBadge'))}</button>
        </div>
        <div class="metro-meta">
          <span class="metro-name">${escapeHtml(name)}</span>
          ${serial ? `<span class="metro-serial${serial.chip ? ' is-chip' : ''}">${escapeHtml(serial.text)}</span>` : ''}
        </div>
        <div class="metro-mid">
          <p class="metro-label">${escapeHtml(t('mrt.currentBalance'))}</p>
          <p class="metro-balance">${escapeHtml(fmtWalletMoney(balance, walletCurrency(wallet)))}</p>
          <p class="metro-scan-line" data-mrt-scanning hidden><span class="metro-scan-dot" aria-hidden="true"></span>${escapeHtml(t('mrt.scanning'))}</p>
          ${(transitTag || lastSync) ? `<div class="metro-tags">${transitTag ? `<span class="metro-tag metro-tag-transit">${transitTag}</span>` : ''}${lastSync ? `<span class="metro-tag metro-tag-sync">${escapeHtml(lastSync)}</span>` : ''}</div>` : ''}
        </div>
        <div class="metro-actions">
          <button class="metro-action" type="button" data-mrt-ride>${icon('train', 16)}<span>${escapeHtml(t('mrt.logRide'))}</span></button>
          <button class="metro-action" type="button" data-mrt-topup>${icon('plus', 16)}<span>${escapeHtml(t('mrt.topUp'))}</span></button>
          <button class="metro-action" type="button" data-mrt-sync data-tour="mrt-nfc-action">${icon(nfc ? 'card' : 'refresh', 16)}<span>${escapeHtml(t(nfc ? 'mrt.scanCardAction' : 'mrt.scanSync'))}</span></button>
        </div>
      </div>
    </article>`;
}

/** Back face when there is no Metro Card yet. */
function metroEmptyHtml() {
  const nfc = getMrtNfcStatus().supported;
  return `
    <article class="metro-card metro-empty card-face card-face-back" aria-hidden="true" inert>
      <div class="metro-body">
        <div class="metro-head">
          <button class="metro-back-btn pressable" type="button" data-mrt-flip-back aria-label="${escapeHtml(t('mrt.backToBalanceAria'))}">${icon('arrowLeft', 16)}</button>
          <span class="metro-badge">${escapeHtml(t('mrt.cardLabel'))}</span>
        </div>
        <div class="metro-empty-main">
          <span class="metro-empty-icon">${icon('bus', 22)}</span>
          <div>
            <p class="metro-wordmark">${escapeHtml(t('mrt.addMrt'))}</p>
            <p class="metro-empty-hint">${escapeHtml(t(nfc ? 'mrt.tapCardHint' : 'mrt.emptyBackHint'))}</p>
          </div>
        </div>
        ${nfc ? `
        <div class="metro-mid metro-mid-empty">
          <p class="metro-label">${escapeHtml(t('mrt.currentBalance'))}</p>
          <p class="metro-balance metro-scan-idle" data-mrt-scan-idle>${escapeHtml(t('mrt.tapCardShort'))}</p>
          <p class="metro-scan-line metro-scan-line-lg" data-mrt-scanning hidden><span class="metro-scan-dot" aria-hidden="true"></span>${escapeHtml(t('mrt.scanning'))}</p>
        </div>` : ''}
        <div class="metro-actions">
          <button class="metro-action" type="button" data-mrt-add data-tour="mrt-nfc-action">${icon('plus', 16)}<span>${escapeHtml(t('mrt.addMrt'))}</span></button>
        </div>
      </div>
    </article>`;
}

/**
 * Wire the balance/Metro flip deck. A double tap on the balance card (or the
 * Metro button) flips it in 3D. The front face is `inert` while the back is
 * open, so the card's own controls only work on the visible side.
 */
function wireCardDeck(root, onFlip = null, onDoubleTap = null) {
  const deck = root.querySelector('[data-card-deck]');
  if (!deck) return null;
  const front = deck.querySelector('.card-face-front');
  const back = deck.querySelector('.card-face-back');
  const openBtn = deck.querySelector('[data-mrt-flip]');
  const closeBtn = deck.querySelector('[data-mrt-flip-back]');
  const syncFaces = (flipped) => {
    front?.toggleAttribute('inert', flipped);
    back?.toggleAttribute('inert', !flipped);
    front?.setAttribute('aria-hidden', String(flipped));
    back?.setAttribute('aria-hidden', String(!flipped));
  };
  const setFlipped = (flipped) => {
    if (deck.classList.contains('is-flipped') === flipped) return;
    const hadFocus = deck.contains(document.activeElement);
    deck.classList.toggle('is-flipped', flipped);
    syncFaces(flipped);
    // NFC reads are cancelled when the card closes; they only run while open.
    if (!flipped) cancelMrtScan();
    if (hadFocus) {
      // Keep keyboard focus on the visible face after the flip.
      const target = flipped ? closeBtn : openBtn;
      target?.focus({ preventScroll: true });
    }
    onFlip?.(flipped);
  };
  // A deck rendered already flipped must start with the right face active.
  syncFaces(deck.classList.contains('is-flipped'));
  openBtn?.addEventListener('click', () => setFlipped(true));
  closeBtn?.addEventListener('click', () => setFlipped(false));
  // Double-click or double-tap the balance card to open the Metro card. Buttons
  // inside the card (month pill, eye toggle, Metro button) keep their own taps.
  const handleDoubleTap = () => {
    haptic(10);
    if (onDoubleTap?.() === true) return;
    setFlipped(!deck.classList.contains('is-flipped'));
  };
  let lastTouchFlip = 0;
  deck.addEventListener('dblclick', (event) => {
    if (Date.now() - lastTouchFlip < 700) return;
    if (event.target.closest('button, a, input, select, textarea')) return;
    if (!event.target.closest('.card-face')) return;
    handleDoubleTap();
  });
  // Touch browsers do not send dblclick reliably; two quick taps do the same.
  let lastTap = 0;
  let lastX = 0;
  let lastY = 0;
  deck.addEventListener('pointerup', (event) => {
    if (event.pointerType === 'mouse' || !event.target.closest('.card-face')) return;
    if (event.target.closest('button, a, input, select, textarea, [inert]')) return;
    const now = Date.now();
    const near = Math.abs(event.clientX - lastX) <= 24 && Math.abs(event.clientY - lastY) <= 24;
    if (now - lastTap <= 320 && near) {
      lastTap = 0;
      lastTouchFlip = now;
      handleDoubleTap();
      return;
    }
    lastTap = now;
    lastX = event.clientX;
    lastY = event.clientY;
  });
  return deck;
}

function goalCard({ goal, saved, target, ratio, done }, wallets) {
  const linkedWallet = goal.wallet_id ? wallets.get(goal.wallet_id) : null;
  const auto = goal.funding_type === 'fixed' && Number(goal.funding_amount_minor) > 0;
  const meta = [
    linkedWallet ? t('dashboard.linkedWallet', { wallet: translateWalletName(linkedWallet) }) : '',
    auto && linkedWallet
      ? t('dashboard.autoSaveMonthly', { amount: fmtMoney(goal.funding_amount_minor) })
      : (auto ? t('dashboard.autoSaveNeedsWallet') : ''),
  ].filter(Boolean).join(' · ');
  return `
    <article class="card goal-card">
      <div class="goal-top">
        <span class="tile tile-${escapeHtml(goal.color_key || 'teal')}">${icon(goal.icon_key || 'target', 20)}</span>
        <div class="goal-main">
          <p class="card-title">${escapeHtml(goal.name)}</p>
          <p class="budget-values">${t('dashboard.goalOf', { saved: fmtMoney(saved), target: fmtMoney(target) })}${done ? ` · <span class="text-income">${t('dashboard.reached')}</span>` : ''}</p>
          ${meta ? `<p class="field-hint goal-meta">${escapeHtml(meta)}</p>` : ''}
        </div>
        <button class="icon-btn" type="button" data-edit-goal="${escapeHtml(goal.id)}" aria-label="${escapeHtml(t('dashboard.editGoalAria', { name: goal.name }))}">${icon('edit', 16)}</button>
      </div>
      <div class="bar" role="img" aria-label="${t('dashboard.percentSaved', { percent: Math.round(ratio * 100) })}">
        <div class="bar-fill ${done ? 'good' : ''}" data-fill="${ratio}"></div>
      </div>
      <div class="goal-actions">
        <button class="btn mint sm" type="button" data-fund-goal="${escapeHtml(goal.id)}" ${done || saved >= target ? 'disabled' : ''}>${icon('plus', 14)} ${t('dashboard.addFunds')}</button>
        <button class="btn sm" type="button" data-withdraw-goal="${escapeHtml(goal.id)}" ${saved <= 0 ? 'disabled' : ''}>${icon('arrowUp', 14)} ${t('dashboard.withdraw')}</button>
      </div>
    </article>`;
}

function goalWriteRow(goal, saved, target) {
  const now = Date.now();
  return {
    ...(goal || {}),
    saved_amount_minor: saved,
    is_completed: saved >= target ? 1 : 0,
    start_date_millis: goal?.start_date_millis || now,
    target_date_millis: goal?.target_date_millis || (now + 365 * 24 * 60 * 60 * 1000),
  };
}

async function openGoalSheet({ item, root }) {
  const goal = item?.goal || null;
  const factor = 10 ** currencyInfo(getSettings().currency).decimals;
  const title = goal ? t('dashboard.editGoal') : t('dashboard.addGoalTitle');
  const baseCurrency = getSettings().currency;
  const walletRows = (await getAll('wallets')).filter((wallet) => !wallet.deleted_at && walletCurrency(wallet) === baseCurrency);
  const autoAmount = goal?.funding_type === 'fixed' && Number(goal.funding_amount_minor) > 0
    ? (Number(goal.funding_amount_minor) / factor).toFixed(2)
    : '';
  const linkedId = walletRows.some((wallet) => wallet.id === goal?.wallet_id) ? goal.wallet_id : '';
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
            value="${goal ? localizeDigits((Number(goal.target_amount_minor) / factor).toFixed(2)) : ''}" />
          <p class="field-error" id="g-target-error" hidden>${t('dashboard.amountPositiveError')}</p>
        </div>
        <div class="field">
          <label class="label" for="g-wallet">${t('dashboard.fundingWallet')} <span class="field-hint">${t('dashboard.optional')}</span></label>
          <select class="select" id="g-wallet">
            <option value="">${t('dashboard.noWalletLink')}</option>
            ${walletRows.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === linkedId ? 'selected' : ''}>${escapeHtml(translateWalletName(wallet))}</option>`).join('')}
          </select>
          <p class="field-hint">${t('dashboard.goalWalletHint')}</p>
        </div>
        <div class="field">
          <label class="label" for="g-auto">${t('dashboard.monthlyAutoSave')} <span class="field-hint">${t('dashboard.optional')}</span></label>
          <input class="input" id="g-auto" inputmode="decimal" autocomplete="off" placeholder="0.00"
            value="${escapeHtml(localizeDigits(autoAmount))}" />
          <p class="field-hint">${t('dashboard.autoSaveHint')}</p>
          <p class="field-error" id="g-auto-error" hidden></p>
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
        const walletId = sheet.querySelector('#g-wallet').value || null;
        const autoRaw = sheet.querySelector('#g-auto').value.trim();
        const autoMinor = autoRaw ? parseAmountToMinor(autoRaw) : 0;
        const saved = item ? item.saved : 0;
        const nameError = sheet.querySelector('#g-name-error');
        const targetError = sheet.querySelector('#g-target-error');
        const autoError = sheet.querySelector('#g-auto-error');
        nameError.hidden = Boolean(name);
        targetError.hidden = Boolean(target && target > 0);
        autoError.hidden = true;
        if (!name || !target || target <= 0) return;
        if (target < saved) {
          targetError.textContent = t('dashboard.targetBelowSaved');
          targetError.hidden = false;
          return;
        }
        if (autoMinor < 0) {
          autoError.textContent = t('dashboard.amountPositiveError');
          autoError.hidden = false;
          return;
        }
        if (autoMinor > 0 && !walletId) {
          autoError.textContent = t('dashboard.autoSaveNeedsWallet');
          autoError.hidden = false;
          return;
        }
        const save = event.currentTarget;
        setBusy(save, true);
        try {
          const wasAuto = goal?.funding_type === 'fixed' && Number(goal.funding_amount_minor) > 0;
          const row = goalWriteRow(goal, saved, target);
          row.name = name;
          row.target_amount_minor = target;
          row.wallet_id = walletId;
          row.icon_key = goal?.icon_key || 'target';
          row.color_key = goal?.color_key || 'teal';
          row.funding_type = autoMinor > 0 ? 'fixed' : 'manual';
          row.funding_amount_minor = autoMinor;
          row.auto_contribution_last_processed_year_month_key = autoMinor > 0
            ? (wasAuto ? (goal?.auto_contribution_last_processed_year_month_key ?? null) : null)
            : null;
          await putRow('goals', row);
          await processAutomations();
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
        const { confirmSheet } = await import('../ui.js');
        const ok = await confirmSheet({ title: t('common.deleteConfirmTitle'), message: t('common.deleteConfirmMessage'), confirmLabel: t('common.remove'), danger: true });
        if (!ok) return;
        await softDeleteRow('goals', goal.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast(t('dashboard.goalRemoved'));
        render(root);
      });
    },
  });
}

async function openFundSheet({ item, root }) {
  const { goal, saved, target } = item;
  const factor = 10 ** currencyInfo(getSettings().currency).decimals;
  const remaining = Math.max(target - saved, 0);
  const data = await loadAll();
  const baseCurrency = getSettings().currency;
  const walletRows = data.wallets.filter((wallet) => walletCurrency(wallet) === baseCurrency);
  const balances = new Map(walletBalances(data).map((row) => [row.wallet.id, row.balance]));
  const defaultWallet = walletRows.some((wallet) => wallet.id === goal.wallet_id) ? goal.wallet_id : '';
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
            value="${remaining ? localizeDigits((remaining / factor).toFixed(2)) : ''}" />
          <p class="field-hint">${escapeHtml(t('dashboard.leftToTarget', { amount: fmtMoney(remaining) }))}</p>
          <p class="field-error" id="f-error" hidden>${t('dashboard.amountPositiveError')}</p>
        </div>
        <div class="field">
          <label class="label" for="f-wallet">${t('dashboard.fundingWallet')} <span class="field-hint">${t('dashboard.optional')}</span></label>
          <select class="select" id="f-wallet">
            <option value="">${t('dashboard.noWallet')}</option>
            ${walletRows.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === defaultWallet ? 'selected' : ''}>${escapeHtml(translateWalletName(wallet))} · ${escapeHtml(fmtWalletMoney(balances.get(wallet.id) || 0, walletCurrency(wallet)))}</option>`).join('')}
          </select>
          <p class="field-hint">${t('dashboard.fundWalletHint')}</p>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('dashboard.addFundsTitle')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      const errorEl = sheet.querySelector('#f-error');
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const amount = parseAmountToMinor(sheet.querySelector('#f-amount').value);
        const walletId = sheet.querySelector('#f-wallet').value || '';
        errorEl.hidden = true;
        if (!amount || amount <= 0) {
          errorEl.textContent = t('dashboard.amountPositiveError');
          errorEl.hidden = false;
          return;
        }
        if (amount > remaining) {
          errorEl.textContent = t('dashboard.fundOverRemaining', { amount: fmtMoney(remaining) });
          errorEl.hidden = false;
          return;
        }
        if (walletId) {
          const wallet = walletRows.find((row) => row.id === walletId);
          const available = balances.get(walletId) || 0;
          if (amount > available) {
            errorEl.textContent = t('dashboard.notEnoughInWallet', {
              wallet: wallet ? translateWalletName(wallet) : '',
              balance: fmtWalletMoney(available, walletCurrency(wallet)),
            });
            errorEl.hidden = false;
            return;
          }
        }
        const save = event.currentTarget;
        setBusy(save, true);
        try {
          const nextSaved = saved + amount;
          await putRow('goal_details', {
            goal_id: goal.id,
            wallet_id: walletId || null,
            amount_minor: amount,
            type: 'contribution',
            created_at: Date.now(),
          });
          await putRow('goals', goalWriteRow(goal, nextSaved, target));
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

async function openWithdrawSheet({ item, root }) {
  const { goal, saved } = item;
  if (saved <= 0) return;
  const factor = 10 ** currencyInfo(getSettings().currency).decimals;
  const data = await loadAll();
  const baseCurrency = getSettings().currency;
  const walletRows = data.wallets.filter((wallet) => walletCurrency(wallet) === baseCurrency);
  const defaultWallet = walletRows.some((wallet) => wallet.id === goal.wallet_id) ? goal.wallet_id : '';
  openSheet({
    title: t('dashboard.withdrawTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('dashboard.withdrawFrom', { name: goal.name })}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="w-amount">${t('common.amount')}</label>
          <input class="input" id="w-amount" inputmode="decimal" autocomplete="off" placeholder="0.00"
            value="${localizeDigits((saved / factor).toFixed(2))}" />
          <p class="field-hint">${escapeHtml(t('dashboard.savedSoFar', { amount: fmtMoney(saved) }))}</p>
          <p class="field-error" id="w-error" hidden>${t('dashboard.amountPositiveError')}</p>
        </div>
        <div class="field">
          <label class="label" for="w-wallet">${t('dashboard.withdrawToWallet')} <span class="field-hint">${t('dashboard.optional')}</span></label>
          <select class="select" id="w-wallet">
            <option value="">${t('dashboard.noWallet')}</option>
            ${walletRows.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === defaultWallet ? 'selected' : ''}>${escapeHtml(translateWalletName(wallet))}</option>`).join('')}
          </select>
          <p class="field-hint">${t('dashboard.withdrawWalletHint')}</p>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">${t('common.cancel')}</button>
          <button class="btn primary" type="button" data-act="save">${t('dashboard.withdrawTitle')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      const errorEl = sheet.querySelector('#w-error');
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const amount = parseAmountToMinor(sheet.querySelector('#w-amount').value);
        const walletId = sheet.querySelector('#w-wallet').value || null;
        errorEl.hidden = true;
        if (!amount || amount <= 0) {
          errorEl.textContent = t('dashboard.amountPositiveError');
          errorEl.hidden = false;
          return;
        }
        if (amount > saved) {
          errorEl.textContent = t('dashboard.withdrawOverSaved', { amount: fmtMoney(saved) });
          errorEl.hidden = false;
          return;
        }
        const save = event.currentTarget;
        setBusy(save, true);
        try {
          const nextSaved = saved - amount;
          const target = Number(goal.target_amount_minor) || 0;
          await putRow('goal_details', {
            goal_id: goal.id,
            wallet_id: walletId,
            amount_minor: amount,
            type: 'withdrawal',
            created_at: Date.now(),
          });
          await putRow('goals', goalWriteRow(goal, nextSaved, target));
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast(t('dashboard.withdrawDone'));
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

function transactionRow(tx, categories, walletById) {
  if (tx.kind === 'transfer') {
    const from = walletById.get(tx.from_wallet_id);
    const to = walletById.get(tx.to_wallet_id);
    const fromName = from ? translateWalletName(from) : t('entry.unknownWallet');
    const toName = to ? translateWalletName(to) : t('entry.unknownWallet');
    const currency = from ? walletCurrency(from) : undefined;
    const fee = Number(tx.fee_minor) || 0;
    return `
      <button class="tx-row pressable" type="button" data-transfer="${escapeHtml(tx.id)}">
        <span class="tile tile-sm" style="background:${escapeHtml(from?.color_hex || '#64748b')}">${icon('walletArrow', 20)}</span>
        <span class="tx-main">
          <span class="tx-title">${escapeHtml(tx.note || `${fromName} → ${toName}`)}</span>
          <span class="tx-meta">${escapeHtml(fmtDate(tx.transaction_at))}${fee > 0 ? ` · ${escapeHtml(t('entry.fee'))} ${escapeHtml(fmtMoney(fee, { currency }))}` : ''}</span>
        </span>
        <span class="tx-amount transfer">${escapeHtml(fmtMoney(tx.amount_minor, { currency }))}</span>
      </button>`;
  }
  const category = categories.get(tx.category_id);
  const wallet = walletById.get(tx.wallet_id);
  const color = category?.color_hex || '#7b857f';
  return `
    <button class="tx-row pressable" type="button" data-tx="${escapeHtml(tx.id)}">
      <span class="tile tile-sm" style="background:${escapeHtml(color)}">${icon(transactionIconKey(tx, wallet, category), 20)}</span>
      <span class="tx-main">
        <span class="tx-title">${escapeHtml(tx.note || translateCategoryName(category) || t('dashboard.transaction'))}</span>
        <span class="tx-meta">${escapeHtml(fmtDate(tx.transaction_at))}</span>
      </span>
      <span class="tx-amount ${tx.type}">${tx.type === 'income' ? '+' : '−'}${escapeHtml(fmtMoney(tx.amount_minor, { currency: transactionCurrency(tx, walletById) }))}</span>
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
