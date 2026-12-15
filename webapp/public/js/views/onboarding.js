/**
 * First-run welcome flow. Three slides, then straight into the app.
 * Copy follows the Task 2 wordings exactly for the slide titles.
 *
 * The shell is built once. Continue, Back and the dots only swap the slide
 * inside `.slides`, so the old card slides out and the new one slides in.
 */

import { escapeHtml, icon, CURRENCIES, currencyInfo, currencyName } from '../ui.js';
import { getSettings, saveSettings as savePrefs } from '../db-offline.js';
import { t, localizeDigits, currentLanguage, setLanguage } from '../i18n.js';

const SLIDES = [
  { title: 'onboarding.slide1Title', body: 'onboarding.slide1Body', art: artBalance },
  { title: 'onboarding.slide2Title', body: 'onboarding.slide2Body', art: artSafe },
  { title: 'onboarding.slide3Title', body: 'onboarding.slide3Body', art: artOffline },
];

const LANG_TABS = [
  { code: 'en', label: 'EN' },
  { code: 'bn', label: 'বাংলা' },
];

const OUT_MS = 170;
const IN_MS = 280;
const SHIFT = 26;
// Keep the current slide across a language change, which re-renders the view.
let savedIndex = 0;

export async function render(root) {
  let index = Math.min(savedIndex, SLIDES.length - 1);
  let busy = false;
  const settings = getSettings();
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  root.className = 'view view-onboarding';
  document.body.classList.add('is-onboarding');

  root.innerHTML = `
    <div class="onboard">
      <div class="onboard-top">
        <span class="brand"><img class="brand-logo" src="/icons/logo-128.png" width="28" height="28" alt="" aria-hidden="true" /><span class="brand-name">WalletPlanner</span></span>
        <div class="onboard-top-right">
          <div class="segmented onboard-lang" role="group" aria-label="${t('onboarding.languageAria')}">
            ${LANG_TABS.map((tab) => `<button type="button" data-lang="${tab.code}" aria-pressed="${currentLanguage() === tab.code}">${tab.label}</button>`).join('')}
          </div>
          <button class="onboard-skip" type="button" data-skip>${t('common.skip')}</button>
        </div>
      </div>

      <div class="slides" aria-live="polite"></div>

      <div class="onboard-foot">
        <div class="dots">
          ${SLIDES.map((_, dot) => `<button class="dot-btn" type="button" data-dot="${dot}" aria-current="false" aria-label="${escapeAttr(t('onboarding.slideAria', { number: dot + 1 }))}"><span></span></button>`).join('')}
        </div>
        <button class="btn primary lg block" type="button" data-next></button>
        <div data-second></div>
      </div>
    </div>`;

  const layer = root.querySelector('.slides');
  const skip = root.querySelector('[data-skip]');
  const next = root.querySelector('[data-next]');
  const second = root.querySelector('[data-second]');
  const dots = [...root.querySelectorAll('[data-dot]')];

  const slideMarkup = (at, currency) => {
    const slide = SLIDES[at];
    const last = at === SLIDES.length - 1;
    return `
      <section class="slide active">
        <div class="slide-art">${slide.art()}</div>
        <p class="onboarding-step">${t('onboarding.stepOf', { step: at + 1, total: SLIDES.length })}</p>
        <h1>${t(slide.title)}</h1>
        <p>${t(slide.body)}</p>
        ${last ? `
          <div class="field onboard-currency">
            <label class="label" for="ob-currency">${t('onboarding.currency')}</label>
            <select class="select" id="ob-currency">
              ${CURRENCIES.map((item) => `<option value="${item.code}" ${currency === item.code ? 'selected' : ''}>${escapeHtml(item.code)} · ${escapeHtml(currencyName(item.code))}</option>`).join('')}
            </select>
          </div>` : ''}
      </section>`;
  };

  const paint = () => {
    const chosen = root.querySelector('#ob-currency')?.value || settings.currency;
    layer.innerHTML = slideMarkup(index, chosen);
    dots.forEach((dot, at) => {
      dot.setAttribute('aria-current', String(at === index));
      dot.setAttribute('aria-label', t('onboarding.slideAria', { number: at + 1 }));
    });
    root.querySelectorAll('[data-lang]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.lang === currentLanguage()));
    });
    root.querySelector('.onboard-lang')?.setAttribute('aria-label', t('onboarding.languageAria'));
    skip.textContent = t('common.skip');
    skip.hidden = index === SLIDES.length - 1;
    next.innerHTML = `${index === SLIDES.length - 1 ? t('onboarding.startTracking') : t('common.continue')} ${icon('arrowRight', 18)}`;
    second.innerHTML = index > 0
      ? `<button class="btn ghost block" type="button" data-back>${t('common.back')}</button>`
      : `<p class="field-hint onboard-note">${t('onboarding.noAds')}</p>`;
  };

  /** Swap the slide. delta > 0 goes forward (new card enters from the right). */
  const go = async (delta) => {
    const target = index + delta;
    if (busy || !delta || target < 0 || target >= SLIDES.length) return;
    busy = true;
    const dir = delta > 0 ? 1 : -1;
    const outgoing = layer.firstElementChild;

    if (!reduceMotion && outgoing) {
      const out = outgoing.animate([
        { opacity: 1, transform: 'translateX(0)' },
        { opacity: 0, transform: `translateX(${-SHIFT * dir}px)` },
      ], { duration: OUT_MS, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
      await out.finished.catch(() => {});
    }

    index = target;
    savedIndex = index;
    paint();

    if (!reduceMotion) {
      const incoming = layer.firstElementChild;
      incoming.animate([
        { opacity: 0, transform: `translateX(${SHIFT * dir}px)` },
        { opacity: 1, transform: 'translateX(0)' },
      ], { duration: IN_MS, easing: 'cubic-bezier(.16,.84,.28,1)' });
      [...incoming.children].forEach((part, at) => {
        part.animate([
          { opacity: 0, transform: 'translateY(7px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ], { duration: 260, delay: 34 * at, easing: 'ease-out' });
      });
      second.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 60, easing: 'ease-out' });
    }

    busy = false;
  };

  const finish = async () => {
    const currency = root.querySelector('#ob-currency')?.value;
    if (currency) savePrefs({ currency, locale: currencyInfo(currency).locale });
    localStorage.setItem('wp_onboarded', '1');
    document.body.classList.remove('is-onboarding');
    window.dispatchEvent(new Event('wp:changed'));
    const { navigate } = await import('../router.js');
    navigate('/', { replace: true });
  };

  root.addEventListener('click', (event) => {
    const langButton = event.target.closest('[data-lang]');
    if (langButton) {
      setLanguage(langButton.dataset.lang);
      return;
    }
    const dot = event.target.closest('[data-dot]');
    if (dot) {
      go(Number(dot.dataset.dot) - index);
      return;
    }
    if (event.target.closest('[data-skip]')) {
      finish();
      return;
    }
    if (event.target.closest('[data-next]')) {
      if (index === SLIDES.length - 1) finish();
      else go(1);
      return;
    }
    if (event.target.closest('[data-back]')) go(-1);
  });

  paint();
}

/* ------------------------------- Inline art ------------------------------- */

function escapeAttr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function artBalance() {
  return `<svg viewBox="0 0 240 200" role="img" aria-label="${escapeAttr(t('onboarding.art1Alt'))}">
    <defs><linearGradient id="ob1" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="var(--accent-primary)" stop-opacity=".16"/>
      <stop offset="1" stop-color="var(--accent-primary)" stop-opacity="0"/>
    </linearGradient></defs>
    <rect x="26" y="18" width="188" height="164" rx="18" fill="var(--surface-card)" stroke="var(--border-subtle)"/>
    <rect x="26" y="18" width="188" height="54" rx="18" fill="url(#ob1)"/>
    <rect x="48" y="40" width="66" height="8" rx="4" fill="var(--text-tertiary)" opacity=".6"/>
    <rect x="48" y="56" width="42" height="6" rx="3" fill="var(--text-tertiary)" opacity=".35"/>
    <g>
      <circle cx="58" cy="98" r="12" fill="var(--accent-primary)" opacity=".14"/>
      <path d="M54 98l3 3 6-7" stroke="var(--accent-primary)" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="82" y="94" width="72" height="8" rx="4" fill="var(--text-tertiary)" opacity=".45"/>
      <rect x="176" y="94" width="22" height="8" rx="4" fill="var(--expense-color)" opacity=".7"/>
    </g>
    <g>
      <circle cx="58" cy="128" r="12" fill="var(--accent-primary)" opacity=".14"/>
      <path d="M54 128l3 3 6-7" stroke="var(--accent-primary)" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="82" y="124" width="52" height="8" rx="4" fill="var(--text-tertiary)" opacity=".45"/>
      <rect x="170" y="124" width="28" height="8" rx="4" fill="var(--expense-color)" opacity=".7"/>
    </g>
    <g>
      <circle cx="182" cy="146" r="26" fill="var(--accent-primary)"/>
      <path d="M182 134v24M176 140h9a5 5 0 010 10h-6a5 5 0 000 10h9" stroke="#fff" stroke-width="2.6" fill="none" stroke-linecap="round"/>
    </g>
  </svg>`;
}

function artSafe() {
  return `<svg viewBox="0 0 240 200" role="img" aria-label="${escapeAttr(t('onboarding.art2Alt'))}">
    <rect x="30" y="22" width="180" height="156" rx="18" fill="var(--surface-card)" stroke="var(--border-subtle)"/>
    <circle cx="86" cy="96" r="40" fill="none" stroke="var(--surface-muted)" stroke-width="16"/>
    <circle cx="86" cy="96" r="40" fill="none" stroke="var(--accent-primary)" stroke-width="16"
      stroke-dasharray="251" stroke-dashoffset="88" stroke-linecap="round" transform="rotate(-90 86 96)"/>
    <text x="86" y="94" text-anchor="middle" font-size="11" fill="var(--text-secondary)">${t('onboarding.artLeft')}</text>
    <text x="86" y="110" text-anchor="middle" font-size="15" font-weight="700" fill="var(--text-primary)">${localizeDigits('68')}%</text>
    <rect x="146" y="62" width="44" height="8" rx="4" fill="var(--text-tertiary)" opacity=".5"/>
    <rect x="146" y="80" width="30" height="8" rx="4" fill="var(--text-tertiary)" opacity=".3"/>
    <rect x="146" y="102" width="44" height="26" rx="8" fill="var(--accent-primary)" opacity=".14"/>
    <text x="168" y="119" text-anchor="middle" font-size="10" font-weight="700" fill="var(--accent-primary)">${t('onboarding.artPerDay')}</text>
    <path d="M146 144h44" stroke="var(--border-subtle)" stroke-width="6" stroke-linecap="round"/>
  </svg>`;
}

function artOffline() {
  return `<svg viewBox="0 0 240 200" role="img" aria-label="${escapeAttr(t('onboarding.art3Alt'))}">
    <rect x="72" y="18" width="96" height="164" rx="18" fill="var(--surface-card)" stroke="var(--border-subtle)" stroke-width="2"/>
    <rect x="102" y="28" width="36" height="6" rx="3" fill="var(--border-subtle)"/>
    <rect x="84" y="46" width="72" height="34" rx="9" fill="var(--accent-primary)" opacity=".12"/>
    <rect x="92" y="56" width="34" height="6" rx="3" fill="var(--text-tertiary)" opacity=".5"/>
    <rect x="92" y="68" width="48" height="6" rx="3" fill="var(--text-tertiary)" opacity=".3"/>
    <rect x="84" y="88" width="72" height="10" rx="5" fill="var(--text-tertiary)" opacity=".22"/>
    <rect x="84" y="106" width="52" height="10" rx="5" fill="var(--text-tertiary)" opacity=".22"/>
    <rect x="84" y="124" width="64" height="10" rx="5" fill="var(--text-tertiary)" opacity=".22"/>
    <circle cx="156" cy="132" r="12" fill="var(--accent-primary)"/>
    <path d="M151 132l4 4 7-8" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <g transform="translate(160 34)">
      <path d="M8 20a10 10 0 011.6-19.8A13 13 0 0132 4a8 8 0 01-1 16H8z" fill="var(--surface-card)" stroke="var(--text-tertiary)" stroke-width="2"/>
      <path d="M8 26l-5 6M30 26l5 6" stroke="var(--text-tertiary)" stroke-width="2" stroke-linecap="round"/>
    </g>
  </svg>`;
}
