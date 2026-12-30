/**
 * WalletTrip list: active trips, monthly creation quota, create wizard and
 * join-by-code flow. All reads come from the per-user IndexedDB cache.
 */

import {
  escapeHtml, icon, toast, openSheet, closeSheet, setBusy, fmtMoney, fmtDate, confirmSheet,
  parseAmountToMinor, currencyName, todayInputValue, inputValueToMs, CURRENCIES,
} from '../ui.js';
import { t, localizeDigits } from '../i18n.js';
import { getMeta, setMeta, getTripState, applyTripSnapshot, getActiveUserId } from '../db-offline.js';
import { request, isOnline, refreshTrips, refreshEntitlements, refreshPremiumCache, syncNow } from '../api.js';
import { tripSummary, canCreateTrip, TRIP_CATEGORY_DEFAULTS, canManageTrip } from '../trip-store.js';
import { navigate } from '../router.js';
import { openPremiumSheet } from './family.js';

const TRIP_CURRENCIES = ['BDT', 'INR', 'USD', 'EUR', 'GBP', 'SAR', 'AED', 'MYR', 'SGD', 'PKR', 'LKR', 'NPR'];

function stateFromLocal(state) {
  return {
    trips: state.trips || [],
    members: state.members || [],
    categoryBudgets: state.categoryBudgets || [],
    transactions: state.transactions || [],
    notifications: state.notifications || [],
    entitlements: state.entitlements || null,
    quota: state.quota || null,
  };
}

function tripCardHtml(trip, data) {
  const summary = tripSummary(trip, data.members, data.categoryBudgets, data.transactions);
  const currency = trip.currency || 'BDT';
  const role = trip.my_role || trip.role || 'member';
  const archived = Boolean(trip.archived_at) || trip.status === 'archived';
  const validUntil = Number(trip.valid_until || 0);
  const expired = !archived && (trip.status === 'chat_expired' || (validUntil > 0 && validUntil <= Date.now()));
  const expiring = !archived && !expired && validUntil > 0 && validUntil <= Date.now() + 3 * 86400000;
  const isHead = role === 'head';
  const isModerator = canManageTrip({ role });
  const showDelete = archived && isModerator;
  const showEdit = isHead && !archived && !expired;
  const hasAction = showDelete || showEdit;
  const statusClass = archived ? 'is-archived' : expired ? 'is-expired' : expiring ? 'is-warn' : 'is-active';
  const statusLabel = archived ? t('trip.statusArchived') : expired ? t('trip.statusExpired') : expiring ? t('trip.expiringSoon') : t('trip.statusActive');
  return `
    <div class="trip-card-wrap${hasAction ? ' has-edit' : ''}${archived ? ' is-archived' : ''}">
      <a class="card trip-card pressable${archived ? ' is-archived' : ''}" href="/trip/${encodeURIComponent(trip.id)}" data-route="/trip/${escapeHtml(trip.id)}">
        <div class="trip-card-head">
          <span class="tile tile-teal">${icon('plane', 22)}</span>
          <div class="trip-card-main">
            <span class="trip-card-title">${escapeHtml(trip.name)}</span>
            <span class="field-hint">${escapeHtml(trip.start_date || '')}${trip.end_date && trip.end_date !== trip.start_date ? ` — ${escapeHtml(trip.end_date)}` : ''} · ${escapeHtml(t('trip.membersCount', { count: localizeDigits(String(summary.actualMembers)) }))}${archived ? ` · ${escapeHtml(t('trip.notActive'))}` : ''}</span>
          </div>
          <span class="trip-status ${statusClass}">${escapeHtml(statusLabel)}</span>
        </div>
        <div class="trip-card-stats">
          <span><small>${t('trip.budgetLabel')}</small><strong>${escapeHtml(fmtMoney(summary.totalBudgetMinor, { currency, decimals: 0 }))}</strong></span>
          <span><small>${t('trip.spentLabel')}</small><strong>${escapeHtml(fmtMoney(summary.totalExpenseMinor, { currency, decimals: 0 }))}</strong></span>
          <span><small>${t('trip.remainingLabel')}</small><strong>${escapeHtml(fmtMoney(summary.netRemainingMinor, { currency, decimals: 0 }))}</strong></span>
        </div>
      </a>
      ${showDelete ? `<button class="icon-btn trip-card-edit is-danger" type="button" data-trip-delete-card="${escapeHtml(trip.id)}" aria-label="${escapeHtml(t('trip.deleteTrip'))}" title="${escapeHtml(t('trip.deleteTrip'))}">${icon('trash', 17)}</button>` : ''}
      ${showEdit ? `<button class="icon-btn trip-card-edit" type="button" data-trip-edit="${escapeHtml(trip.id)}" aria-label="${escapeHtml(t('trip.editTrip'))}" title="${escapeHtml(t('trip.editTrip'))}">${icon('edit', 17)}</button>` : ''}
    </div>`;
}

export async function render(root) {
  let data = stateFromLocal(await getTripState());
  const paint = () => {
    const canCreate = canCreateTrip(data.entitlements);
    const max = Number(data.quota?.max ?? data.entitlements?.max_trips_per_month ?? 2);
    const used = Number(data.quota?.used ?? data.entitlements?.trips_used_this_month ?? 0);
    const unread = (data.notifications || []).filter((row) => !row.read_at).length;
    const trips = (data.trips || []).slice().sort((a, b) => (
      Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at))
      || Number(b.created_at || 0) - Number(a.created_at || 0)
    ));
    const now = Date.now();
    const expiringTrips = trips.filter((trip) => {
      if (trip.archived_at || trip.status === 'chat_expired' || trip.status === 'archived') return false;
      const validUntil = Number(trip.valid_until || 0);
      return validUntil > now && validUntil <= now + 3 * 86400000;
    });
    root.className = 'view view-trips';
    root.innerHTML = `
      <div class="page-head trip-head">
        <button class="settings-back" type="button" data-trips-back aria-label="${escapeHtml(t('settings.backAria'))}">${icon('arrowLeft', 20)}</button>
        <div class="page-head-main">
          <h1 class="page-title">${escapeHtml(t('trip.title'))}</h1>
          <p class="page-sub">${escapeHtml(t('trip.subtitle'))}</p>
        </div>
        ${unread ? `<span class="trip-unread-badge" aria-label="${escapeHtml(t('trip.unreadNotifications', { count: localizeDigits(String(unread)) }))}">${icon('bell', 14)} ${localizeDigits(String(unread))}</span>` : ''}
      </div>

      <section class="trip-quota-row">
        <span class="trip-quota-pill">${icon('sparkles', 14)} ${escapeHtml(t('trip.quota', { used: localizeDigits(String(used)), max: localizeDigits(String(max)) }))}</span>
        <span class="field-hint">${escapeHtml(t('trip.quotaHint'))}</span>
      </section>

      ${expiringTrips.length ? `<div class="card trip-expiry-alert" role="status">
        ${icon('clock', 18)}
        <div class="trip-expiry-alert-text">
          ${expiringTrips.map((trip) => `<span>${escapeHtml(t('trip.expiryAlert', { name: trip.name, date: fmtDate(Number(trip.valid_until), 'long') }))}</span>`).join('')}
        </div>
      </div>` : ''}

      <div class="trip-actions">
        <button class="btn primary" type="button" data-trip-create>${icon('plus', 17)} ${escapeHtml(t('trip.create'))}</button>
        <button class="btn" type="button" data-trip-join>${icon('users', 17)} ${escapeHtml(t('trip.join'))}</button>
      </div>

      ${trips.length ? `<div class="trip-list">${trips.map((trip) => tripCardHtml(trip, data)).join('')}</div>` : `
        <div class="empty trip-empty">
          <div class="empty-icon">${icon('plane', 24)}</div>
          <h3>${escapeHtml(t('trip.emptyTitle'))}</h3>
          <p>${escapeHtml(t('trip.emptyBody'))}</p>
          ${canCreate ? '' : `<button class="btn primary" type="button" data-trip-upgrade>${icon('sparkles', 17)} ${escapeHtml(t('trip.openPremium'))}</button>`}
        </div>`}

      <section class="card trip-info-card">
        <div class="family-card-head">
          <span class="tile tile-teal">${icon('lock', 20)}</span>
          <div>
            <h2 class="card-title">${escapeHtml(t('trip.isolationTitle'))}</h2>
            <p class="chart-sub">${escapeHtml(t('trip.isolationBody'))}</p>
          </div>
        </div>
      </section>`;

    root.querySelector('[data-trips-back]')?.addEventListener('click', () => navigate('/'));
    root.querySelector('[data-trip-create]')?.addEventListener('click', () => {
      if (!canCreateTrip(data.entitlements)) { openPremiumSheet({ root, planCode: 'trip' }); return; }
      openCreateTripSheet({ root, entitlements: data.entitlements, quota: data.quota });
    });
    root.querySelector('[data-trip-join]')?.addEventListener('click', () => openJoinTripSheet({ root }));
    root.querySelector('[data-trip-upgrade]')?.addEventListener('click', () => openPremiumSheet({ root, planCode: 'trip' }));
    root.querySelectorAll('[data-trip-edit]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const trip = (data.trips || []).find((row) => row.id === button.dataset.tripEdit);
        if (!trip) return;
        openCreateTripSheet({
          root,
          entitlements: data.entitlements,
          quota: data.quota,
          trip,
          categoryBudgets: (data.categoryBudgets || []).filter((row) => row.trip_id === trip.id),
          onSaved: async () => {
            data = stateFromLocal(await getTripState());
            paint();
          },
        });
      });
    });
    root.querySelectorAll('[data-trip-delete-card]').forEach((button) => {
      button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const trip = (data.trips || []).find((row) => row.id === button.dataset.tripDeleteCard);
        if (!trip) return;
        const ok = await confirmSheet({
          title: t('trip.deleteTitle'),
          message: t('trip.deleteWarning', { name: trip.name }),
          confirmLabel: t('trip.deleteForever'),
          danger: true,
        });
        if (!ok) return;
        if (!isOnline()) { toast(t('trip.needsOnline'), 'error'); return; }
        try {
          await request(`/api/trips/${encodeURIComponent(trip.id)}`, {
            method: 'DELETE', body: { confirmName: trip.name }, timeout: 30_000,
          });
          await refreshTrips();
          data = stateFromLocal(await getTripState());
          paint();
          toast(t('trip.deleted'));
        } catch (error) {
          toast(error.message || t('trip.deleteFailed'), 'error');
        }
      });
    });
    root.querySelectorAll('[data-route]').forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        navigate(link.getAttribute('href'));
      });
    });
  };

  // A deep-link join path (/trip/join/CODE) arrives here through the router.
  const joinMatch = window.location.pathname.match(/^\/trip\/join\/([A-Za-z0-9]{6,8})\/?$/);
  if (joinMatch) {
    openJoinTripSheet({ root, code: joinMatch[1].toUpperCase(), autoSubmit: true });
  }

  paint();
  if (isOnline()) {
    Promise.all([refreshTrips(), refreshEntitlements()]).then(async () => {
      if (!getActiveUserId() || !window.location.pathname.startsWith('/trips')) return;
      data = stateFromLocal(await getTripState());
      paint();
    }).catch(() => {});
  }
}

export function openJoinTripSheet({ root, code = '', autoSubmit = false }) {
  const submitJoin = async (sheet, close, value) => {
    const codeValue = String(value || '').trim().toUpperCase();
    const errorBox = sheet.querySelector('#trip-join-error');
    errorBox.hidden = true;
    if (!/^[A-Z0-9]{6,8}$/.test(codeValue)) {
      errorBox.textContent = t('trip.joinCodeRequired');
      errorBox.hidden = false;
      return;
    }
    if (!isOnline()) { errorBox.textContent = t('trip.needsOnline'); errorBox.hidden = false; return; }
    const button = sheet.querySelector('#trip-join-submit');
    setBusy(button, true, t('trip.joining'));
    try {
      const response = await request('/api/trips/join', { method: 'POST', body: { invite_code: codeValue }, timeout: 25_000 });
      const payload = response?.data || {};
      await applyTripSnapshot({ ...payload, trips: undefined });
      await refreshTrips();
      close();
      toast(t('trip.joined'));
      window.dispatchEvent(new Event('wp:changed'));
      if (payload.trip?.id) navigate(`/trip/${payload.trip.id}`);
      else window.location.reload();
    } catch (error) {
      errorBox.textContent = error.message || t('trip.joinFailed');
      errorBox.hidden = false;
      setBusy(button, false);
    }
  };

  openSheet({
    title: t('trip.joinTitle'),
    className: 'trip-join-sheet',
    render: () => `
      <div class="sheet-head trip-join-head">
        <div class="trip-join-title-row">
          <span class="tile tile-teal trip-join-icon">${icon('users', 20)}</span>
          <div class="trip-join-title-text">
            <h2 class="sheet-title">${escapeHtml(t('trip.joinTitle'))}</h2>
            <p class="field-hint" id="trip-join-hint">${escapeHtml(t('trip.joinHint'))}</p>
          </div>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close', 20)}</button>
      </div>
      <div class="sheet-body trip-join-body">
        <form class="family-form trip-join-form" id="trip-join-form" novalidate>
          <div class="field">
            <label class="label" for="trip-join-code">${escapeHtml(t('trip.joinCodeLabel'))}</label>
            <div class="trip-code-wrap">
              <input class="input trip-code-input" id="trip-join-code" inputmode="text" autocomplete="off"
                autocapitalize="characters" spellcheck="false" maxlength="8"
                value="${escapeHtml(code)}" placeholder="${escapeHtml(t('trip.joinCodePlaceholder'))}"
                aria-describedby="trip-join-hint" />
            </div>
          </div>
          <p class="field-error" id="trip-join-error" role="alert" hidden></p>
          <div class="sheet-actions trip-join-actions">
            <button class="btn" type="button" data-act="close">${escapeHtml(t('common.cancel'))}</button>
            <button class="btn primary" id="trip-join-submit" type="submit">${icon('check', 18)} ${escapeHtml(t('trip.joinButton'))}</button>
          </div>
        </form>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      const form = sheet.querySelector('#trip-join-form');
      const input = sheet.querySelector('#trip-join-code');
      input.addEventListener('input', () => {
        input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitJoin(sheet, close, input.value);
      });
      if (autoSubmit && code) setTimeout(() => submitJoin(sheet, close, code), 150);
    },
  });
}

export function openCreateTripSheet({ root, entitlements, quota, trip = null, categoryBudgets = [], onSaved = null }) {
  const editing = !!trip;
  const defaultCurrency = trip?.currency || 'BDT';
  const categories = TRIP_CATEGORY_DEFAULTS;
  const max = Number(quota?.max ?? entitlements?.max_trips_per_month ?? 2);
  const used = Number(quota?.used ?? entitlements?.trips_used_this_month ?? 0);
  const remaining = Math.max(max - used, 0);
  const currencyOptions = TRIP_CURRENCIES.includes(defaultCurrency)
    ? TRIP_CURRENCIES : [defaultCurrency, ...TRIP_CURRENCIES];
  const minorToInput = (minor, currency) => {
    const decimals = currency === 'JPY' || currency === 'KRW' ? 0 : 2;
    return (Number(minor || 0) / 10 ** decimals).toFixed(decimals).replace(/\.00$/, '');
  };
  const budgetByKey = new Map((categoryBudgets || []).map((row) => [row.category_key, row.budget_minor]));
  const validValue = editing && trip.valid_until
    ? new Date(Number(trip.valid_until)).toISOString().slice(0, 10)
    : todayInputValue(Date.now() + 7 * 86400000);

  openSheet({
    title: editing ? t('trip.editTitle') : t('trip.createTitle'),
    fullscreen: true,
    className: 'trip-create-sheet',
    render: () => `
      <div class="sheet-head">
        <div>
          ${editing ? '' : `<p class="field-hint">${escapeHtml(t('trip.quota', { used: localizeDigits(String(used)), max: localizeDigits(String(max)) }))}</p>`}
          <h2 class="sheet-title">${escapeHtml(editing ? t('trip.editTitle') : t('trip.createTitle'))}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        ${editing ? '' : `<p class="sheet-hint">${escapeHtml(t('trip.createHint', { remaining: localizeDigits(String(remaining)) }))}</p>`}
        <form class="family-form trip-create-form" id="trip-create-form" novalidate>
          <div class="field">
            <label class="label" for="trip-name">${escapeHtml(t('trip.nameLabel'))}</label>
            <input class="input" id="trip-name" maxlength="80" autocomplete="off" placeholder="${escapeHtml(t('trip.namePlaceholder'))}" value="${escapeHtml(trip?.name || '')}" />
          </div>
          <div class="form-row">
            <div class="field">
              <label class="label" for="trip-currency">${escapeHtml(t('trip.currency'))}</label>
              <select class="select" id="trip-currency">
                ${currencyOptions.map((code) => `<option value="${code}" ${code === defaultCurrency ? 'selected' : ''}>${escapeHtml(code)} · ${escapeHtml(currencyName(code))}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label class="label" for="trip-planned">${escapeHtml(t('trip.plannedMembers'))}</label>
              <input class="input" id="trip-planned" inputmode="numeric" min="1" max="500" value="${escapeHtml(String(trip?.planned_members || 10))}" />
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label class="label" for="trip-start">${escapeHtml(t('trip.startDate'))}</label>
              <input class="input" id="trip-start" type="date" value="${escapeHtml(trip?.start_date || todayInputValue())}" />
            </div>
            <div class="field">
              <label class="label" for="trip-end">${escapeHtml(t('trip.endDate'))}</label>
              <input class="input" id="trip-end" type="date" value="${escapeHtml(trip?.end_date || todayInputValue())}" />
            </div>
          </div>
          <div class="field">
            <label class="label" for="trip-valid">${escapeHtml(t('trip.validUntil'))}</label>
            <input class="input" id="trip-valid" type="date" value="${escapeHtml(validValue)}" />
            <p class="field-hint">${escapeHtml(t('trip.validHint'))}</p>
          </div>
          <div class="form-row">
            <div class="field">
              <label class="label" for="trip-total-budget">${escapeHtml(t('trip.totalBudget'))}</label>
              <input class="input" id="trip-total-budget" inputmode="decimal" autocomplete="off" placeholder="0" value="${editing ? escapeHtml(minorToInput(trip.total_budget_minor, defaultCurrency)) : ''}" />
            </div>
            <div class="field">
              <label class="label" for="trip-per-head">${escapeHtml(t('trip.perHeadBudget'))}</label>
              <input class="input" id="trip-per-head" inputmode="decimal" autocomplete="off" placeholder="0" value="${editing ? escapeHtml(minorToInput(trip.per_head_budget_minor, defaultCurrency)) : ''}" />
              <p class="field-hint">${escapeHtml(t('trip.perHeadHint'))}</p>
            </div>
          </div>
          <details class="trip-category-details">
            <summary>${escapeHtml(t('trip.categoryBudgets'))}</summary>
            <div class="trip-category-grid">
              ${categories.map((cat) => `
                <div class="field">
                  <label class="label" for="tcb-${cat.key}">${escapeHtml(t(`trip.cat.${cat.key}`))}</label>
                  <input class="input" id="tcb-${cat.key}" data-cat-key="${cat.key}" inputmode="decimal" autocomplete="off" placeholder="0" value="${budgetByKey.has(cat.key) ? escapeHtml(minorToInput(budgetByKey.get(cat.key), defaultCurrency)) : ''}" />
                </div>`).join('')}
            </div>
          </details>
          <div class="field">
            <label class="label" for="trip-footer">${escapeHtml(t('trip.footerNote'))} <span class="field-hint">${escapeHtml(t('dashboard.optional'))}</span></label>
            <input class="input" id="trip-footer" maxlength="200" value="${escapeHtml(editing ? (trip.report_footer_note || '') : 'অবশিষ্ট টাকা চাহিয়া লজ্জা দিবেন না')}" />
          </div>
          <p class="field-error" id="trip-create-error" role="alert" hidden></p>
          <div class="trip-create-actions">
            <button class="btn" type="button" data-act="close">${escapeHtml(t('common.cancel'))}</button>
            <button class="btn primary" id="trip-create-submit" type="submit">${icon('check', 18)} ${escapeHtml(editing ? t('trip.updateButton') : t('trip.createButton'))}</button>
          </div>
        </form>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      const form = sheet.querySelector('#trip-create-form');
      const currencySelect = sheet.querySelector('#trip-currency');
      const plannedInput = sheet.querySelector('#trip-planned');
      const totalInput = sheet.querySelector('#trip-total-budget');
      const perHeadInput = sheet.querySelector('#trip-per-head');
      const errorBox = sheet.querySelector('#trip-create-error');
      let perHeadTouched = editing;
      const recalcPerHead = () => {
        if (perHeadTouched) return;
        const currency = currencySelect.value;
        const totalMinor = parseAmountToMinor(totalInput.value, currency);
        const planned = Math.max(1, Number(plannedInput.value) || 1);
        if (totalMinor > 0) {
          const perHeadMinor = Math.round(totalMinor / planned);
          const decimals = currency === 'JPY' || currency === 'KRW' ? 0 : 2;
          perHeadInput.value = (perHeadMinor / 10 ** decimals).toFixed(decimals).replace(/\.00$/, '');
        }
      };
      totalInput.addEventListener('input', recalcPerHead);
      plannedInput.addEventListener('input', recalcPerHead);
      currencySelect.addEventListener('change', recalcPerHead);
      perHeadInput.addEventListener('input', () => { perHeadTouched = perHeadInput.value.trim() !== ''; });

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorBox.hidden = true;
        const showError = (message) => { errorBox.textContent = message; errorBox.hidden = false; };
        const name = sheet.querySelector('#trip-name').value.trim();
        const currency = currencySelect.value;
        const startDate = sheet.querySelector('#trip-start').value;
        const endDate = sheet.querySelector('#trip-end').value;
        const validDate = sheet.querySelector('#trip-valid').value;
        const planned = Number(plannedInput.value);
        const totalMinor = parseAmountToMinor(totalInput.value || '0', currency);
        const perHeadMinor = perHeadInput.value.trim() === ''
          ? Math.round(totalMinor / Math.max(planned, 1))
          : parseAmountToMinor(perHeadInput.value, currency);
        if (!name) { showError(t('trip.nameRequired')); return; }
        if (!startDate || !endDate) { showError(t('trip.datesRequired')); return; }
        if (endDate < startDate) { showError(t('trip.endBeforeStart')); return; }
        if (!validDate) { showError(t('trip.validRequired')); return; }
        if (!Number.isFinite(planned) || planned < 1) { showError(t('trip.plannedRequired')); return; }
        if (totalMinor < 0 || perHeadMinor < 0) { showError(t('trip.budgetInvalid')); return; }
        if (!isOnline()) { showError(t('trip.needsOnline')); return; }
        const validUntil = inputValueToMs(validDate) + 24 * 60 * 60 * 1000 - 1;
        if (!Number.isFinite(validUntil)) { showError(t('trip.validRequired')); return; }
        const categoryBudgets = [];
        sheet.querySelectorAll('[data-cat-key]').forEach((input) => {
          const value = input.value.trim();
          if (!value) return;
          const minor = parseAmountToMinor(value, currency);
          if (minor > 0) {
            categoryBudgets.push({
              category_key: input.dataset.catKey,
              label: t(`trip.cat.${input.dataset.catKey}`),
              budget_minor: minor,
            });
          }
        });
        const button = sheet.querySelector('#trip-create-submit');
        setBusy(button, true, editing ? t('trip.updating') : t('trip.creating'));
        try {
          const response = await request(editing ? `/api/trips/${encodeURIComponent(trip.id)}` : '/api/trips', {
            method: editing ? 'PATCH' : 'POST',
            body: {
              name, currency, start_date: startDate, end_date: endDate, valid_until: validUntil,
              planned_members: planned, total_budget_minor: totalMinor,
              per_head_budget_minor: perHeadMinor,
              report_footer_note: sheet.querySelector('#trip-footer').value.trim(),
              category_budgets: categoryBudgets,
            },
            timeout: 30_000,
          });
          const payload = response?.data || {};
          if (editing && payload.trip?.id) {
            await applyTripSnapshot(payload);
            close();
            toast(t('trip.updated'));
            window.dispatchEvent(new Event('wp:changed'));
            if (typeof onSaved === 'function') await onSaved(payload);
            return;
          }
          if (payload.trip?.id) {
            await applyTripSnapshot({ ...payload, trips: undefined });
            close();
            toast(t('trip.created'));
            window.dispatchEvent(new Event('wp:changed'));
            navigate(`/trip/${payload.trip.id}`);
            return;
          }
          throw new Error(t(editing ? 'trip.updateFailed' : 'trip.createFailed'));
        } catch (error) {
          showError(error.message || t(editing ? 'trip.updateFailed' : 'trip.createFailed'));
          setBusy(button, false);
        }
      });
    },
  });
}
