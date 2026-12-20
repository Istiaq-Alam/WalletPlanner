/**
 * Sign in, sign up, Google Sign-In, email codes and account switching.
 *
 * A session token comes from `/api/auth/*`. The token and a local PBKDF2
 * verifier are stored in the device vault (`wp_accounts`), so a known account
 * can be reopened with its password while offline.
 *
 * Modes: signin, signup, otp (6-digit code), forgot (email then code+password),
 * unlock (saved accounts on this device).
 */

import { apiBase, syncNow } from '../api.js';
import {
  getDeviceAccounts,
  saveDeviceAccount,
  updateDeviceAccount,
  removeDeviceAccount,
  getActiveUserId,
  setActiveUser,
  clearActiveUser,
} from '../db-offline.js';
import { toast, openSheet, icon, escapeHtml, isAccountActive, presenceDot } from '../ui.js';
import { t, currentLanguage } from '../i18n.js';

const ITERATIONS = 100000;
const enc = new TextEncoder();
// hl follows the page language so Google's label matches the rest of the page.
const gisSrc = () => `https://accounts.google.com/gsi/client?hl=${currentLanguage()}`;

const hex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
const bytes = (text) => Uint8Array.from(text.match(/.{2}/g)?.map((pair) => parseInt(pair, 16)) || []);

async function derive(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: bytes(saltHex), iterations: ITERATIONS, hash: 'SHA-256' },
    key,
    256,
  );
  return `pbkdf2$${ITERATIONS}$${saltHex}$${hex(new Uint8Array(bits))}`;
}

function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Check a typed password against the stored verifier. */
export async function checkPassword(account, password) {
  if (!account?.salt || !account?.verifier) return false;
  const candidate = await derive(password, account.salt);
  return sameText(candidate, account.verifier);
}

async function api(path, payload, options = {}) {
  const response = await fetch(`${apiBase()}${path}`, {
    method: options.method || 'POST',
    headers: { 'content-type': 'application/json' },
    body: options.method === 'GET' ? undefined : JSON.stringify(payload),
  });
  let data = null;
  try {
    data = await response.json();
  } catch { /* empty body */ }
  if (!response.ok) {
    const error = new Error(data?.error?.message || t('auth.requestFailed', { status: response.status }));
    error.status = response.status;
    error.code = data?.error?.code || '';
    throw error;
  }
  return data?.data || {};
}

/** Store the new session and open that account's ledger. */
export async function commitSession({ token, user }, password) {
  const saltHex = hex(crypto.getRandomValues(new Uint8Array(16)));
  const verifier = password ? await derive(password, saltHex) : '';
  saveDeviceAccount({
    id: user.id,
    name: user.name || user.email,
    email: user.email,
    role: user.role,
    avatar: user.avatar_url || '',
    token,
    salt: saltHex,
    verifier,
  });
  await setActiveUser(user.id);
  // Pull this account's data now, so a new device shows what the other devices
  // saved. Await it: the reload in afterSignIn() then paints full data, not an
  // empty ledger that fills in a second later.
  try {
    await syncNow({ force: true });
  } catch (error) {
    console.warn('First sync after sign-in failed:', error.message);
  }
}

export async function signOut({ wipe = false } = {}) {
  const id = getActiveUserId();
  try {
    const { removeDeviceFromNotifications } = await import('../notifications.js');
    await removeDeviceFromNotifications();
  } catch { /* offline is fine; the session still ends */ }
  try {
    await fetch(`${apiBase()}/api/auth/logout`, { method: 'POST' });
  } catch { /* offline is fine: the token dies on its own */ }
  if (id) {
    if (wipe) await removeDeviceAccount(id, { wipe: true });
    else {
      updateDeviceAccount(id, { token: '' });
      await clearActiveUser();
    }
  }
  window.dispatchEvent(new CustomEvent('wp:changed'));
}

/** Point the app at a saved account after an offline password check. */
export async function useAccount(id) {
  await setActiveUser(id);
  window.dispatchEvent(new CustomEvent('wp:changed'));
}

/**
 * Ask the server whether a saved session still belongs to a live account.
 * Offline means "keep it for later"; a deleted account must be removed.
 */
async function validateSavedAccount(account) {
  if (!account?.token || navigator.onLine === false) return 'offline';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${apiBase()}/api/auth/me`, {
      headers: { Authorization: `Bearer ${account.token}` },
      signal: controller.signal,
    });
    if (response.ok) {
      const data = await response.json().catch(() => null);
      const user = data?.data?.user;
      if (user?.id && user.id !== account.id) return 'deleted';
      if (user) {
        const patch = {};
        if (user.name && user.name !== account.name) patch.name = user.name;
        if (user.role && user.role !== account.role) patch.role = user.role;
        const avatar = /^https:\/\//.test(user.avatar_url || '') ? user.avatar_url : '';
        if (avatar && avatar !== account.avatar) patch.avatar = avatar;
        if (Object.keys(patch).length) updateDeviceAccount(account.id, patch);
      }
      return 'ok';
    }
    let code = '';
    try { code = (await response.json())?.error?.code || ''; } catch { /* not JSON */ }
    if (response.status === 401) return code === 'account_deleted' ? 'deleted' : 'expired';
    return 'error';
  } catch {
    return 'offline';
  } finally {
    clearTimeout(timer);
  }
}

/** Remove saved accounts the server says no longer exist. */
async function pruneSavedAccounts() {
  if (navigator.onLine === false) return;
  for (const account of getDeviceAccounts()) {
    if (!account.token) continue;
    const state = await validateSavedAccount(account);
    if (state === 'deleted') await removeDeviceAccount(account.id, { wipe: true });
    else if (state === 'expired') updateDeviceAccount(account.id, { token: '' });
  }
}

/* ------------------------------ Google helper ----------------------------- */

let gisPromise = null;

function loadGoogleScript() {
  if (window.google?.accounts?.id) return Promise.resolve(true);
  if (!gisPromise) {
    gisPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = gisSrc();
      script.async = true;
      script.defer = true;
      script.onload = () => resolve(Boolean(window.google?.accounts?.id));
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
  }
  return gisPromise;
}

/* --------------------------------- screens -------------------------------- */

export async function render(root) {
  await pruneSavedAccounts();
  const accounts = getDeviceAccounts();
  const activeId = getActiveUserId();
  // A saved account with no token lost its server session. Start on the form,
  // not on the card list, so one password brings it back.
  const expired = accounts.find((account) => account.id === activeId && !account.token)
    || accounts.find((account) => !account.token);
  let mode = accounts.length && !(expired && navigator.onLine) ? 'unlock' : 'signin';
  let pending = { email: '', name: '', password: '', purpose: 'signup_verify' };
  let forgotEmail = '';
  let googleProfile = null;
  let resendUntil = 0;
  let resendTimer = 0;

  root.className = 'view view-auth';
  document.body.classList.add('is-auth');

  root.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-brand">
        <img class="auth-logo" src="/icons/logo-128.png" width="56" height="56" alt="" aria-hidden="true" />
        <h1 class="auth-title">WalletPlanner</h1>
        <p class="auth-sub">${t('auth.sub')}</p>
      </div>

      <div class="card auth-card">
        <div class="segmented auth-tabs" role="tablist" aria-label="${t('auth.tabsAria')}">
          <button class="segment" type="button" role="tab" data-mode="signin">${t('auth.signIn')}</button>
          <button class="segment" type="button" role="tab" data-mode="signup">${t('auth.createAccount')}</button>
        </div>

        <p class="auth-note" data-auth-note hidden></p>

        <!-- Sign in / create account -->
        <section data-panel="form">
          <div class="auth-linked" data-google-linked hidden>
            <span class="auth-linked-dot" aria-hidden="true"></span>
            <span>${t('auth.connectedGoogle')}</span>
            <button class="auth-link" type="button" data-google-clear>${t('auth.useAnotherEmail')}</button>
          </div>

          <form id="auth-form" novalidate>
            <div class="field" data-field="name">
              <label class="label" for="auth-name">${t('auth.name')}</label>
              <input class="input" id="auth-name" name="name" type="text" autocomplete="name" placeholder="${t('auth.yourName')}" />
            </div>
            <div class="field">
              <label class="label" for="auth-email">${t('auth.email')}</label>
              <input class="input" id="auth-email" name="email" type="email" autocomplete="email" inputmode="email" placeholder="${t('auth.emailPlaceholder')}" required />
            </div>
            <div class="field">
              <label class="label" for="auth-password">${t('auth.password')}</label>
              <input class="input" id="auth-password" name="password" type="password" autocomplete="current-password" placeholder="${t('auth.passwordPlaceholder')}" required minlength="8" />
              <p class="field-hint" data-password-hint>${t('auth.passwordHintShort')}</p>
            </div>
            <p class="auth-error" id="auth-error" role="alert" hidden></p>
            <button class="btn primary lg block" type="submit" data-submit>${t('auth.signIn')}</button>
            <button class="auth-link auth-link-center" type="button" data-forgot>${t('auth.forgotLink')}</button>
          </form>

          <p class="auth-or" data-google-or hidden><span>${t('auth.or')}</span></p>
          <div class="auth-google-slot" data-google-slot hidden></div>
        </section>

        <!-- Email code -->
        <section data-panel="otp" hidden>
          <h2 class="auth-step-title">${t('auth.otpTitle')}</h2>
          <p class="auth-step-sub">${t('auth.otpSub').replace('{email}', '<strong data-otp-email></strong>')}</p>
          <div class="otp-grid" data-otp-grid role="group" aria-label="${t('auth.otpGridAria')}">
            ${[0, 1, 2, 3, 4, 5].map((index) => `
              <input class="otp-box" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="1"
                     aria-label="${t('auth.digitAria', { n: index + 1 })}" data-otp-input="${index}" />`).join('')}
          </div>
          <p class="auth-error" id="otp-error" role="alert" hidden></p>
          <p class="auth-dev" data-otp-dev hidden>${t('auth.otpDev')}</p>
          <button class="btn primary lg block" type="button" data-otp-submit>${t('auth.verifyCode')}</button>
          <div class="auth-otp-links">
            <button class="auth-link" type="button" data-resend>${t('auth.sendNewCode')}</button>
            <span class="auth-dot" aria-hidden="true">·</span>
            <button class="auth-link" type="button" data-change-email>${t('auth.changeEmail')}</button>
          </div>
          <p class="auth-help">${t('auth.noCodeHelp').replace('{link}', `<a data-support href="mailto:istiaq.dev@gmail.com">${t('auth.support')}</a>`)}</p>
        </section>

        <!-- Forgot password -->
        <section data-panel="forgot" hidden>
          <h2 class="auth-step-title">${t('auth.resetTitle')}</h2>
          <form id="forgot-form" novalidate>
            <div data-forgot-step="ask">
              <p class="auth-step-sub">${t('auth.resetSub')}</p>
              <div class="field">
                <label class="label" for="forgot-email">${t('auth.email')}</label>
                <input class="input" id="forgot-email" type="email" inputmode="email" autocomplete="email" placeholder="${t('auth.emailPlaceholder')}" required />
              </div>
              <p class="auth-error" id="forgot-error" role="alert" hidden></p>
              <button class="btn primary lg block" type="submit" data-forgot-send>${t('auth.sendCode')}</button>
            </div>
            <div data-forgot-step="reset" hidden>
              <p class="auth-step-sub">${t('auth.codeSentTo').replace('{email}', '<strong data-forgot-to></strong>')}</p>
              <div class="otp-grid" data-forgot-grid role="group" aria-label="${t('auth.otpGridAria')}">
                ${[0, 1, 2, 3, 4, 5].map((index) => `
                  <input class="otp-box" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="1"
                         aria-label="${t('auth.digitAria', { n: index + 1 })}" data-forgot-input="${index}" />`).join('')}
              </div>
              <div class="field">
                <label class="label" for="forgot-password">${t('auth.newPassword')}</label>
                <input class="input" id="forgot-password" type="password" autocomplete="new-password" placeholder="${t('auth.passwordPlaceholder')}" minlength="8" required />
              </div>
              <p class="auth-error" id="forgot-reset-error" role="alert" hidden></p>
              <button class="btn primary lg block" type="submit" data-forgot-reset>${t('auth.saveNewPassword')}</button>
              <button class="auth-link auth-link-center" type="button" data-forgot-again>${t('auth.sendNewCode')}</button>
            </div>
          </form>
          <button class="auth-link auth-link-center" type="button" data-forgot-back>${t('auth.backToSignIn')}</button>
        </section>

        <div class="auth-accounts" data-accounts hidden>
          <p class="auth-divider"><span>${t('auth.savedOnDevice')}</span></p>
          <div data-account-list></div>
        </div>
      </div>

      <p class="auth-foot">${t('auth.offlineNote')} <a href="/info">${t('auth.howItWorks')}</a> · <a href="/info" target="_blank" rel="noopener">${t('auth.aboutInstall')}</a> · <a href="/privacy" target="_blank" rel="noopener">${t('auth.privacy')}</a> · <a href="/terms" target="_blank" rel="noopener">${t('auth.terms')}</a></p>
    </div>`;

  const $ = (selector) => root.querySelector(selector);
  const form = $('#auth-form');
  const error = $('#auth-error');
  const submit = $('[data-submit]');
  const nameField = $('[data-field="name"]');
  const accountBox = $('[data-accounts]');
  const accountList = $('[data-account-list]');
  const tabs = [...root.querySelectorAll('[data-mode]')];
  const googleSlots = [...root.querySelectorAll('[data-google-slot]')];
  const googleOr = $('[data-google-or]');
  const googleLinked = $('[data-google-linked]');
  const otpInputs = [...root.querySelectorAll('[data-otp-input]')];
  const forgotInputs = [...root.querySelectorAll('[data-forgot-input]')];
  const otpError = $('#otp-error');
  const supportLink = $('[data-support]');

  const panels = {
    form: $('[data-panel="form"]'),
    otp: $('[data-panel="otp"]'),
    forgot: $('[data-panel="forgot"]'),
  };

  const showError = (node, message) => {
    node.textContent = message;
    node.hidden = false;
  };

  const hideErrors = () => {
    [error, otpError, $('#forgot-error'), $('#forgot-reset-error')].forEach((node) => { node.hidden = true; });
  };

  // A short line that explains why the form is open (for example an ended session).
  const authNote = $('[data-auth-note]');
  const setNote = (message) => {
    authNote.textContent = message || '';
    authNote.hidden = !message;
  };

  /* ------------------------------ code boxes ------------------------------ */

  const boxesValue = (boxes) => boxes.map((box) => box.value.replace(/\D/g, '')).join('');
  const clearBoxes = (boxes) => boxes.forEach((box) => { box.value = ''; });

  function wireBoxes(boxes, { onComplete } = {}) {
    boxes.forEach((box, index) => {
      box.addEventListener('input', () => {
        box.value = box.value.replace(/\D/g, '').slice(-1);
        if (box.value && index < boxes.length - 1) boxes[index + 1].focus();
        if (boxesValue(boxes).length === 6 && onComplete) onComplete();
      });
      box.addEventListener('keydown', (event) => {
        if (event.key === 'Backspace' && !box.value && index > 0) {
          boxes[index - 1].focus();
          boxes[index - 1].value = '';
          event.preventDefault();
        }
        if (event.key === 'ArrowLeft' && index > 0) boxes[index - 1].focus();
        if (event.key === 'ArrowRight' && index < boxes.length - 1) boxes[index + 1].focus();
      });
      box.addEventListener('paste', (event) => {
        const text = (event.clipboardData?.getData('text') || '').replace(/\D/g, '').slice(0, 6);
        if (!text) return;
        event.preventDefault();
        boxes.forEach((target, slot) => { target.value = text[slot] || ''; });
        const next = Math.min(text.length, boxes.length - 1);
        boxes[next].focus();
        if (text.length === 6 && onComplete) onComplete();
      });
    });
  }

  wireBoxes(otpInputs, { onComplete: () => submitOtp() });
  wireBoxes(forgotInputs, { onComplete: () => resetPassword() });

  /* ------------------------------- resend timer --------------------------- */

  const paintResend = () => {
    const resend = $('[data-resend]');
    const left = Math.max(0, Math.ceil((resendUntil - Date.now()) / 1000));
    resend.disabled = left > 0;
    resend.textContent = left > 0 ? t('auth.sendNewCodeCountdown', { seconds: left }) : t('auth.sendNewCode');
    if (left === 0 && resendTimer) {
      clearInterval(resendTimer);
      resendTimer = 0;
    }
  };

  const startResend = (seconds) => {
    resendUntil = Date.now() + Math.max(0, Number(seconds) || 60) * 1000;
    if (!resendTimer) resendTimer = setInterval(paintResend, 1000);
    paintResend();
  };

  /* --------------------------------- panels ------------------------------- */

  const paintPanels = () => {
    Object.entries(panels).forEach(([key, node]) => { node.hidden = key !== mode; });
    const isForm = mode === 'signin' || mode === 'signup' || mode === 'unlock';
    panels.form.hidden = !isForm;
    $('.auth-tabs').hidden = !isForm;
    tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.mode === mode));
    if (isForm) {
      form.hidden = mode === 'unlock';
      accountBox.hidden = !getDeviceAccounts().length;
      nameField.hidden = mode !== 'signup';
      submit.textContent = mode === 'signup' ? t('auth.createAccount') : t('auth.signIn');
      $('#auth-password').setAttribute('autocomplete', mode === 'signup' ? 'new-password' : 'current-password');
      $('[data-password-hint]').textContent = mode === 'signup'
        ? t('auth.passwordHintSignup')
        : t('auth.passwordHintSignin');
      $('[data-forgot]').hidden = mode !== 'signin';
      paintAccounts();
    } else {
      accountBox.hidden = true;
    }
    hideErrors();
  };

  const paintAccounts = () => {
    const saved = getDeviceAccounts();
    if (!saved.length) {
      accountList.innerHTML = '';
      return;
    }
    accountList.innerHTML = saved.map((account) => {
      const photo = /^https:\/\//.test(account.avatar || '') ? account.avatar : '';
      const letter = escapeHtml((account.name || account.email || '?').trim().charAt(0).toUpperCase());
      const avatar = photo
        ? `<img class="auth-account-avatar auth-account-photo" src="${escapeHtml(photo)}" alt="" referrerpolicy="no-referrer" />`
        : `<span class="auth-account-avatar" aria-hidden="true">${letter}</span>`;
      return `
      <button class="auth-account pressable" type="button" data-account="${escapeHtml(account.id)}">
        <span class="profile-avatar-wrap">${avatar}${presenceDot(isAccountActive(account), t('common.activeNow'), t('common.offline'), account.id)}</span>
        <span class="auth-account-text">
          <span class="auth-account-name">${escapeHtml(account.name || account.email)}</span>
          <span class="auth-account-mail">${escapeHtml(account.email || '')}</span>
        </span>
        <span class="auth-account-go" aria-hidden="true">${icon('arrowRight', 18)}</span>
      </button>`;
    }).join('');
  };

  const goTo = (next) => {
    mode = next;
    paintPanels();
  };

  const showOtp = (challenge, { password = '', name = '', email = '' } = {}) => {
    pending = {
      email: challenge.email || email,
      name: challenge.name || name,
      password,
      purpose: challenge.purpose || 'signup_verify',
    };
    $('[data-otp-email]').textContent = pending.email;
    $('[data-otp-dev]').hidden = !challenge.dev_fallback;
    clearBoxes(otpInputs);
    goTo('otp');
    startResend(challenge.retry_after);
    otpInputs[0].focus();
  };

  /* ------------------------------- Google UI ------------------------------ */

  const setGoogleVisible = (visible) => {
    googleSlots.forEach((node) => { node.hidden = !visible; });
    googleOr.hidden = !visible;
    if (!visible) return;
    googleOr.hidden = googleLinked.hidden === false;
  };

  const paintGoogle = (config) => {
    const clientId = String(config.google_client_id || '');
    if (!clientId || googleProfile) return setGoogleVisible(false);
    // The native Android and iOS apps inject a Google Sign-In bridge. The
    // Google web popup does not work inside a WebView, so use the native sheet.
    const nativeAuth = window.WalletPlannerAuth;
    if (nativeAuth?.available && typeof nativeAuth.signIn === 'function') {
      setGoogleVisible(true);
      googleSlots.forEach((slot) => {
        slot.innerHTML = `<button class="auth-google-native pressable" type="button" data-google-native>
          <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
          <span>${escapeHtml(t('auth.continueGoogle'))}</span>
        </button>`;
        slot.querySelector('[data-google-native]')?.addEventListener('click', nativeGoogleSignIn);
      });
      return;
    }
    // A short deadline: a blocked or slow Google script must not leave a gap
    // in the form. The message tells the user what to do instead.
    loadGoogleScript().then((ready) => {
      if (!ready) {
        googleSlots.forEach((slot) => {
          slot.innerHTML = `<p class="auth-google-failed">${escapeHtml(t('auth.googleDidNotLoad'))}</p>`;
        });
        setGoogleVisible(true);
        return;
      }
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: handleGoogleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      // Show the slot first: a hidden element has no width, and Google draws
      // its button to the width it is given.
      setGoogleVisible(true);
      googleSlots.forEach((slot) => {
        slot.innerHTML = '';
        window.google.accounts.id.renderButton(slot, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          text: 'continue_with',
          shape: 'pill',
          logo_alignment: 'left',
          // Match Google's label to the page language.
          locale: currentLanguage(),
          width: Math.max(200, Math.min(400, Math.round(slot.clientWidth) || 320)),
        });
      });
    });
  };

  async function nativeGoogleSignIn(event) {
    const button = event.currentTarget;
    hideErrors();
    button.disabled = true;
    try {
      const result = await window.WalletPlannerAuth.signIn();
      if (!result || result.error) {
        if (result?.error === 'cancelled') return;
        const detail = String(result?.message || '');
        console.warn('Google sign-in failed:', result?.error || 'unknown', detail);
        // Google Play services reports a missing Android OAuth client or SHA-1
        // as error 10 (or 12500). Show what to fix instead of a generic line.
        const needsSetup = result?.error === 'not_configured'
          || /ApiException:\s*(10|12500)\b|DEVELOPER_ERROR|Developer console|28444/.test(detail);
        if (needsSetup) showError(error, t('auth.googleNotConfigured'));
        else if (result?.error === 'network') showError(error, t('auth.googleNetwork'));
        else if (result?.error === 'no_token') showError(error, t('auth.googleNoToken'));
        else showError(error, t('auth.googleFailed'));
        return;
      }
      if (!result.credential) {
        showError(error, t('auth.googleNoToken'));
        return;
      }
      await handleGoogleCredential({ credential: result.credential });
    } catch {
      showError(error, t('auth.googleFailed'));
    } finally {
      button.disabled = false;
    }
  }

  async function handleGoogleCredential(response) {
    if (!response?.credential) return;
    hideErrors();
    try {
      const data = await api('/api/auth/google-preview', { credential: response.credential });
      if (data.action === 'prefill_signup') {
        googleProfile = { email: data.email, name: data.name, avatar_url: data.avatar_url };
        goTo('signup');
        $('#auth-email').value = data.email || '';
        $('#auth-email').setAttribute('readonly', 'readonly');
        $('#auth-name').value = data.name || '';
        googleLinked.hidden = false;
        setGoogleVisible(false);
        $('#auth-password').focus();
        return;
      }
      if (data.requires_otp) {
        showOtp(data, { email: data.email, name: data.name });
        return;
      }
      await commitSession(data, '');
      await afterSignIn();
    } catch (failure) {
      showError(error, failure.message || t('auth.googleFailed'));
    }
  }

  tabs.forEach((tab) => tab.addEventListener('click', () => {
    goTo(tab.dataset.mode);
  }));

  $('[data-google-clear]')?.addEventListener('click', () => {
    googleProfile = null;
    $('#auth-email').removeAttribute('readonly');
    $('#auth-email').value = '';
    $('#auth-name').value = '';
    googleLinked.hidden = true;
    api('/api/auth/config', null, { method: 'GET' }).then(paintGoogle).catch(() => setGoogleVisible(false));
  });

  $('[data-forgot]').addEventListener('click', () => {
    goTo('forgot');
    $('[data-forgot-step="ask"]').hidden = false;
    $('[data-forgot-step="reset"]').hidden = true;
    $('#forgot-email').value = $('#auth-email').value || '';
    $('#forgot-email').focus();
  });

  $('[data-forgot-back]').addEventListener('click', () => goTo('signin'));
  $('[data-forgot-again]').addEventListener('click', () => sendForgotCode(forgotEmail));

  $('[data-change-email]').addEventListener('click', () => {
    const target = pending.purpose === 'password_reset' ? 'forgot' : 'signup';
    goTo(target);
    if (target === 'signup') $('#auth-email').value = pending.email;
  });

  /* -------------------------------- actions ------------------------------- */

  async function submitOtp() {
    const code = boxesValue(otpInputs);
    if (code.length !== 6) return showError(otpError, t('auth.enterAllDigits'));
    hideErrors();
    const button = $('[data-otp-submit]');
    button.disabled = true;
    button.textContent = t('auth.checking');
    try {
      const data = await api('/api/auth/verify-otp', {
        email: pending.email,
        code,
        purpose: pending.purpose,
      });
      await commitSession(data, pending.password);
      await afterSignIn();
    } catch (failure) {
      showError(otpError, failure.message || t('auth.otpInvalid'));
      clearBoxes(otpInputs);
      otpInputs[0].focus();
    } finally {
      button.disabled = false;
      button.textContent = t('auth.verifyCode');
    }
  }

  $('[data-otp-submit]').addEventListener('click', () => submitOtp());

  $('[data-resend]').addEventListener('click', async () => {
    hideErrors();
    try {
      const data = await api('/api/auth/resend-otp', { email: pending.email, purpose: pending.purpose });
      $('[data-otp-dev]').hidden = !data.dev_fallback;
      startResend(data.retry_after);
      toast(t('auth.resendToast'));
    } catch (failure) {
      showError(otpError, failure.message || t('auth.resendFailed'));
      startResend(30);
    }
  });

  async function sendForgotCode(email) {
    const target = String(email || $('#forgot-email').value || '').trim().toLowerCase();
    if (!target) return showError($('#forgot-error'), t('auth.enterEmail'));
    forgotEmail = target;
    hideErrors();
    const button = $('[data-forgot-send]');
    button.disabled = true;
    button.textContent = t('auth.sending');
    try {
      await api('/api/auth/forgot-password', { email: target });
      $('[data-forgot-to]').textContent = target;
      $('[data-forgot-step="ask"]').hidden = true;
      $('[data-forgot-step="reset"]').hidden = false;
      clearBoxes(forgotInputs);
      forgotInputs[0].focus();
      toast(t('auth.forgotToast'));
    } catch (failure) {
      showError($('#forgot-error'), failure.message || t('auth.sendCodeFailed'));
    } finally {
      button.disabled = false;
      button.textContent = t('auth.sendCode');
    }
  }

  async function resetPassword() {
    const code = boxesValue(forgotInputs);
    const password = $('#forgot-password').value;
    if (code.length !== 6) return showError($('#forgot-reset-error'), t('auth.enterAllDigits'));
    if (password.length < 8) return showError($('#forgot-reset-error'), t('auth.minPassword'));
    hideErrors();
    const button = $('[data-forgot-reset]');
    button.disabled = true;
    button.textContent = t('auth.saving');
    try {
      const data = await api('/api/auth/reset-password', { email: forgotEmail, code, password });
      await commitSession(data, password);
      await afterSignIn();
    } catch (failure) {
      showError($('#forgot-reset-error'), failure.message || t('auth.otpInvalid'));
    } finally {
      button.disabled = false;
      button.textContent = t('auth.saveNewPassword');
    }
  }

  $('#forgot-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!$('[data-forgot-step="ask"]').hidden) return sendForgotCode();
    return resetPassword();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = $('#auth-email').value.trim().toLowerCase();
    const password = $('#auth-password').value;
    const name = $('#auth-name').value.trim();

    if (mode === 'signup') {
      if (name.length < 2) return showError(error, t('auth.enterName'));
      if (!email) return showError(error, t('auth.enterEmail'));
      if (password.length < 8) return showError(error, t('auth.minPassword'));
      pending.password = password;
    } else {
      if (!email || !password) return showError(error, t('auth.emailPasswordRequired'));
      if (password.length < 8) return showError(error, t('auth.minPassword'));
    }

    submit.disabled = true;
    submit.textContent = mode === 'signup' ? t('auth.creatingAccount') : t('auth.signingIn');
    error.hidden = true;
    setNote('');

    try {
      const payload = mode === 'signup'
        ? { name, email, password, avatar_url: googleProfile?.avatar_url || '' }
        : { email, password };
      const data = mode === 'signup'
        ? await api('/api/auth/signup', payload)
        : await api('/api/auth/login', payload);

      if (data.requires_otp) {
        showOtp(data, { password, name, email });
        return;
      }
      await commitSession(data, password);
      await afterSignIn();
    } catch (failure) {
      // Open a saved copy only when this device is truly offline with no server
      // answer. Wrong passwords and deleted accounts must never open locally.
      const offline = navigator.onLine === false && !failure?.status;
      const saved = getDeviceAccounts().find((entry) => (entry.email || '').toLowerCase() === email);
      if (mode === 'signin' && offline && saved && await checkPassword(saved, password)) {
        await useAccount(saved.id);
        toast(t('auth.offlineOpened'));
        await afterSignIn(saved);
        return;
      }
      // The server answered. If the account was removed after this screen
      // opened, drop it from the saved list now.
      if (failure?.status === 401 && navigator.onLine !== false) {
        await pruneSavedAccounts();
        paintPanels();
      }
      showError(error, failure.message || t('auth.couldNotSignIn'));
    } finally {
      submit.disabled = false;
      submit.textContent = mode === 'signup' ? t('auth.createAccount') : t('auth.signIn');
    }
  });

  root.querySelector('[data-account-list]').addEventListener('click', (event) => {
    const target = event.target.closest('[data-account]');
    if (!target) return;
    unlockSaved(target.dataset.account);
  });

  async function unlockSaved(id) {
    const account = getDeviceAccounts().find((entry) => entry.id === id);
    if (!account) return;
    if (account.token) {
      const state = await validateSavedAccount(account);
      if (state === 'deleted') {
        await removeDeviceAccount(id, { wipe: true });
        toast(t('auth.accountDeleted'), 'error');
        if (getDeviceAccounts().length) paintPanels();
        else goTo('signin');
        return;
      }
      if (state === 'expired') {
        updateDeviceAccount(id, { token: '' });
      } else {
        await useAccount(id);
        await afterSignIn(account);
        return;
      }
    }
    // No token: the server session ended, so the account needs a new one.
    // A password prints a new token; a Google account signs in with Google.
    await useAccount(id);
    goTo('signin');
    $('#auth-email').value = account.email || '';
    $('#auth-password').value = '';
    setNote(account.verifier
      ? t('auth.sessionEndedPassword')
      : t('auth.sessionEndedGoogle'));
    ($('#auth-password')).focus();
  }

  paintPanels();
  paintResend();

  if (expired && navigator.onLine) {
    $('#auth-email').value = expired.email || '';
    setNote(expired.verifier
      ? t('auth.sessionEndedPassword')
      : t('auth.sessionEndedGoogle'));
  }

  // Config drives the Google button; the screens work without it.
  api('/api/auth/config', null, { method: 'GET' })
    .then((config) => {
      if (config.support_email) {
        supportLink.href = `mailto:${config.support_email}`;
        supportLink.textContent = config.support_email;
      }
      paintGoogle(config);
    })
    .catch(() => { /* offline: email and password still work */ });
}

async function afterSignIn() {
  // A full reload is the cleanest way to reopen the right database.
  // Private pages send ?next=/admin so we can return there after sign-in.
  const next = new URLSearchParams(window.location.search).get('next') || '';
  const safe = next.startsWith('/') && !next.startsWith('//') ? next : '/';
  window.location.assign(safe);
}

/* ------------------------------- Topbar sheet ---------------------------- */

export async function openAccountSheet() {
  await pruneSavedAccounts();
  const accounts = getDeviceAccounts();
  const active = getActiveUserId();
  if (!active) {
    window.location.replace('/auth');
    return;
  }

  openSheet({
    title: t('auth.sheetTitle'),
    render: (close) => {
      const current = accounts.find((entry) => entry.id === active);
      return `
        <div class="sheet-head">
          <h2 class="sheet-title">${t('auth.sheetTitle')}</h2>
          <button class="icon-btn" type="button" data-act="close" aria-label="${t('common.close')}">${icon('close')}</button>
        </div>
        <div class="sheet-body sheet-body-tight">
        <div class="account-head">
          <span class="profile-avatar-wrap">
            ${/^https:\/\//.test(current?.avatar || '')
              ? `<img class="account-avatar account-avatar-photo" src="${escapeHtml(current.avatar)}" alt="" referrerpolicy="no-referrer">`
              : `<span class="account-avatar" aria-hidden="true">${escapeHtml(((current?.name || current?.email) || '?').trim().charAt(0).toUpperCase())}</span>`}
            ${presenceDot(isAccountActive(current), t('common.activeNow'), t('common.offline'), current?.id || '')}
          </span>
          <div>
            <p class="account-name">${escapeHtml(current?.name || t('auth.signedOut'))}</p>
            <p class="account-mail">${escapeHtml(current?.email || '')}${current?.role === 'admin' ? ` · ${t('auth.adminBadge')}` : ''}</p>
          </div>
        </div>

        ${accounts.length > 1 ? `
          <p class="sheet-label">${t('auth.switchAccount')}</p>
          ${accounts.filter((entry) => entry.id !== active).map((entry) => `
            <button class="row-btn pressable" type="button" data-switch="${escapeHtml(entry.id)}">
              <span class="row-btn-main"><strong>${escapeHtml(entry.name || entry.email)}</strong><small>${escapeHtml(entry.email || '')}</small></span>
              ${icon('arrowRight', 18)}
            </button>`).join('')}` : ''}

        <a class="row-btn pressable" href="/auth" data-add-account>
          <span class="row-btn-main"><strong>${t('auth.addAccount')}</strong><small>${t('auth.addAccountSub')}</small></span>
          ${icon('plus', 18)}
        </a>
        ${current?.role === 'admin' ? `
          <a class="row-btn pressable" href="/admin" data-full-reload>
            <span class="row-btn-main"><strong>${t('auth.adminConsole')}</strong><small>${t('auth.adminConsoleSub')}</small></span>
            ${icon('grid', 18)}
          </a>` : ''}

        <button class="row-btn pressable danger" type="button" data-signout>
          <span class="row-btn-main"><strong>${t('auth.signOut')}</strong><small>${t('auth.signOutSub')}</small></span>
        </button>
        </div>`;
    },
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]')?.addEventListener('click', () => close());
      sheet.querySelectorAll('[data-switch]').forEach((button) => {
        button.addEventListener('click', async () => {
          close();
          await useAccount(button.dataset.switch);
          window.location.reload();
        });
      });
      sheet.querySelector('[data-add-account]')?.addEventListener('click', () => close());
      sheet.querySelector('[data-signout]')?.addEventListener('click', async () => {
        close();
        await signOut();
        window.location.replace('/auth');
      });
    },
  });
}
