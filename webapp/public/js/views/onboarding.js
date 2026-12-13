/**
 * First-run welcome flow. Three slides, then straight into the app.
 * Copy follows the Task 2 wordings exactly for the slide titles.
 */

import { icon, CURRENCIES, currencyInfo } from '../ui.js';
import { getSettings, saveSettings as savePrefs } from '../db-offline.js';

const SLIDES = [
  {
    title: 'Every Rupee & Dollar Accounted For',
    body: 'Log an expense in three taps. Amount, category, done. Your balance updates as you type.',
    art: artBalance,
  },
  {
    title: 'Know What’s Safe to Spend',
    body: 'Set a monthly cap or just your expected income. PocketLedger divides what is left by the days remaining.',
    art: artSafe,
  },
  {
    title: 'Works Anywhere, Even Offline',
    body: 'Entries save on this device first. No signal, no problem. Sync to your own server only when you want to.',
    art: artOffline,
  },
];

export async function render(root) {
  let index = 0;
  const settings = getSettings();
  root.className = 'view view-onboarding';
  document.body.classList.add('is-onboarding');

  const draw = () => {
    const slide = SLIDES[index];
    root.innerHTML = `
      <div class="onboard">
        <div class="onboard-top">
          <span class="brand"><img class="brand-logo" src="/icons/logo-128.png" width="28" height="28" alt="" aria-hidden="true" /><span class="brand-name">PocketLedger</span></span>
          ${index < SLIDES.length - 1 ? '<button class="onboard-skip" type="button" data-skip>Skip</button>' : ''}
        </div>

        <div class="slides">
          <section class="slide active">
            <div class="slide-art">${slide.art()}</div>
            <p class="onboarding-step">Step ${index + 1} of ${SLIDES.length}</p>
            <h1>${slide.title}</h1>
            <p>${slide.body}</p>
            ${index === SLIDES.length - 1 ? `
              <div class="field onboard-currency">
                <label class="label" for="ob-currency">Currency</label>
                <select class="select" id="ob-currency">
                  ${CURRENCIES.map((item) => `<option value="${item.code}" ${settings.currency === item.code ? 'selected' : ''}>${item.code} · ${item.label}</option>`).join('')}
                </select>
              </div>` : ''}
          </section>
        </div>

        <div class="onboard-foot">
          <div class="dots">
            ${SLIDES.map((_, dot) => `<button class="dot-btn" type="button" data-dot="${dot}" aria-current="${dot === index}" aria-label="Slide ${dot + 1}"><span></span></button>`).join('')}
          </div>
          <button class="btn primary lg block" type="button" data-next>
            ${index === SLIDES.length - 1 ? 'Start tracking' : 'Continue'} ${icon('arrowRight', 18)}
          </button>
          ${index > 0 ? '<button class="btn ghost block" type="button" data-back>Back</button>' : '<p class="field-hint onboard-note">No account. No ads. Your data stays yours.</p>'}
        </div>
      </div>`;

    root.querySelectorAll('[data-dot]').forEach((dot) => {
      dot.addEventListener('click', () => {
        index = Number(dot.dataset.dot);
        draw();
      });
    });

    root.querySelector('[data-skip]')?.addEventListener('click', finish);
    root.querySelector('[data-next]').addEventListener('click', () => {
      if (index === SLIDES.length - 1) finish();
      else {
        index += 1;
        draw();
        root.querySelector('.slide h1')?.focus?.();
      }
    });
    root.querySelector('[data-back]')?.addEventListener('click', () => {
      index -= 1;
      draw();
    });
  };

  const finish = async () => {
    const currency = root.querySelector('#ob-currency')?.value;
    if (currency) savePrefs({ currency, locale: currencyInfo(currency).locale });
    localStorage.setItem('pl_onboarded', '1');
    document.body.classList.remove('is-onboarding');
    window.dispatchEvent(new Event('pl:changed'));
    const { navigate } = await import('../router.js');
    navigate('/', { replace: true });
  };

  draw();
}

/* ------------------------------- Inline art ------------------------------- */

function artBalance() {
  return `<svg viewBox="0 0 240 200" role="img" aria-label="A ledger page with a coin being added">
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
  return `<svg viewBox="0 0 240 200" role="img" aria-label="A ring chart with a safe daily amount">
    <rect x="30" y="22" width="180" height="156" rx="18" fill="var(--surface-card)" stroke="var(--border-subtle)"/>
    <circle cx="86" cy="96" r="40" fill="none" stroke="var(--surface-muted)" stroke-width="16"/>
    <circle cx="86" cy="96" r="40" fill="none" stroke="var(--accent-primary)" stroke-width="16"
      stroke-dasharray="251" stroke-dashoffset="88" stroke-linecap="round" transform="rotate(-90 86 96)"/>
    <text x="86" y="94" text-anchor="middle" font-size="11" fill="var(--text-secondary)">left</text>
    <text x="86" y="110" text-anchor="middle" font-size="15" font-weight="700" fill="var(--text-primary)">68%</text>
    <rect x="146" y="62" width="44" height="8" rx="4" fill="var(--text-tertiary)" opacity=".5"/>
    <rect x="146" y="80" width="30" height="8" rx="4" fill="var(--text-tertiary)" opacity=".3"/>
    <rect x="146" y="102" width="44" height="26" rx="8" fill="var(--accent-primary)" opacity=".14"/>
    <text x="168" y="119" text-anchor="middle" font-size="10" font-weight="700" fill="var(--accent-primary)">per day</text>
    <path d="M146 144h44" stroke="var(--border-subtle)" stroke-width="6" stroke-linecap="round"/>
  </svg>`;
}

function artOffline() {
  return `<svg viewBox="0 0 240 200" role="img" aria-label="A phone with a cloud and a check mark">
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
