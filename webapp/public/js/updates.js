/**
 * Android/iOS in-app update check.
 *
 * The native shell exposes window.WalletPlannerUpdate with getVersion,
 * downloadAndInstall and openUrl. The web app asks GitHub for the latest
 * release, compares versions, then opens the update sheet.
 * Desktop browsers and the PWA skip all of this.
 */

import { APP_VERSION } from './version.js';
import { t } from './i18n.js';
import { escapeHtml, openSheet, toast } from './ui.js';

const GITHUB_REPO = 'Istiaq-Alam/WalletPlanner';
const RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const RELEASE_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`;

let checking = false;
let promptedVersion = '';
let autoTimer = null;

/** The native bridge object, or null outside the Android/iOS shells. */
export function nativeUpdateBridge() {
  const bridge = window.WalletPlannerUpdate;
  if (!bridge || bridge.available !== true) return null;
  const platform = String(bridge.platform || '').toLowerCase();
  if (platform !== 'android' && platform !== 'ios') return null;
  return bridge;
}

export function isNativeApp() {
  return Boolean(nativeUpdateBridge());
}

/** Compare dotted versions. Returns 1, 0 or -1. Build text after + is ignored. */
export function compareVersions(left, right) {
  const parse = (value) => {
    const raw = String(value || '').trim().replace(/^v/i, '').split('+')[0];
    const match = raw.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    return match
      ? [Number(match[1]) || 0, Number(match[2]) || 0, Number(match[3]) || 0]
      : [0, 0, 0];
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] > b[index]) return 1;
    if (a[index] < b[index]) return -1;
  }
  return 0;
}

async function installedVersion(bridge) {
  if (bridge && typeof bridge.getVersion === 'function') {
    try {
      const result = await bridge.getVersion();
      const value = typeof result === 'string' ? result : result && result.version;
      if (value) return String(value).trim();
    } catch (_) {
      // Fall back to the web version below.
    }
  }
  return APP_VERSION;
}

async function latestRelease() {
  const response = await fetch(RELEASE_API, {
    headers: { accept: 'application/vnd.github+json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`GitHub release check failed (${response.status})`);
  const data = await response.json();
  const tag = String(data && data.tag_name ? data.tag_name : '').trim();
  if (!tag) throw new Error('GitHub release has no tag');
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const apk = assets.find((asset) => (
    asset
    && typeof asset.name === 'string'
    && asset.name.toLowerCase().endsWith('.apk')
    && typeof asset.browser_download_url === 'string'
  ));
  return {
    version: tag.replace(/^v/i, ''),
    tag,
    htmlUrl: typeof data.html_url === 'string' && data.html_url ? data.html_url : RELEASE_PAGE,
    apkUrl: apk ? apk.browser_download_url : '',
  };
}

/** Ask GitHub for the latest release and compare it with the installed app. */
export async function checkForUpdate() {
  const bridge = nativeUpdateBridge();
  if (!bridge) return { available: false, native: false };
  const [current, latest] = await Promise.all([installedVersion(bridge), latestRelease()]);
  return {
    native: true,
    platform: bridge.platform,
    current,
    latest,
    available: compareVersions(latest.version, current) > 0,
  };
}

async function performUpdate(info, button, close) {
  const bridge = nativeUpdateBridge();
  if (!bridge) {
    window.open(info.latest.htmlUrl, '_blank', 'noopener');
    close();
    return;
  }
  const canInstallApk = bridge.platform === 'android'
    && Boolean(info.latest.apkUrl)
    && typeof bridge.downloadAndInstall === 'function';

  if (canInstallApk) {
    if (button) button.disabled = true;
    let result = null;
    try {
      result = await bridge.downloadAndInstall(info.latest.apkUrl);
    } catch (_) {
      result = { error: 'failed' };
    }
    if (button) button.disabled = false;
    if (result && result.ok) {
      close();
      toast(t('updates.downloading'));
      return;
    }
    if (result && result.error === 'permission') {
      close();
      toast(t('updates.allowInstall'), 'error');
      return;
    }
    toast(t('updates.updateFailed'), 'error');
    return;
  }

  // iOS cannot install an APK. Open the latest release page instead.
  if (button) button.disabled = true;
  let opened = false;
  try {
    if (typeof bridge.openUrl === 'function') {
      const result = await bridge.openUrl(info.latest.htmlUrl);
      opened = Boolean(result && result.ok && !result.error);
    }
  } catch (_) {
    opened = false;
  }
  if (button) button.disabled = false;
  if (!opened) window.open(info.latest.htmlUrl, '_blank', 'noopener');
  close();
  toast(t('updates.opening'));
}

function showUpdateSheet(info) {
  const canInstallApk = info.platform === 'android' && Boolean(info.latest.apkUrl);
  openSheet({
    title: t('updates.modalTitle'),
    className: 'is-confirm update-sheet',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(t('updates.modalTitle'))}</h2></div>
      <div class="sheet-body update-body">
        <p class="sheet-message">${escapeHtml(t('updates.modalBody', {
          version: info.latest.version,
          current: info.current,
        }))}</p>
        <p class="sheet-hint">${escapeHtml(t(canInstallApk ? 'updates.modalAndroid' : 'updates.modalIos'))}</p>
        <div class="sheet-actions">
          <button class="btn" type="button" data-update-later>${escapeHtml(t('updates.later'))}</button>
          <button class="btn primary" type="button" data-update-now>${escapeHtml(t('updates.updateNow'))}</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-update-later]')?.addEventListener('click', close);
      const nowButton = sheet.querySelector('[data-update-now]');
      nowButton?.addEventListener('click', async () => {
        if (nowButton.disabled) return;
        await performUpdate(info, nowButton, close);
      });
    },
  });
}

/**
 * Run one update check. Manual checks show a toast for "up to date" or error;
 * automatic checks stay silent unless a newer release exists.
 */
export async function runUpdateCheck({ manual = false, button = null } = {}) {
  if (checking || !isNativeApp()) return;
  checking = true;
  const status = button ? button.querySelector('[data-update-status]') : null;
  const originalStatus = status ? status.textContent : '';
  let upToDate = false;
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    if (status) status.textContent = t('updates.checking');
  }
  try {
    const info = await checkForUpdate();
    if (!info.available) {
      if (manual) {
        upToDate = true;
        if (status) status.textContent = t('updates.upToDate');
        toast(t('updates.upToDate'));
      }
      return;
    }
    if (!manual && promptedVersion === info.latest.version) return;
    promptedVersion = info.latest.version;
    showUpdateSheet(info);
  } catch (_) {
    if (manual) toast(t('updates.checkFailed'), 'error');
  } finally {
    checking = false;
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (status && !upToDate) status.textContent = originalStatus;
    }
  }
}

/**
 * Open the update flow from a push notification. On Android it shows the
 * update sheet so the user can install the new APK. Other devices open the
 * latest release page.
 */
export async function openUpdateFromNotification() {
  const bridge = nativeUpdateBridge();
  if (!bridge) {
    window.open(RELEASE_PAGE, '_blank', 'noopener');
    return;
  }
  try {
    const info = await checkForUpdate();
    if (!info.available) {
      toast(t('updates.upToDate'));
      return;
    }
    promptedVersion = info.latest.version;
    showUpdateSheet(info);
  } catch (_) {
    toast(t('updates.checkFailed'), 'error');
  }
}

/** Check when the app opens and when it comes back from the background. */
export function initAutoUpdateCheck() {
  if (!isNativeApp()) return;
  autoTimer = setTimeout(() => {
    if (document.visibilityState !== 'hidden') runUpdateCheck();
  }, 800);
  window.addEventListener('wp:app-resumed', () => {
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = setTimeout(() => {
      if (document.visibilityState !== 'hidden') runUpdateCheck();
    }, 400);
  });
}
