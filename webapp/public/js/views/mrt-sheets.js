/**
 * Sheets for the Dhaka Metro Card (MRT Card / Rapid Pass Card).
 *
 * One set of sheets serves both modes: NFC Android scans a FeliCa card, and
 * every other phone sets the card up by hand. All writes go through the Metro
 * Card engine in ../mrt.js, which uses putRow(), so sync and totals stay correct.
 */

import { getActiveUserId, putRow } from '../db-offline.js';
import { t, localizeDigits } from '../i18n.js';
import {
  escapeHtml, fmtWalletMoney, icon, openSheet, closeSheet, toast, setBusy,
  parseAmountToMinor, currencyInfo, currencySymbol, walletCurrency,
} from '../ui.js';
import { loadAll, walletBalances } from '../store.js';
import {
  MRT_RECHARGE_CATEGORY, MRT_CARD_TYPES, mrtCardWallets, createManualMrtWallet, applyMrtScanResult,
  logMrtRide, reconcileMrtBalance, syncMrtCard,
} from '../mrt.js';
import {
  MRT_STATIONS, calculateMrtFare, getSavedMrtRoutes, saveMrtRoute, removeMrtRoute,
} from '../mrt-fare.js';
import { getMrtNfcStatus, scanMrtCard } from '../mrt-nfc-bridge.js';

const TOP_UP_AMOUNTS = [100, 200, 500, 1000];
const PASS_TYPES = MRT_CARD_TYPES;
// Official Rapid Pass (DTCA / DMTCL) online recharge page.
const TOP_UP_URL = 'https://rapidpass.com.bd/en/login';
const PENDING_TOPUP_KEY = 'wp_mrt_pending_topup';
const PENDING_TOPUP_MAX_AGE_MS = 30 * 60 * 1000;

function openPaymentSite() {
  // Inside the Android and iOS apps, a same-tab navigation to an external host
  // is caught by the native WebView and opened in the system browser. This
  // works for both real taps and programmatic clicks.
  if (document.documentElement.getAttribute('data-native-app') === 'true') {
    window.location.href = TOP_UP_URL;
    return;
  }
  const link = document.createElement('a');
  link.href = TOP_UP_URL;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function savePendingTopUp(pending) {
  try {
    localStorage.setItem(PENDING_TOPUP_KEY, JSON.stringify(pending));
  } catch { /* storage blocked: the payment site still opens */ }
}

function readPendingTopUp() {
  try {
    const raw = localStorage.getItem(PENDING_TOPUP_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    return value;
  } catch {
    return null;
  }
}

function clearPendingTopUp() {
  try { localStorage.removeItem(PENDING_TOPUP_KEY); } catch { /* storage blocked */ }
}

let completingTopUp = false;

/** After the payment site, add the selected amount to the card once. */
async function completePendingTopUp() {
  if (completingTopUp) return;
  const pending = readPendingTopUp();
  if (!pending) return;
  if (!pending.walletId || !pending.sourceId || !pending.amountMinor) {
    clearPendingTopUp();
    return;
  }
  if (pending.createdAt && Date.now() - Number(pending.createdAt) > PENDING_TOPUP_MAX_AGE_MS) {
    clearPendingTopUp();
    return;
  }
  completingTopUp = true;
  clearPendingTopUp();
  try {
    const data = await loadAll();
    const card = data.wallets.find((wallet) => wallet.id === pending.walletId);
    const source = data.wallets.find((wallet) => wallet.id === pending.sourceId);
    if (!card || !source) return;
    const amountMinor = Math.round(Number(pending.amountMinor) || 0);
    if (amountMinor <= 0) return;
    const tx = await putRow('transactions', {
      type: 'expense',
      category_id: MRT_RECHARGE_CATEGORY,
      wallet_id: source.id,
      amount_minor: amountMinor,
      note: t('mrt.topUpNote', { name: card.name }),
      transaction_at: Date.now(),
      is_pending: 0,
    });
    await syncMrtCard(null, tx, card);
    window.dispatchEvent(new Event('wp:changed'));
    const amount = amountMinor / (10 ** currencyInfo(data.settings.currency).decimals);
    toast(t('mrt.toppedUp', { amount: taka(amount), wallet: source.name }));
  } catch (error) {
    console.warn('Could not add the pending top-up:', error?.message || error);
  } finally {
    completingTopUp = false;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => {
    if (!document.hidden) completePendingTopUp();
  });
  window.addEventListener('wp:app-resumed', completePendingTopUp);
  window.addEventListener('wp:ready', () => completePendingTopUp());
}

/** Locale label for one stored card type. */
function passTypeLabel(type) {
  return t(type === MRT_CARD_TYPES[1] ? 'mrt.cardTypeRapid' : 'mrt.cardTypeMrt');
}
// The ride sheet opens with the common south-to-north commute ready to log.
const RIDE_DEFAULT_FROM = 'motijheel';
const RIDE_DEFAULT_TO = 'uttara_north';

/** Whole-taka text with the base currency symbol, digits in the current language. */
function taka(whole) {
  return `${currencySymbol()}${localizeDigits(Math.max(0, Math.round(Number(whole) || 0)))}`;
}

/** Station name through the locale so it follows the app language. */
function stationLabel(station) {
  return t(`mrt.stations.${station.id}`);
}

function stationOptions(selectedId) {
  return MRT_STATIONS.map((station) => {
    const label = `${stationLabel(station)} (${station.code})`;
    return `<option value="${escapeHtml(station.id)}" ${station.id === selectedId ? 'selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');
}

/** Balance of one wallet row in the loaded data, in whole base-currency units. */
function cardBalance(data, walletId) {
  const row = walletBalances(data).find((item) => item.wallet.id === walletId);
  return row ? row.balance / 10 ** currencyInfo(data.settings.currency).decimals : 0;
}

function finish(onDone, message, type = 'success') {
  window.dispatchEvent(new Event('wp:changed'));
  closeSheet();
  toast(message, type);
  if (typeof onDone === 'function') onDone();
}

/* ------------------------- Dual-mode setup sheet ------------------------- */

export function openMrtSetupSheet({ root = null, onDone = null } = {}) {
  const status = getMrtNfcStatus();
  const nfc = status.supported;
  let manualOpen = !nfc;
  let passType = PASS_TYPES[0];

  const typeField = () => `
    <div class="field">
      <span class="label">${t('mrt.passType')}</span>
      <div class="segmented" style="width:100%" role="group" aria-label="${escapeHtml(t('mrt.passType'))}">
        ${PASS_TYPES.map((type) => `<button type="button" data-pass-type="${escapeHtml(type)}" aria-pressed="${type === passType}" style="flex:1">${escapeHtml(passTypeLabel(type))}</button>`).join('')}
      </div>
    </div>`;

  const renderManual = () => `
    <div class="mrt-manual" id="mrt-manual" data-tour="mrt-nfc-action" ${manualOpen ? '' : 'hidden'}>
      <div class="field">
        <label class="label" for="mrt-name">${t('mrt.cardName')}</label>
        <input class="input" id="mrt-name" maxlength="40" autocomplete="off" placeholder="${escapeHtml(t('mrt.passDefaultName'))}" />
      </div>
      <div class="field">
        <label class="label" for="mrt-balance">${t('mrt.currentBalance')}</label>
        <input class="input" id="mrt-balance" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="0" />
        <p class="field-hint">${escapeHtml(t('mrt.separateHint'))}</p>
        <p class="field-error" id="mrt-error" hidden></p>
      </div>
      <div class="field">
        <label class="label" for="mrt-serial">${t('mrt.cardNumberOptional')}</label>
        <input class="input" id="mrt-serial" maxlength="24" autocomplete="off" placeholder="${escapeHtml(t('mrt.cardNumberPlaceholder'))}" />
      </div>
    </div>`;

  openSheet({
    title: t('mrt.setupTitle'),
    className: 'mrt-setup-sheet',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('mrt.setupTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        ${typeField()}
        ${nfc ? `
          <div class="mrt-scan-card" id="mrt-scan-card">
            <div class="mrt-radar" aria-hidden="true"><span></span><span></span><span></span>${icon('card', 20)}</div>
            <p class="mrt-scan-title">${t('mrt.scanTitle')}</p>
            <p class="mrt-scan-sub">${t('mrt.scanPrompt')}</p>
            <button class="btn primary block" type="button" data-act="scan" data-tour="mrt-nfc-action">${icon('repeat', 16)} ${t('mrt.scanCardAction')}</button>
            <p class="mrt-scan-error" id="mrt-scan-error" role="alert" hidden></p>
          </div>
          <button class="btn ghost block mrt-manual-toggle" type="button" data-act="toggle-manual" aria-expanded="${manualOpen}">
            ${manualOpen ? t('mrt.useNfcScan') : t('mrt.noNfcManual')}
          </button>` : `
          <p class="mrt-mode-note">${icon('info', 16)} <span>${t('mrt.manualModeNote')}</span></p>`}
        ${renderManual()}
        <div class="sheet-actions">
          <button class="btn primary" type="button" data-act="save">${t('mrt.saveCard')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const manual = sheet.querySelector('#mrt-manual');
      const toggle = sheet.querySelector('[data-act="toggle-manual"]');
      toggle?.addEventListener('click', () => {
        manualOpen = !manualOpen;
        manual.hidden = !manualOpen;
        toggle.setAttribute('aria-expanded', String(manualOpen));
        toggle.textContent = manualOpen ? t('mrt.useNfcScan') : t('mrt.noNfcManual');
      });
      sheet.querySelectorAll('[data-pass-type]').forEach((button) => {
        button.addEventListener('click', () => {
          passType = button.dataset.passType;
          sheet.querySelectorAll('[data-pass-type]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
        });
      });

      const scanButton = sheet.querySelector('[data-act="scan"]');
      scanButton?.addEventListener('click', async () => {
        const errorBox = sheet.querySelector('#mrt-scan-error');
        errorBox.hidden = true;
        setBusy(scanButton, true);
        try {
          const scan = await scanMrtCard();
          const data = await loadAll();
          const result = await applyMrtScanResult(scan, data, { cardType: passType, currency: data.settings.currency });
          const message = result.balanceKnown === false
            ? t('mrt.scanIdOnly', { imported: localizeDigits(result.imported) })
            : t('mrt.scanSaved', { balance: fmtWalletMoney(result.balance, walletCurrency(result.wallet)), imported: result.imported });
          finish(onDone, message);
        } catch (error) {
          setBusy(scanButton, false);
          errorBox.textContent = error?.key ? t(error.key) : (error.message || t('mrt.errors.nfcReadFailed'));
          errorBox.hidden = false;
          // A FeliCa card never reads over Web NFC: show the manual fields now.
          if (error?.code === 'felica_unsupported') {
            manualOpen = true;
            manual.hidden = false;
            toggle?.setAttribute('aria-expanded', 'true');
            if (toggle) toggle.textContent = t('mrt.useNfcScan');
          }
        }
      });

      const saveButton = sheet.querySelector('[data-act="save"]');
      saveButton.addEventListener('click', async () => {
        const errorBox = sheet.querySelector('#mrt-error');
        const rawBalance = sheet.querySelector('#mrt-balance').value.trim();
        const digits = rawBalance.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
        if (!digits || !/^\d+$/.test(digits)) {
          manualOpen = true;
          manual.hidden = false;
          toggle?.setAttribute('aria-expanded', 'true');
          errorBox.textContent = t('mrt.enterBalance');
          errorBox.hidden = false;
          return;
        }
        errorBox.hidden = true;
        setBusy(saveButton, true);
        try {
          const data = await loadAll();
          const currency = data.settings.currency;
          await createManualMrtWallet({
            name: sheet.querySelector('#mrt-name').value.trim(),
            cardType: passType,
            balanceMinor: parseAmountToMinor(rawBalance, currency),
            cardSerial: sheet.querySelector('#mrt-serial').value.trim(),
            currency,
          });
          finish(onDone, t('mrt.cardAdded'));
        } catch (error) {
          setBusy(saveButton, false);
          errorBox.textContent = t('common.couldNotSave', { message: error.message });
          errorBox.hidden = false;
        }
      });
    },
  });
}

/* ------------------------ Line-6 fare / ride sheet ----------------------- */

export async function openMrtRideSheet({ wallet = null, root = null, onDone = null } = {}) {
  const data = await loadAll();
  const card = wallet || mrtCardWallets(data)[0];
  if (!card) {
    toast(t('mrt.errors.noCard'), 'error');
    return;
  }
  const userId = getActiveUserId() || 'guest';
  const balance = cardBalance(data, card.id);
  const pinned = getSavedMrtRoutes(userId);
  const initialFrom = RIDE_DEFAULT_FROM;
  const initialTo = RIDE_DEFAULT_TO;
  let fare = calculateMrtFare(initialFrom, initialTo);

  const routesHtml = (routes) => (routes.length ? routes.map((route) => {
    const from = MRT_STATIONS.find((station) => station.id === route.fromId);
    const to = MRT_STATIONS.find((station) => station.id === route.toId);
    if (!from || !to) return '';
    return `<span class="mrt-route-chip-wrap">
      <button class="chip mrt-route-chip" type="button" data-route-from="${escapeHtml(from.id)}" data-route-to="${escapeHtml(to.id)}">
        ${escapeHtml(`${stationLabel(from)} → ${stationLabel(to)}`)}
      </button>
      <button class="icon-btn mrt-route-del" type="button" data-route-remove="${escapeHtml(route.id)}" aria-label="${escapeHtml(t('mrt.removeRouteAria'))}">${icon('close', 14)}</button>
    </span>`;
  }).join('') : `<p class="field-hint">${t('mrt.noPinnedRoutes')}</p>`);

  const fareHtml = (current) => {
    const fromId = current.fromStation.id;
    const toId = current.toStation.id;
    if (fromId === toId) {
      return `<p class="mrt-fare-same">${t('mrt.sameStation')}</p>`;
    }
    return `
      <div class="mrt-fare-main">
        <span class="mrt-fare-label">${t('mrt.fareLabel')}</span>
        <span class="mrt-fare-amount">${escapeHtml(taka(current.finalBdt))}</span>
      </div>
      <div class="mrt-fare-meta">
        <span class="mrt-fare-base">${escapeHtml(t('mrt.baseFare', { amount: taka(current.baseBdt) }))}</span>
        <span class="mrt-discount-badge">${escapeHtml(t('mrt.passDiscountBadge', { amount: taka(current.discountBdt) }))}</span>
      </div>`;
  };

  openSheet({
    title: t('mrt.rideTitle'),
    // Compact class keeps the sheet small on phone screens.
    className: 'mrt-ride-sheet',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('mrt.rideTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <p class="mrt-sheet-sub">${escapeHtml(t('mrt.rideSubtitle', { name: card.name, balance: taka(balance) }))}</p>
        ${pinned.length ? `<div class="field">
          <span class="label">${t('mrt.pinnedRoutes')}</span>
          <div class="mrt-route-chips" id="mrt-routes">${routesHtml(pinned)}</div>
        </div>` : ''}
        <div class="mrt-station-row">
          <div class="field">
            <label class="label" for="mrt-from">${t('mrt.fromStation')}</label>
            <select class="input" id="mrt-from">${stationOptions(initialFrom)}</select>
          </div>
          <div class="field">
            <label class="label" for="mrt-to">${t('mrt.toStation')}</label>
            <select class="input" id="mrt-to">${stationOptions(initialTo)}</select>
          </div>
        </div>
        <div class="mrt-fare-box" id="mrt-fare" aria-live="polite">${fareHtml(fare)}</div>
        <div class="field">
          <label class="label" for="mrt-note">${t('mrt.noteOptional')}</label>
          <input class="input" id="mrt-note" maxlength="80" autocomplete="off" placeholder="${escapeHtml(t('mrt.notePlaceholder'))}" />
        </div>
        <p class="field-error" id="mrt-ride-error" role="alert" hidden></p>
        <div class="sheet-actions">
          <button class="btn ghost" type="button" data-act="pin">${icon('flag', 15)} ${t('mrt.pinRoute')}</button>
          <button class="btn primary" type="button" data-act="deduct">${icon('bus', 16)} ${t('mrt.deductFare')} · <span id="mrt-deduct-amount">${escapeHtml(taka(fare.finalBdt))}</span></button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const fromSelect = sheet.querySelector('#mrt-from');
      const toSelect = sheet.querySelector('#mrt-to');
      const fareBox = sheet.querySelector('#mrt-fare');
      const amountSpan = sheet.querySelector('#mrt-deduct-amount');
      const deductButton = sheet.querySelector('[data-act="deduct"]');
      const pinButton = sheet.querySelector('[data-act="pin"]');
      const errorBox = sheet.querySelector('#mrt-ride-error');
      let routes = [...pinned];

      const updateFare = () => {
        errorBox.hidden = true;
        fare = calculateMrtFare(fromSelect.value, toSelect.value);
        fareBox.innerHTML = fareHtml(fare);
        amountSpan.textContent = taka(fare.finalBdt);
        deductButton.disabled = fare.fromStation.id === fare.toStation.id;
        pinButton.disabled = fare.fromStation.id === fare.toStation.id;
      };
      fromSelect.addEventListener('change', updateFare);
      toSelect.addEventListener('change', updateFare);

      const wireRoutes = () => {
        const box = sheet.querySelector('#mrt-routes');
        if (!box) return;
        box.innerHTML = routesHtml(routes);
        box.querySelectorAll('[data-route-from]').forEach((chip) => {
          chip.addEventListener('click', () => {
            fromSelect.value = chip.dataset.routeFrom;
            toSelect.value = chip.dataset.routeTo;
            updateFare();
          });
        });
        box.querySelectorAll('[data-route-remove]').forEach((button) => {
          button.addEventListener('click', () => {
            routes = removeMrtRoute(userId, button.dataset.routeRemove);
            wireRoutes();
          });
        });
      };
      if (routes.length) wireRoutes();

      pinButton.addEventListener('click', () => {
        if (fromSelect.value === toSelect.value) return;
        routes = saveMrtRoute(userId, fromSelect.value, toSelect.value);
        // The chips row is added on first pin when the user had none yet.
        let box = sheet.querySelector('#mrt-routes');
        if (!box) {
          box = document.createElement('div');
          box.id = 'mrt-routes';
          box.className = 'mrt-route-chips';
          pinButton.closest('.sheet-body').insertBefore(box, pinButton.closest('.sheet-body').querySelector('.mrt-station-row'));
        }
        wireRoutes();
        toast(t('mrt.routePinned'));
      });

      deductButton.addEventListener('click', async () => {
        if (fromSelect.value === toSelect.value) return;
        setBusy(deductButton, true);
        try {
          const result = await logMrtRide({
            walletId: card.id,
            fromId: fromSelect.value,
            toId: toSelect.value,
            passDiscount: true,
            note: sheet.querySelector('#mrt-note').value.trim(),
          });
          finish(onDone, t('mrt.rideLogged', { amount: taka(result.fare.finalBdt), balance: taka(result.balanceAfter) }));
        } catch (error) {
          setBusy(deductButton, false);
          errorBox.textContent = error?.code === 'insufficient_balance'
            ? t('mrt.errors.notEnoughBalance')
            : (error?.key ? t(error.key) : error.message);
          errorBox.hidden = false;
        }
      });
      updateFare();
    },
  });
}

/* ------------------------------ Top-up sheet ----------------------------- */

export async function openMrtTopUpSheet({ wallet = null, root = null, onDone = null } = {}) {
  const data = await loadAll();
  const card = wallet || mrtCardWallets(data)[0];
  if (!card) {
    toast(t('mrt.errors.noCard'), 'error');
    return;
  }
  // Only wallets in the base currency can pay for a top-up: the expense is in
  // taka and the card receives the same number of whole taka.
  const base = data.settings.currency;
  const sources = walletBalances(data).filter((row) => row.wallet.id && row.wallet.id !== card.id
    && !row.isCard && walletCurrency(row.wallet) === base);
  if (!sources.length) {
    toast(t('mrt.errors.noSourceWallet'), 'error');
    return;
  }
  const defaultSource = sources.find((row) => row.wallet.is_default) || sources[0];
  let amountBdt = TOP_UP_AMOUNTS[2]; // 500 is the common recharge.

  openSheet({
    title: t('mrt.topUpTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('mrt.topUpTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <p class="mrt-sheet-sub">${escapeHtml(t('mrt.topUpSubtitle', { name: card.name, balance: taka(cardBalance(data, card.id)) }))}</p>
        <div class="field">
          <label class="label" for="mrt-topup-source">${t('mrt.payFrom')}</label>
          <select class="input" id="mrt-topup-source">
            ${sources.map((row) => `<option value="${escapeHtml(row.wallet.id)}" ${row.wallet.id === defaultSource.wallet.id ? 'selected' : ''}>${escapeHtml(`${row.wallet.name} · ${fmtWalletMoney(row.balance, row.currency)}`)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <span class="label">${t('mrt.topUpAmount')}</span>
          <div class="chips" role="group" aria-label="${escapeHtml(t('mrt.topUpAmount'))}">
            ${TOP_UP_AMOUNTS.map((amount) => `<button class="chip mrt-amount-chip" type="button" data-topup-amount="${amount}" aria-pressed="${amount === amountBdt}">${escapeHtml(taka(amount))}</button>`).join('')}
          </div>
          <label class="label" for="mrt-topup-amount" style="margin-top:12px">${t('mrt.customAmount')}</label>
          <input class="input" id="mrt-topup-amount" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="${escapeHtml(taka(amountBdt))}" />
        </div>
        <p class="field-hint">${escapeHtml(t('mrt.topUpHint'))}</p>
        <p class="field-hint">${escapeHtml(t('mrt.topUpOfficialNote'))}</p>
        <p class="field-error" id="mrt-topup-error" role="alert" hidden></p>
        <div class="sheet-actions">
          <button class="btn primary" type="button" data-act="topup">${icon('plus', 16)} ${t('mrt.topUpAction')} · <span id="mrt-topup-summary">${escapeHtml(taka(amountBdt))}</span></button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const customInput = sheet.querySelector('#mrt-topup-amount');
      const summary = sheet.querySelector('#mrt-topup-summary');
      const errorBox = sheet.querySelector('#mrt-topup-error');
      const chips = [...sheet.querySelectorAll('[data-topup-amount]')];
      const setAmount = (value) => {
        amountBdt = Math.max(0, Math.round(Number(value) || 0));
        summary.textContent = taka(amountBdt);
        errorBox.hidden = true;
      };
      chips.forEach((chip) => {
        chip.addEventListener('click', () => {
          chips.forEach((item) => item.setAttribute('aria-pressed', String(item === chip)));
          customInput.value = '';
          setAmount(Number(chip.dataset.topupAmount));
        });
      });
      customInput.addEventListener('input', () => {
        chips.forEach((item) => item.setAttribute('aria-pressed', 'false'));
        setAmount(parseAmountToMinor(customInput.value));
      });

      const saveButton = sheet.querySelector('[data-act="topup"]');
      saveButton.addEventListener('click', async () => {
        if (!amountBdt || amountBdt <= 0) {
          errorBox.textContent = t('mrt.enterAmount');
          errorBox.hidden = false;
          return;
        }
        const source = sources.find((row) => row.wallet.id === sheet.querySelector('#mrt-topup-source').value) || defaultSource;
        const minor = Math.round(amountBdt * 10 ** currencyInfo(data.settings.currency).decimals);
        if (!minor || minor <= 0) {
          errorBox.textContent = t('mrt.enterAmount');
          errorBox.hidden = false;
          return;
        }
        // Remember the choice, open the official payment page, then add the
        // top-up to the card when the user returns to the app.
        savePendingTopUp({
          walletId: card.id,
          sourceId: source.wallet.id,
          amountMinor: minor,
          createdAt: Date.now(),
        });
        closeSheet();
        toast(t('mrt.topUpOpening'));
        openPaymentSite();
        if (typeof onDone === 'function') onDone();
      });
    },
  });
}

/* --------------------------- Reconcile balance --------------------------- */

export async function openMrtReconcileSheet({ wallet = null, root = null, onDone = null } = {}) {
  const data = await loadAll();
  const card = wallet || mrtCardWallets(data)[0];
  if (!card) {
    toast(t('mrt.errors.noCard'), 'error');
    return;
  }
  const current = cardBalance(data, card.id);

  openSheet({
    title: t('mrt.reconcileTitle'),
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${t('mrt.reconcileTitle')}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <p class="mrt-sheet-sub">${escapeHtml(t('mrt.reconcileSubtitle', { name: card.name, balance: taka(current) }))}</p>
        <div class="field">
          <label class="label" for="mrt-actual">${t('mrt.actualBalance')}</label>
          <input class="input" id="mrt-actual" inputmode="numeric" maxlength="6" autocomplete="off"
            value="${escapeHtml(localizeDigits(Math.max(0, Math.round(current))))}" placeholder="0" />
          <p class="field-hint">${escapeHtml(t('mrt.reconcileHint'))}</p>
          <p class="field-error" id="mrt-reconcile-error" role="alert" hidden></p>
        </div>
        <div class="sheet-actions">
          <button class="btn primary" type="button" data-act="save">${t('mrt.reconcileSave')}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const saveButton = sheet.querySelector('[data-act="save"]');
      saveButton.addEventListener('click', async () => {
        const errorBox = sheet.querySelector('#mrt-reconcile-error');
        const raw = sheet.querySelector('#mrt-actual').value.trim();
        const ascii = raw.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
        if (!ascii || !/^\d+$/.test(ascii)) {
          errorBox.textContent = t('mrt.enterBalance');
          errorBox.hidden = false;
          return;
        }
        setBusy(saveButton, true);
        try {
          const target = parseAmountToMinor(raw);
          await reconcileMrtBalance(card, target, data);
          finish(onDone, t('mrt.reconciled', { balance: taka(target / 10 ** currencyInfo(data.settings.currency).decimals) }));
        } catch (error) {
          setBusy(saveButton, false);
          errorBox.textContent = t('common.couldNotSave', { message: error.message });
          errorBox.hidden = false;
        }
      });
    },
  });
}
