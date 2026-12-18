/**
 * Interface language: registry, translation lookup and digit helpers.
 * To add a language: add a locale file in js/locales/ and one entry in
 * SUPPORTED_LANGUAGES. The language is stored per device in wp_settings.lang.
 */

import { getSettings, saveSettings, DEFAULT_CATEGORIES } from './db-offline.js';
import en from './locales/en.js';
import bn from './locales/bn.js';

export const SUPPORTED_LANGUAGES = [
  { code: 'en', name: 'English', nativeName: 'English', dir: 'ltr', numberLocale: 'en-US' },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা', dir: 'ltr', numberLocale: 'bn-BD' },
];

const DICTIONARIES = { en, bn };
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

export function currentLanguage() {
  const code = getSettings().lang;
  return SUPPORTED_LANGUAGES.some((item) => item.code === code) ? code : 'en';
}

export function languageMeta(code = currentLanguage()) {
  return SUPPORTED_LANGUAGES.find((item) => item.code === code) || SUPPORTED_LANGUAGES[0];
}

function lookup(dictionary, key) {
  return key.split('.').reduce(
    (node, part) => (node && typeof node === 'object' ? node[part] : undefined),
    dictionary,
  );
}

/** Translate a dot-separated key. Falls back to English, then to the key itself. */
export function t(key, params = {}) {
  const lang = currentLanguage();
  let text = lookup(DICTIONARIES[lang], key);
  if (typeof text !== 'string') text = lookup(en, key);
  if (typeof text !== 'string') return key;
  return text.replace(/\{(\w+)\}/g, (match, name) => (
    name in params ? localizeDigits(String(params[name])) : match
  ));
}

/** ASCII digits 0-9 -> Bengali digits when the language is Bengali. */
export function localizeDigits(value) {
  const text = String(value ?? '');
  if (currentLanguage() !== 'bn') return text;
  return text.replace(/[0-9]/g, (digit) => BN_DIGITS[Number(digit)]);
}

/** Bengali digits -> ASCII 0-9, so typed Bangla numbers parse correctly. */
export function normalizeDigits(input) {
  return String(input ?? '').replace(/[০-৯]/g, (digit) => String(BN_DIGITS.indexOf(digit)));
}

/** Locale used for number formatting. Bengali uses bn-BD; English keeps the fallback. */
export function numberLocale(fallback) {
  return currentLanguage() === 'bn' ? languageMeta('bn').numberLocale : fallback;
}

/** Locale used for dates and month names. Same rule as numberLocale. */
export function dateLocale(fallback) {
  return currentLanguage() === 'bn' ? languageMeta('bn').numberLocale : fallback;
}

/** Built-in category names follow the language. Renamed categories keep the user's name. */
export function translateCategoryName(category) {
  if (!category) return '';
  const seeded = DEFAULT_CATEGORIES.find(([id]) => id === category.id);
  if (seeded && category.name === seeded[1]) return t(`categoryNames.${category.id}`);
  return category.name;
}

/** Default wallet names (cash or a type name) follow the language. Renamed wallets keep the user's name. */
export function translateWalletName(wallet) {
  if (!wallet) return '';
  const isDefault = wallet.id === 'wal_cash' || /^wal_.+_cash$/.test(wallet.id);
  if (isDefault && wallet.name === 'Cash') return t('wallets.cash');
  const typeLabel = (code) => lookup(DICTIONARIES[code], `walletTypes.${wallet.type}`);
  const typeLabels = Object.keys(DICTIONARIES).map(typeLabel).filter(Boolean);
  if (wallet.name && typeLabels.includes(wallet.name)) return t(`walletTypes.${wallet.type}`);
  return wallet.name;
}

/** Fill every element that carries a data-i18n attribute. */
export function applyTranslations(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAria));
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  });
}

/** Save the language, update the page and tell the app to re-render. */
export function setLanguage(code) {
  const meta = SUPPORTED_LANGUAGES.find((item) => item.code === code);
  if (!meta) return false;
  saveSettings({ lang: meta.code });
  document.documentElement.lang = meta.code;
  // The Bangla web font loads only when Bangla is selected; English has none.
  if (meta.code === 'bn' && !document.querySelector('link[data-hind-font]')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.hindFont = '1';
    link.href = 'https://fonts.googleapis.com/css2?family=Hind+Siliguri:wght@400;500;600;700&display=swap';
    document.head.appendChild(link);
  }
  document.documentElement.dir = meta.dir;
  applyTranslations(document);
  window.dispatchEvent(new CustomEvent('wp:lang-changed', { detail: { lang: meta.code } }));
  return true;
}
