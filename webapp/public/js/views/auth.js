/**
 * Sign in, sign up and account switching.
 *
 * A session token comes from `/api/auth/*`. The token and a local PBKDF2
 * verifier are stored in the device vault (`wp_accounts`), so a known account
 * can be reopened with its password while offline.
 */

import { apiBase } from '../api.js';
import {
  getDeviceAccounts,
  saveDeviceAccount,
  updateDeviceAccount,
  removeDeviceAccount,
  getActiveUserId,
  setActiveUser,
  clearActiveUser,
} from '../db-offline.js';
import { toast, openSheet, icon, escapeHtml } from '../ui.js';

const ITERATIONS = 100000;
const enc = new TextEncoder();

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

async function api(path, payload) {
  const response = await fetch(`${apiBase()}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let data = null;
  try {
    data = await response.json();
  } catch { /* empty body */ }
  if (!response.ok) {
    throw new Error(data?.error?.message || `Request failed (${response.status})`);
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
    token,
    salt: saltHex,
    verifier,
  });
  await setActiveUser(user.id);
}

export async function signOut({ wipe = false } = {}) {
  const id = getActiveUserId();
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

export async function render(root) {
  const accounts = getDeviceAccounts();
  let mode = accounts.length ? 'unlock' : 'signup';

  root.className = 'view view-auth';
  document.body.classList.add('is-auth');

  root.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-brand">
        <img class="auth-logo" src="/icons/logo-128.png" width="56" height="56" alt="" aria-hidden="true" />
        <h1 class="auth-title">WalletPlanner</h1>
        <p class="auth-sub">Your ledger, only yours. Sign in to open it on this device.</p>
      </div>

      <div class="card auth-card">
        <div class="segmented auth-tabs" role="tablist" aria-label="Sign in or create an account">
          <button class="segment ${mode === 'signup' ? 'active' : ''}" type="button" role="tab" data-mode="signup">Create account</button>
          <button class="segment ${mode === 'signin' ? 'active' : ''}" type="button" role="tab" data-mode="signin">Sign in</button>
        </div>

        <form id="auth-form" novalidate>
          <div class="field" data-field="name">
            <label class="label" for="auth-name">Name</label>
            <input class="input" id="auth-name" name="name" type="text" autocomplete="name" placeholder="Your name" />
          </div>
          <div class="field">
            <label class="label" for="auth-email">Email</label>
            <input class="input" id="auth-email" name="email" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" required />
          </div>
          <div class="field">
            <label class="label" for="auth-password">Password</label>
            <input class="input" id="auth-password" name="password" type="password" autocomplete="current-password" placeholder="At least 8 characters" required minlength="8" />
            <p class="field-hint">8 characters or more. Your device keeps a local check so you can open it offline.</p>
          </div>
          <p class="auth-error" id="auth-error" role="alert" hidden></p>
          <button class="btn primary lg block" type="submit" data-submit>Sign in</button>
        </form>

        <div class="auth-accounts" data-accounts hidden>
          <p class="auth-divider"><span>Saved on this device</span></p>
          <div data-account-list></div>
        </div>
      </div>

      <p class="auth-foot">Offline entries stay on this device until you sync. <a href="/help">How it works</a></p>
    </div>`;

  const form = root.querySelector('#auth-form');
  const error = root.querySelector('#auth-error');
  const submit = root.querySelector('[data-submit]');
  const nameField = root.querySelector('[data-field="name"]');
  const accountBox = root.querySelector('[data-accounts]');
  const accountList = root.querySelector('[data-account-list]');
  const tabs = [...root.querySelectorAll('[data-mode]')];

  const paintMode = () => {
    tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.mode === mode));
    nameField.hidden = mode !== 'signup';
    submit.textContent = mode === 'signup' ? 'Create account' : 'Sign in';
    root.querySelector('#auth-password').setAttribute('autocomplete', mode === 'signup' ? 'new-password' : 'current-password');
    error.hidden = true;
    if (mode === 'unlock') {
      form.hidden = true;
      accountBox.hidden = false;
      paintAccounts();
    } else {
      form.hidden = false;
      accountBox.hidden = !getDeviceAccounts().length;
      paintAccounts();
    }
  };

  const paintAccounts = () => {
    const saved = getDeviceAccounts();
    if (!saved.length) {
      accountList.innerHTML = '';
      return;
    }
    accountList.innerHTML = saved.map((account) => `
      <button class="auth-account pressable" type="button" data-account="${escapeHtml(account.id)}">
        <span class="auth-account-avatar" aria-hidden="true">${escapeHtml((account.name || account.email || '?').trim().charAt(0).toUpperCase())}</span>
        <span class="auth-account-text">
          <span class="auth-account-name">${escapeHtml(account.name || account.email)}</span>
          <span class="auth-account-mail">${escapeHtml(account.email || '')}</span>
        </span>
        <span class="auth-account-go" aria-hidden="true">${icon('arrowRight', 18)}</span>
      </button>`).join('');
  };

  const showError = (message) => {
    error.textContent = message;
    error.hidden = false;
  };

  tabs.forEach((tab) => tab.addEventListener('click', () => {
    mode = tab.dataset.mode;
    paintMode();
  }));

  root.querySelector('[data-account-list]').addEventListener('click', (event) => {
    const target = event.target.closest('[data-account]');
    if (!target) return;
    unlockSaved(target.dataset.account);
  });

  async function unlockSaved(id) {
    const account = getDeviceAccounts().find((entry) => entry.id === id);
    if (!account) return;
    if (!account.token && !account.verifier) {
      showError('Sign in with your password to open this account again.');
      mode = 'signin';
      paintMode();
      root.querySelector('#auth-email').value = account.email || '';
      return;
    }
    await useAccount(id);
    await afterSignIn(account);
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = root.querySelector('#auth-email').value.trim().toLowerCase();
    const password = root.querySelector('#auth-password').value;
    const name = root.querySelector('#auth-name').value.trim();

    if (!email || !password) return showError('Email and password are required.');
    if (mode === 'signup' && password.length < 8) return showError('Use at least 8 characters.');
    if (password.length < 8) return showError('Use at least 8 characters.');

    submit.disabled = true;
    submit.textContent = mode === 'signup' ? 'Creating account…' : 'Signing in…';
    error.hidden = true;

    try {
      const data = mode === 'signup'
        ? await api('/api/auth/signup', { email, password, name })
        : await api('/api/auth/login', { email, password });
      await commitSession(data, password);
      await afterSignIn(data.user);
    } catch (failure) {
      // Offline with a known account: check the local verifier instead.
      const saved = getDeviceAccounts().find((entry) => (entry.email || '').toLowerCase() === email);
      if (saved && await checkPassword(saved, password)) {
        await useAccount(saved.id);
        toast('Offline. Opened your saved copy.');
        await afterSignIn(saved);
        return;
      }
      showError(failure.message || 'Could not sign in.');
    } finally {
      submit.disabled = false;
      submit.textContent = mode === 'signup' ? 'Create account' : 'Sign in';
    }
  });

  paintMode();
}

async function afterSignIn() {
  // A full reload is the cleanest way to reopen the right database.
  // Private pages send ?next=/admin so we can return there after sign-in.
  const next = new URLSearchParams(window.location.search).get('next') || '';
  const safe = next.startsWith('/') && !next.startsWith('//') ? next : '/';
  window.location.assign(safe);
}

/* ------------------------------- Topbar sheet ---------------------------- */

export function openAccountSheet() {
  const accounts = getDeviceAccounts();
  const active = getActiveUserId();

  openSheet({
    title: 'Your account',
    render: (close) => {
      const current = accounts.find((entry) => entry.id === active);
      return `
        <div class="account-head">
          <span class="account-avatar" aria-hidden="true">${escapeHtml(((current?.name || current?.email) || '?').trim().charAt(0).toUpperCase())}</span>
          <div>
            <p class="account-name">${escapeHtml(current?.name || 'Signed out')}</p>
            <p class="account-mail">${escapeHtml(current?.email || '')}${current?.role === 'admin' ? ' · Admin' : ''}</p>
          </div>
        </div>

        ${accounts.length > 1 ? `
          <p class="sheet-label">Switch account</p>
          ${accounts.filter((entry) => entry.id !== active).map((entry) => `
            <button class="row-btn pressable" type="button" data-switch="${escapeHtml(entry.id)}">
              <span class="row-btn-main"><strong>${escapeHtml(entry.name || entry.email)}</strong><small>${escapeHtml(entry.email || '')}</small></span>
              ${icon('arrowRight', 18)}
            </button>`).join('')}` : ''}

        <a class="row-btn pressable" href="/auth" data-add-account>
          <span class="row-btn-main"><strong>Add another account</strong><small>Separate ledger, same device</small></span>
          ${icon('plus', 18)}
        </a>
        ${current?.role === 'admin' ? `
          <a class="row-btn pressable" href="/admin" data-full-reload>
            <span class="row-btn-main"><strong>Admin console</strong><small>Users, roles and usage</small></span>
            ${icon('grid', 18)}
          </a>` : ''}

        <button class="row-btn pressable danger" type="button" data-signout>
          <span class="row-btn-main"><strong>Sign out</strong><small>Entry data stays on this device</small></span>
        </button>`;
    },
    mount: (sheet, close) => {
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
