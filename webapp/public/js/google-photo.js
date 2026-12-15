/*
 * Link the Google profile photo to the signed-in account.
 * Google's button returns an ID token; the server checks that its email
 * matches the account email before it copies the photo.
 */
import { request } from './api.js';
import { getActiveAccount, updateDeviceAccount } from './db-offline.js';
import { toast } from './ui.js';

const GIS_SRC = 'https://accounts.google.com/gsi/client?hl=en';
let gisPromise = null;

function loadGoogleScript() {
  if (window.google?.accounts?.id) return Promise.resolve(true);
  if (!gisPromise) {
    gisPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = GIS_SRC;
      script.async = true;
      script.onload = () => resolve(Boolean(window.google?.accounts?.id));
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
  }
  return gisPromise;
}

async function sendCredential(credential) {
  const { data } = await request('/api/auth/google-photo', { method: 'POST', body: { credential } });
  return data.user;
}

/**
 * Open Google's chooser. Resolves true when the photo is saved on this device.
 * The button is drawn in a hidden layer, so a click is needed to open it.
 */
export async function linkGooglePhoto(clientId) {
  const ready = await loadGoogleScript();
  if (!ready || !clientId) {
    toast('Google sign-in did not load. Check your connection.', 'error');
    return false;
  }
  return new Promise((resolve) => {
    window.google.accounts.id.initialize({
      client_id: clientId,
      auto_select: false,
      callback: async (response) => {
        try {
          const user = await sendCredential(response.credential);
          const account = getActiveAccount();
          if (account && user.avatar_url) updateDeviceAccount(account.id, { avatar: user.avatar_url });
          window.dispatchEvent(new CustomEvent('wp:profile-changed'));
          toast('Google photo linked.');
          resolve(true);
        } catch (failure) {
          toast(failure.message || 'Could not link the Google photo.', 'error');
          resolve(false);
        }
      },
    });
    window.google.accounts.id.prompt((notice) => {
      if (notice.isNotDisplayed() || notice.isSkippedMoment()) resolve(false);
    });
  });
}
