/**
 * /privacy and /terms — shared language, theme and header behaviour.
 * Uses the same localStorage keys as /info so the choice travels between pages.
 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let lang = localStorage.getItem('wp_info_lang') === 'bn' ? 'bn' : 'en';

function applyLanguage() {
  document.documentElement.lang = lang;
  document.documentElement.dataset.lang = lang;
  for (const node of $$('[data-bn]')) {
    if (!node.dataset.en) node.dataset.en = node.textContent;
    node.textContent = lang === 'bn' ? node.dataset.bn : node.dataset.en;
  }
}

const savedTheme = localStorage.getItem('wp_info_theme');
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)');
let theme = savedTheme === 'dark' || savedTheme === 'light'
  ? savedTheme
  : (prefersDark.matches ? 'dark' : 'light');

function applyTheme() {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0F1412' : '#F6F8F7');
}

const top = $('#site-top');
const onScroll = () => top?.classList.toggle('scrolled', window.scrollY > 8);

$('#theme-toggle')?.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('wp_info_theme', theme);
  applyTheme();
});

$('#lang-toggle')?.addEventListener('click', () => {
  lang = lang === 'bn' ? 'en' : 'bn';
  localStorage.setItem('wp_info_lang', lang);
  applyLanguage();
});

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (!localStorage.getItem('wp_info_theme')) {
    theme = prefersDark.matches ? 'dark' : 'light';
    applyTheme();
  }
});

window.addEventListener('scroll', onScroll, { passive: true });
window.addEventListener('beforeprint', () => {
  for (const details of $$('details')) details.open = true;
});

applyTheme();
applyLanguage();
onScroll();
if ('serviceWorker' in navigator) navigator.serviceWorker.ready.catch(() => {});
