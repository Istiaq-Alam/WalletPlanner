/**
 * Admin console markup.
 *
 * This file lives outside public/ on purpose: Cloudflare Pages never serves it
 * as a static asset. functions/admin/[[path]].js checks the session cookie and
 * the `admin` role, then returns this document. The page then reads the same
 * /api/admin/* endpoints as any other client.
 *
 * Styling uses the app tokens (css/theme.css) so the console matches the
 * WalletPlanner UI in every theme and skin.
 */

export function renderAdminPage({ user, path, nonce, sessionToken }) {
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Admin · WalletPlanner</title>
  <link rel="icon" href="/icons/favicon.png" type="image/png" />
  <link rel="stylesheet" href="/css/theme.css" />
  <link rel="stylesheet" href="/css/app.css" />
  <link rel="stylesheet" href="/css/skins.css" />
  <link rel="stylesheet" href="/css/performance.css" />
  <script type="module" src="/js/ui.js"></script>
  <script src="/js/accent.js"></script>
  <script nonce="${nonce}">
    (function () {
      try {
        var raw = JSON.parse(localStorage.getItem('wp_settings') || '{}');
        var theme = raw.theme || 'auto';
        var dark = theme === 'dark' || (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        if (window.WPAccent) window.WPAccent.applyAccent(document.documentElement, raw.accent);
        var skin = raw.skin;
        if (skin !== 'classic' && skin !== 'liquidglass' && skin !== 'vertexone') skin = 'classic';
        document.documentElement.dataset.skin = skin;
        var savedPerf = localStorage.getItem('wp_perf_mode');
        var perf = savedPerf === 'low' || savedPerf === 'high' ? savedPerf : 'high';
        if (savedPerf !== 'low' && savedPerf !== 'high') {
          var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
          var mem = Number(navigator.deviceMemory || 0), cores = Number(navigator.hardwareConcurrency || 0);
          var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
          if ((conn && conn.saveData) || /^(slow-2g|2g)$/.test(String(conn && conn.effectiveType || ''))
            || (mem && mem <= 2) || (cores && cores <= 2) || (coarse && mem && cores && mem <= 4 && cores <= 4)) perf = 'low';
        }
        document.documentElement.dataset.perf = perf;
      } catch (e) { /* defaults are fine */ }
    })();
  </script>
  <style>
    .admin-body { min-height: 100vh; background: var(--bg-primary); color: var(--text-primary); padding-bottom: 64px; }
    .admin-top {
      position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 12px;
      padding: 12px clamp(16px, 4vw, 32px); background: var(--surface-card);
      border-bottom: 1px solid var(--border-subtle); box-shadow: var(--shadow-card);
    }
    .admin-top .brand-name { font-weight: 800; letter-spacing: -0.01em; }
    .admin-tag {
      font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase;
      padding: 4px 9px; border-radius: 999px; background: var(--accent-weak); color: var(--accent-strong);
    }
    .admin-nav { margin-left: auto; display: flex; align-items: center; gap: 8px; }
    .mail-tag {
      display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 700;
      padding: 4px 9px; border-radius: 999px; background: var(--surface-muted); color: var(--text-secondary);
    }
    .mail-tag::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
    .mail-tag[data-state='ok'] { background: var(--income-weak); color: var(--income-color); }
    .mail-tag[data-state='bad'] { background: var(--expense-weak); color: var(--expense-color); }
    @media (max-width: 640px) { .mail-tag { display: none; } }
    .admin-who { font-size: 13px; color: var(--text-secondary); }
    @media (max-width: 640px) { .admin-who { display: none; } }

    .admin-main { width: min(1120px, 100%); margin: 0 auto; padding: clamp(20px, 4vw, 36px) clamp(16px, 4vw, 32px); }
    .admin-head { margin-bottom: 22px; }
    .admin-head h1 { font-size: clamp(24px, 3vw, 32px); margin: 0 0 6px; letter-spacing: -0.02em; }
    .admin-head p { margin: 0; color: var(--text-secondary); font-size: 14px; }

    .stat-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); margin-bottom: 26px; }
    .stat-card {
      background: var(--surface-card); border: 1px solid var(--border-subtle); border-radius: 18px;
      padding: 16px 18px; box-shadow: var(--shadow-card); display: flex; flex-direction: column; gap: 6px;
    }
    .stat-card .label { font-size: 12px; font-weight: 600; color: var(--text-secondary); letter-spacing: 0.02em; }
    .stat-card .value { font-size: 24px; font-weight: 800; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }

    /* Page entrance and view switch: a short rise so screens do not snap. */
    @keyframes adm-view-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
    .admin-head { animation: adm-view-in 380ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)) backwards; }
    .admin-main > *:not(.admin-head) { animation: adm-view-in 420ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)) 60ms backwards; }
    .stat-card { animation: adm-view-in 380ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)) backwards; }
    .stat-grid .stat-card:nth-child(1) { animation-delay: 80ms; }
    .stat-grid .stat-card:nth-child(2) { animation-delay: 130ms; }
    .stat-grid .stat-card:nth-child(3) { animation-delay: 180ms; }
    .stat-grid .stat-card:nth-child(4) { animation-delay: 230ms; }
    .stat-card,
    .btn,
    .segmented button,
    .nav-link { transition: transform 160ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)), box-shadow 160ms ease, background-color 160ms ease, color 160ms ease, border-color 160ms ease; }
    .stat-card:hover { transform: translateY(-2px); }
    .btn:active,
    .segmented button:active { transform: scale(0.975); }
    @media (prefers-reduced-motion: reduce) {
      .admin-head,
      .admin-main > *,
      .stat-card { animation: none !important; }
      .stat-card:hover { transform: none; }
      .btn:active, .segmented button:active { transform: none; }
    }
    @media (max-width: 640px) {
      .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
      .stat-card { padding: 14px; min-width: 0; }
      .stat-card .value { font-size: 20px; overflow-wrap: anywhere; }
      .stat-card .sub { font-size: 11px; }
    }
    .stat-card .sub { font-size: 12px; color: var(--text-tertiary); }
    .stat-card.hero { background: var(--accent-gradient); border-color: transparent; color: var(--accent-contrast); }
    .stat-card.hero .label, .stat-card.hero .sub { color: rgba(255, 255, 255, 0.82); }

    .panel { background: var(--surface-card); border: 1px solid var(--border-subtle); border-radius: 20px; box-shadow: var(--shadow-card); overflow: hidden; margin-bottom: 22px; }
    .panel-head { display: flex; align-items: center; gap: 10px; padding: 16px 18px; border-bottom: 1px solid var(--divider); }
    .panel-head h2 { margin: 0; font-size: 15px; font-weight: 700; }
    .panel-head .count { font-size: 12px; color: var(--text-secondary); margin-left: auto; }
    .panel-body { padding: 6px 0; }

    /* Paid plan requests: pending first, with payment details and actions. */
    .plan-requests { border-color: color-mix(in srgb, var(--accent-primary) 32%, var(--border-subtle)); }
    .plan-requests.has-pending .panel-head { background: color-mix(in srgb, var(--accent-primary) 9%, var(--surface-card)); }
    .plan-request-row { display: flex; align-items: flex-start; gap: 12px; padding: 14px 18px; border-bottom: 1px solid var(--divider); font-size: 13px; }
    .plan-request-row:last-child { border-bottom: 0; }
    .plan-request-row.is-pending { background: color-mix(in srgb, var(--accent-primary) 5%, transparent); }
    .plan-request-main { flex: 1; min-width: 0; display: grid; gap: 7px; }
    .plan-request-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
    .plan-request-top strong { font-size: 14px; overflow-wrap: anywhere; }
    .plan-request-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 6px 12px; }
    .plan-request-meta span { display: grid; gap: 1px; min-width: 0; font-size: 12px; color: var(--text-primary); overflow-wrap: anywhere; }
    .plan-request-meta small { font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-tertiary); }
    .plan-request-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; flex: 0 0 auto; }
    .plan-request-actions .btn { min-height: 38px; }
    .pay-method { text-transform: capitalize; }
    @media (max-width: 640px) {
      .plan-request-row { flex-direction: column; padding: 13px 14px; }
      .plan-request-actions { width: 100%; }
      .plan-request-actions .btn { flex: 1 1 auto; min-height: 44px; }
    }

    .u-row {
      display: grid; grid-template-columns: 40px minmax(0, 1.6fr) repeat(3, minmax(0, 1fr)) auto;
      align-items: center; gap: 12px; padding: 12px 18px; border-bottom: 1px solid var(--divider);
      color: inherit; text-decoration: none;
    }
    .u-row:last-child { border-bottom: 0; }
    .u-row:hover { background: var(--surface-muted); }
    .u-avatar {
      position: relative; width: 36px; height: 36px; border-radius: 12px; display: grid; place-items: center;
      font-weight: 700; font-size: 14px; background: var(--accent-weak); color: var(--accent-strong);
      overflow: hidden; flex: none;
    }
    .u-avatar img {
      position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
      background: var(--surface-muted);
    }
    .u-avatar-letter { position: relative; z-index: 0; }
    .u-avatar img + .u-avatar-letter { z-index: -1; }
    .u-avatar-big { width: 48px; height: 48px; font-size: 18px; border-radius: 16px; }
    .u-avatar-wrap { position: relative; display: inline-flex; flex: none; }
    .u-avatar-wrap .active-dot { right: -2px; bottom: -2px; left: auto; }
    .u-name { font-weight: 650; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .u-mail { font-size: 12px; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .u-num { font-size: 13px; font-variant-numeric: tabular-nums; color: var(--text-secondary); }
    .u-num strong { display: block; color: var(--text-primary); font-weight: 650; }
    @media (max-width: 820px) {
      .u-row { grid-template-columns: 40px minmax(0, 1fr) auto; }
      .u-row .u-num:not(.u-balance) { display: none; }
    }

    .pill { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; }
    .pill-admin { background: var(--accent-weak); color: var(--accent-strong); }
    .pill-user { background: var(--surface-muted); color: var(--text-secondary); }
    .pill-on { background: var(--income-weak); color: var(--income-color); }
    .pill-off { background: var(--expense-weak); color: var(--expense-color); }

    .list-row { display: flex; align-items: center; gap: 12px; padding: 12px 18px; border-bottom: 1px solid var(--divider); font-size: 13px; }
    .list-row:last-child { border-bottom: 0; }
    .list-row .grow { flex: 1; min-width: 0; }
    .list-row .muted { color: var(--text-tertiary); font-size: 12px; }
    .list-row .amount { font-variant-numeric: tabular-nums; font-weight: 650; }
    .amount.in { color: var(--income-color); }
    .amount.out { color: var(--expense-color); }

    .back-link { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; color: var(--text-secondary); text-decoration: none; margin-bottom: 12px; }
    .back-link:hover { color: var(--accent-primary); }
    .user-hero { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; padding: 18px; }
    .user-hero .who { min-width: 0; }
    .user-hero .who h1 { font-size: 20px; margin: 0; }
    .user-hero .who p { margin: 2px 0 0; font-size: 13px; color: var(--text-secondary); }
    .user-hero .actions { margin-left: auto; display: flex; flex-wrap: wrap; gap: 8px; }
    .verify-note { margin: 8px 0 0; font-size: 12px; color: var(--text-secondary); }
    @media (max-width: 640px) {
      .user-hero .actions.user-actions { display: grid; grid-template-columns: 1fr 1fr; width: 100%; margin-left: 0; }
      .user-hero .actions.user-actions .btn { width: 100%; justify-content: center; }
    }

    .mail-wrap { padding: 16px 18px; display: grid; gap: 12px; }
    .mail-wrap p { margin: 0; font-size: 13px; line-height: 1.55; color: var(--text-secondary); }
    .mail-facts { display: grid; gap: 8px; }
    .mail-fact { display: grid; grid-template-columns: 130px minmax(0, 1fr); gap: 10px; font-size: 13px; align-items: baseline; }
    .mail-fact .k { color: var(--text-tertiary); font-weight: 600; }
    .mail-fact .v { color: var(--text-primary); overflow-wrap: anywhere; }
    @media (max-width: 560px) { .mail-fact { grid-template-columns: 1fr; gap: 2px; } }
    .mail-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .mail-note { font-size: 12px; color: var(--text-tertiary); }
    .notif-times-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; }
    .notif-times-grid .field { min-width: 0; }
    .notif-times-grid .input { width: 100%; }
    .sheet .mail-wrap { padding: 0; }
    .set-block { display: grid; gap: 12px; }
    .sheet .set-block { padding-bottom: 4px; border-bottom: 1px solid var(--border-subtle); }
    .sheet .set-block:last-child { border-bottom: 0; }
    .set-row .label { display: block; }
    .sheet .segmented { display: flex; flex-wrap: wrap; }
    .sheet .segmented button { flex: 1 1 auto; }
    .set-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .set-head h3 { margin: 0; font-size: 15px; font-weight: 800; letter-spacing: -0.01em; }
    .set-form { display: grid; gap: 12px; }
    .set-row { display: grid; gap: 8px; }
    .sheet-note { margin: 0; font-size: 13px; color: var(--text-secondary); }
    .set-block[hidden] { display: none; }
    .code-input {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 22px;
      letter-spacing: 10px; text-indent: 10px; text-align: center;
      min-height: 54px; font-variant-numeric: tabular-nums;
    }
    .danger-block { border: 1px solid var(--expense-weak); background: var(--expense-weak); border-radius: 14px; padding: 12px 14px; }
    .danger-block p { color: var(--expense-color); }
    .mail-error {
      font-size: 12px; color: var(--expense-color); background: var(--expense-weak);
      border-radius: 10px; padding: 9px 11px; overflow-wrap: anywhere;
    }
    .code-line {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px;
      background: var(--surface-muted); border: 1px solid var(--border-subtle); border-radius: 10px;
      padding: 8px 10px; overflow-wrap: anywhere; user-select: all;
    }

    .empty-state { padding: 34px 18px; text-align: center; color: var(--text-secondary); font-size: 14px; }
    .admin-foot { text-align: center; font-size: 12px; color: var(--text-tertiary); padding: 18px 16px 0; }
    .toast-line {
      position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%);
      background: var(--text-primary); color: var(--surface-card); font-size: 13px; font-weight: 600;
      padding: 10px 16px; border-radius: 12px; box-shadow: var(--shadow-card); opacity: 0;
      transition: opacity 0.18s ease; pointer-events: none; z-index: 40;
    }
    .toast-line.show { opacity: 1; }

    /* Sheet motion: the backdrop fades, the panel slides up, rows rise in turn. */
    @keyframes adm-fade-in { from { opacity: 0; } to { opacity: 1; } }
    @keyframes adm-fade-out { from { opacity: 1; } to { opacity: 0; } }
    @keyframes adm-sheet-up { from { transform: translateY(24px); opacity: 0; } to { transform: none; opacity: 1; } }
    @keyframes adm-sheet-down { from { transform: none; opacity: 1; } to { transform: translateY(24px); opacity: 0; } }
    @keyframes adm-rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }

    #admin-sheet { animation: adm-fade-in 200ms ease both; }
    #admin-sheet .sheet { animation: adm-sheet-up 380ms var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)) both; }
    #admin-sheet .set-block,
    #admin-sheet .sheet-actions { animation: adm-rise 340ms var(--ease-out) both; }
    #admin-sheet .set-block:nth-child(1) { animation-delay: 90ms; }
    #admin-sheet .set-block:nth-child(2) { animation-delay: 150ms; }
    #admin-sheet .set-block:nth-child(3) { animation-delay: 210ms; }
    #admin-sheet .sheet-actions { animation-delay: 250ms; }

    #admin-sheet.closing { animation: adm-fade-out 200ms ease both; pointer-events: none; }
    #admin-sheet.closing .sheet { animation: adm-sheet-down 260ms cubic-bezier(0.4, 0, 1, 1) both; }

    @media (prefers-reduced-motion: reduce) {
      #admin-sheet,
      #admin-sheet .sheet,
      #admin-sheet .set-block,
      #admin-sheet .sheet-actions { animation: none !important; }
    }
  </style>
</head>
<body class="admin-body">
  <header class="admin-top">
    <a class="brand" href="/" aria-label="WalletPlanner home" style="display:flex;align-items:center;gap:9px;text-decoration:none;color:inherit">
      <img src="/icons/logo-128.png" width="28" height="28" alt="" aria-hidden="true" />
      <span class="brand-name">WalletPlanner</span>
    </a>
    <span class="admin-tag">Admin</span>
    <span class="mail-tag" id="mail-tag" data-state="unknown" title="Gmail API connection">Gmail …</span>
    <div class="admin-nav">
      <span class="admin-who">${escapeHtml(user.email || '')}</span>
      <button class="pill-btn pill-neutral pressable" type="button" id="admin-settings" aria-label="Admin settings">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.6 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
      </button>
      <a class="btn sm" href="/">Open app</a>
    </div>
  </header>

  <main class="admin-main" id="admin">
    <div class="empty-state">Loading…</div>
  </main>

  <p class="admin-foot">WalletPlanner admin console · data from the same D1 database as the app</p>
  <div class="toast-line" id="toast" role="status" aria-live="polite"></div>

  <script type="module" nonce="${nonce}">
    const SELF = ${JSON.stringify({ id: user.id, email: user.email || '', name: user.name || '' })};
    const START = ${JSON.stringify(path)};
    // The cookie already proved this session. Use it when localStorage has no
    // token yet, so a console opened on a new device still loads its data.
    const SESSION_TOKEN = ${JSON.stringify(sessionToken || '')};

    const $ = (sel, root = document) => root.querySelector(sel);
    const setHtml = (html) => {
      const main = $('#admin');
      if (!main) return;
      main.innerHTML = html;
      // CSP blocks inline onerror, so drop broken avatars from here.
      for (const img of main.querySelectorAll('img[data-drop-on-error]')) {
        img.addEventListener('error', () => img.remove(), { once: true });
        if (img.complete && img.naturalWidth === 0) img.remove();
      }
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      main.animate?.(
        [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
        { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    };

    function escapeHtml(value) {
      return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    function money(minor, currency = 'BDT') {
      const value = Number(minor || 0) / 100;
      try {
        return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(value);
      } catch {
        return \`\${value.toFixed(2)} \${currency}\`;
      }
    }

    function when(ms) {
      if (!ms) return 'never';
      const diff = Date.now() - Number(ms);
      const day = 86_400_000;
      if (diff < 60_000) return 'just now';
      if (diff < 3_600_000) return \`\${Math.round(diff / 60_000)} min ago\`;
      if (diff < day) return \`\${Math.round(diff / 3_600_000)} h ago\`;
      if (diff < 7 * day) return \`\${Math.round(diff / day)} d ago\`;
      return new Date(Number(ms)).toLocaleDateString();
    }

    let toastTimer = null;
    function toast(message) {
      const el = $('#toast');
      el.textContent = message;
      el.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
    }

    function token() {
      try {
        const active = localStorage.getItem('wp_active_user_id');
        const list = JSON.parse(localStorage.getItem('wp_accounts') || '[]');
        const saved = (list.find((entry) => entry.id === active) || {}).token || '';
        return saved || SESSION_TOKEN;
      } catch {
        return SESSION_TOKEN;
      }
    }

    async function api(path, options = {}) {
      const headers = { ...(options.headers || {}) };
      const bearer = token();
      if (bearer) headers.Authorization = \`Bearer \${bearer}\`;
      if (options.body) headers['content-type'] = 'application/json';
      const response = await fetch(path, { credentials: 'same-origin', ...options, headers });
      let payload = null;
      try { payload = await response.json(); } catch { /* empty */ }
      if (!response.ok) {
        if (response.status === 401) {
          setHtml(\`<div class="panel"><div class="empty-state"><h2 style="margin:0 0 6px">Session ended</h2><p>Open the app and sign in again.</p><a class="btn primary" href="/auth">Sign in</a></div></div>\`);
          throw new Error('unauthorized');
        }
        throw new Error(payload?.error?.message || \`Request failed (\${response.status})\`);
      }
      return payload?.data;
    }

    function statCard({ label, value, sub, hero = false }) {
      return \`<div class="stat-card \${hero ? 'hero' : ''}">
        <span class="label">\${escapeHtml(label)}</span>
        <span class="value">\${escapeHtml(value)}</span>
        \${sub ? \`<span class="sub">\${escapeHtml(sub)}</span>\` : ''}
      </div>\`;
    }

    // Profile photo when the account has one, otherwise the first letter.
    // A user is active when the app sent a heartbeat in the last 2 minutes.
    const ACTIVE_WINDOW_MS = 2 * 60 * 1000;
    function isActiveNow(row) {
      return Number(row.is_active || 0) === 1
        && Number(row.last_seen_at || 0) > Date.now() - ACTIVE_WINDOW_MS;
    }

    function avatar(row, big = false) {
      const letter = escapeHtml((row.name || row.email || '?').charAt(0).toUpperCase());
      const url = typeof row.avatar_url === 'string' && row.avatar_url.startsWith('https://') ? row.avatar_url : '';
      const online = isActiveNow(row);
      const dotLabel = online ? 'Active now' : 'Offline';
      const dot = \`<span class="active-dot \${online ? 'is-online' : 'is-offline'}" title="\${dotLabel}" aria-label="\${dotLabel}"></span>\`;
      // The dot sits on this outer wrapper, so the photo box can keep its rounded clip.
      if (!url) return \`<span class="u-avatar-wrap"><span class="u-avatar\${big ? ' u-avatar-big' : ''}">\${letter}</span>\${dot}</span>\`;
      return \`<span class="u-avatar-wrap"><span class="u-avatar\${big ? ' u-avatar-big' : ''}">
        <img src="\${escapeHtml(url)}" alt="\${escapeHtml(row.name || 'Profile')}" loading="lazy" referrerpolicy="no-referrer"
          data-drop-on-error />
        <span class="u-avatar-letter">\${letter}</span>
      </span>\${dot}</span>\`;
    }

    function userRow(row) {
      return \`<a class="u-row" href="/admin/users/\${encodeURIComponent(row.id)}">
        \${avatar(row)}
        <span style="min-width:0">
          <span class="u-name">\${escapeHtml(row.name || 'Unnamed')}</span>
          <span class="u-mail">\${escapeHtml(row.email || '')}</span>
        </span>
        <span class="u-num"><strong>\${row.transaction_count}</strong>entries</span>
        <span class="u-num"><strong>\${row.wallet_count}</strong>wallets</span>
        <span class="u-num u-balance"><strong>\${escapeHtml(money(row.balance_minor, row.currency))}</strong>\${escapeHtml(when(row.last_activity_at))}</span>
        <span style="display:flex;gap:6px;align-items:center">
          <span class="pill \${row.email_verified ? 'pill-on' : 'pill-off'}">\${row.email_verified ? 'verified' : 'unverified'}</span>
          <span class="pill \${row.role === 'admin' ? 'pill-admin' : 'pill-user'}">\${escapeHtml(row.role)}</span>
          <span class="pill \${row.is_active ? 'pill-on' : 'pill-off'}">\${row.is_active ? 'active' : 'paused'}</span>
        </span>
      </a>\`;
    }

    // Small tag in the header: is Gmail sending ready right now?
    function paintMailTag(mail) {
      const tag = document.getElementById('mail-tag');
      if (!tag) return;
      if (!mail) {
        tag.dataset.state = 'unknown';
        tag.textContent = 'Gmail unknown';
        tag.title = 'Could not read the mail status.';
        return;
      }
      const healthy = mail.status === 'ok' && mail.has_token;
      const state = !mail.has_token ? 'bad' : healthy ? 'ok' : 'bad';
      const providerName = mail.provider === 'resend' ? 'Resend' : 'Gmail';
      const text = !mail.has_token ? providerName + ' not connected'
        : healthy ? providerName + ' connected'
        : providerName + ' token bad';
      tag.dataset.state = state;
      tag.textContent = text;
      tag.title = (text + '. ' + (mail.account_email || mail.support_email || '')).trim()
        + (mail.last_error ? ' Last error: ' + mail.last_error : '');
    }

    function mailSection(mail) {
      if (!mail) return '<p class="sheet-note">Could not read the mail status.</p>';
      const healthy = mail.status === 'ok' && mail.has_token;
      const label = !mail.has_token ? 'no token'
        : mail.status === 'invalid' ? 'needs reconnect'
        : healthy ? 'sending' : mail.status;
      const isResend = mail.provider === 'resend';
      const sourceText = isResend ? 'Resend secrets (RESEND_API_KEY + MAIL_FROM)'
        : mail.source === 'console' ? 'Connected here by an admin'
        : mail.source === 'secret' ? 'Deployment secret GMAIL_REFRESH_TOKEN'
        : 'Nothing connected yet';

      return \`<div class="set-block">
        <div class="set-head">
          <h3>Mail sending</h3>
          <span class="pill \${healthy ? 'pill-on' : 'pill-off'}">\${escapeHtml(label)}</span>
        </div>
        <div class="mail-wrap">
          <p>\${isResend ? 'Account codes and password resets go out through Resend with a verified sender domain.' : 'Account codes and password resets go out through the Gmail API. If the token stops working, connect the Google account again here. No redeploy needed.'}</p>
          <div class="mail-facts">
            <div class="mail-fact"><span class="k">Token source</span><span class="v">\${escapeHtml(sourceText)}</span></div>
            <div class="mail-fact"><span class="k">Sender account</span><span class="v">\${escapeHtml(mail.account_email || mail.support_email || 'not known yet')}</span></div>
            <div class="mail-fact"><span class="k">Last connected</span><span class="v">\${escapeHtml(when(mail.connected_at))}</span></div>
            <div class="mail-fact"><span class="k">\${isResend ? 'Sender address' : 'Google client'}</span><span class="v">\${isResend ? 'MAIL_FROM set' : mail.configured ? 'client id and secret set' : 'client id or secret missing'}</span></div>
            \${mail.last_error ? \`<div class="mail-fact"><span class="k">Last error</span><span class="v mail-error">\${escapeHtml(mail.last_error)}</span></div>\` : ''}
          </div>
          <div class="mail-actions">
            \${isResend ? '' : \`<button class="btn primary sm" type="button" data-mail="connect">\${mail.has_token ? 'Reconnect Gmail' : 'Connect Gmail'}</button>\`}
            <button class="btn sm" type="button" data-mail="test" \${mail.has_token ? '' : 'disabled'}>Send test mail</button>
          </div>
          \${isResend ? '' : \`<p class="mail-note">Add this redirect URI to the Google OAuth client before you connect:</p>
          <div class="code-line">\${escapeHtml(mail.redirect_uri || '')}</div>\`}
                </div>
      </div>\`;
    }

    function wireMailButtons(mail) {
      const connect = $('[data-mail="connect"]');
      const test = $('[data-mail="test"]');
      connect?.addEventListener('click', async () => {
        connect.disabled = true;
        try {
          const data = await api('/api/admin/mail/connect', { method: 'POST' });
          location.href = data.url;
        } catch (error) {
          toast(error.message);
          connect.disabled = false;
        }
      });
      test?.addEventListener('click', async () => {
        test.disabled = true;
        test.textContent = 'Sending…';
        try {
          const data = await api('/api/admin/mail/test', { method: 'POST', body: JSON.stringify({ to: SELF.email }) });
          toast(\`Test mail sent to \${data.to}\`);
        } catch (error) {
          toast(error.message);
        }
        test.disabled = false;
        test.textContent = 'Send test mail';
      });
    }

    const SKIN_CHOICES = [
      { id: 'classic', label: 'Classic' },
      { id: 'liquidglass', label: 'Glass' },
      { id: 'vertexone', label: 'Vertex' },
    ];
    const ACCENT_CHOICES = (window.WPAccent ? window.WPAccent.PALETTE : ['#078a6e'])
      .map((color) => ({ id: color, label: color, color }));

    function isCurrentAccent(value, hex) {
      if (!window.WPAccent) return (value || 'teal') === hex;
      return !window.WPAccent.isDefaultAccent(value) && window.WPAccent.normalizeAccent(value) === hex;
    }

    // Same keys and rules as the app (db-offline.js saveSettings, settings.js applyTheme).
    function readSettings() {
      try { return JSON.parse(localStorage.getItem('wp_settings') || '{}'); } catch { return {}; }
    }
    function saveLocalSettings(patch) {
      const next = { ...readSettings(), ...patch };
      localStorage.setItem('wp_settings', JSON.stringify(next));
      applyLocalTheme(next);
    }
    function applyLocalTheme(settings) {
      const dark = settings.theme === 'dark'
        || (settings.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      if (window.WPAccent) window.WPAccent.applyAccent(document.documentElement, settings.accent);
      var skin = settings.skin;
      if (skin !== 'classic' && skin !== 'liquidglass' && skin !== 'vertexone') skin = 'classic';
      document.documentElement.dataset.skin = skin;
    }

    function appearanceSection() {
      const s = readSettings();
      const skin = ['classic', 'liquidglass', 'vertexone'].includes(s.skin) ? s.skin : 'classic';
      return \`<div class="set-block" id="admin-appearance">
        <div class="set-head"><h3>Appearance</h3></div>
        <div class="set-row">
          <span class="label">Theme mode</span>
          <div class="segmented" role="group" aria-label="Theme mode">
            \${['auto', 'light', 'dark'].map((v) => \`<button type="button" data-admin-theme="\${v}" aria-pressed="\${(s.theme || 'auto') === v}">\${v[0].toUpperCase()}\${v.slice(1)}</button>\`).join('')}
          </div>
        </div>
        <div class="set-row">
          <span class="label">Theme style</span>
          <div class="segmented" role="group" aria-label="Theme style">
            \${SKIN_CHOICES.map((k) => \`<button type="button" data-admin-skin="\${k.id}" aria-pressed="\${skin === k.id}">\${k.label}</button>\`).join('')}
          </div>
        </div>
        <div class="set-row">
          <span class="label">Accent</span>
          <div class="swatches" role="group" aria-label="Accent colour">
            \${ACCENT_CHOICES.map((a) => \`<button class="swatch" type="button" data-admin-accent="\${a.id}" style="background:\${a.color}" aria-label="\${a.label}" aria-pressed="\${isCurrentAccent(s.accent, a.color)}"></button>\`).join('')}
          </div>
        </div>
      </div>\`;
    }

    function notificationSection(notifications) {
      if (!notifications || !Array.isArray(notifications.times)) {
        return \`<div class="set-block">
          <div class="set-head"><h3>Push notification times</h3></div>
          <p class="sheet-note">Could not read the notification times.</p>
        </div>\`;
      }
      const times = notifications.times;
      return \`<div class="set-block" id="admin-notif">
        <div class="set-head">
          <h3>Push notification times</h3>
          <span class="pill pill-user">all users</span>
        </div>
        <form class="set-form" id="admin-notif-form" autocomplete="off">
          <p class="sheet-note">Messages go out at these local times for every user. Saving replaces every user's notification times.</p>
          <div class="notif-times-grid">
            \${times.map((value, index) => \`<label class="field"><span class="label">Time \${index + 1}</span>
              <input class="input" type="time" name="time-\${index}" value="\${escapeHtml(value)}" required /></label>\`).join('')}
          </div>
          <p class="mail-error" id="admin-notif-error" role="alert" hidden></p>
          <div class="mail-actions"><button class="btn primary sm" type="submit">Save for all users</button></div>
        </form>
        <div class="set-form" id="admin-notif-test-form">
          <p class="sheet-note">Notification test: send one test push to every registered browser and Android device of all users.</p>
          <p class="mail-error" id="admin-notif-test-error" role="alert" hidden></p>
          <p class="sheet-note" id="admin-notif-test-result" role="status" hidden></p>
          <div class="mail-actions"><button class="btn primary sm" type="button" id="admin-notif-test-btn">Send test notification</button></div>
        </div>
      </div>\`;
    }

    function premiumSection(premium) {
      var on = !!(premium && premium.enabled);
      return '<div class="set-block" id="admin-premium">'
        + '<div class="set-head"><h3>Free Premium access</h3><span class="pill ' + (on ? 'pill-on' : 'pill-user') + '">' + (on ? 'ON' : 'OFF') + '</span></div>'
        + '<p class="sheet-note">When ON, every user gets all WalletPremium features (WalletFamily and WalletTrip) free. Turn OFF to return to normal paid plans.</p>'
        + '<div class="mail-actions"><button class="btn ' + (on ? '' : 'primary') + ' sm" type="button" data-premium-toggle>' + (on ? 'Turn OFF free premium' : 'Turn ON free premium') + '</button></div>'
        + '</div>';
    }

    function passwordSection() {
      return \`<div class="set-block">
        <div class="set-head"><h3>Admin password</h3></div>
        <form class="set-form" id="admin-pass-form" autocomplete="off">
          <label class="field"><span class="label">Current password</span>
            <input class="input" name="current" type="password" autocomplete="current-password" required /></label>
          <label class="field"><span class="label">New password</span>
            <input class="input" name="next" type="password" autocomplete="new-password" minlength="8" required /></label>
          <label class="field"><span class="label">Repeat new password</span>
            <input class="input" name="repeat" type="password" autocomplete="new-password" minlength="8" required /></label>
          <div class="mail-actions"><button class="btn primary sm" type="submit">Change password</button></div>
        </form>
      </div>\`;
    }

    // One sheet for the console: backdrop, focus, Escape and the close motion.
    function mountSheet({ title, label, bodyHtml, closeLabel = 'Close' }) {
      const backdrop = document.createElement('div');
      backdrop.className = 'sheet-backdrop';
      backdrop.id = 'admin-sheet';
      backdrop.innerHTML = \`<div class="sheet" role="dialog" aria-modal="true" aria-label="\${escapeHtml(label)}">
        <div class="sheet-head"><h2 class="sheet-title">\${escapeHtml(title)}</h2></div>
        <div class="sheet-body" id="admin-sheet-body">\${bodyHtml}</div>
        <div class="sheet-actions"><button class="btn" type="button" data-admin-close>\${escapeHtml(closeLabel)}</button></div>
      </div>\`;
      document.body.appendChild(backdrop);
      const close = () => {
        if (!backdrop.isConnected || backdrop.classList.contains('closing')) return;
        backdrop.classList.add('closing');
        const done = () => backdrop.remove();
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
        const panel = backdrop.querySelector('.sheet');
        let removed = false;
        const finish = () => { if (!removed) { removed = true; done(); } };
        panel?.addEventListener('animationend', finish, { once: true });
        setTimeout(finish, 320);
      };
      backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
      backdrop.querySelector('[data-admin-close]').addEventListener('click', close);
      const onKey = (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        close();
        document.removeEventListener('keydown', onKey);
      };
      document.addEventListener('keydown', onKey);
      backdrop.querySelector('.sheet')?.setAttribute('tabindex', '-1');
      backdrop.querySelector('.sheet')?.focus({ preventScroll: true });
      return { backdrop, close };
    }

    async function openAdminSettings() {
      if (document.getElementById('admin-sheet')) return;
      const { close } = mountSheet({
        title: 'Admin settings',
        label: 'Admin settings',
        bodyHtml: '<div class="empty-state">Loading…</div>',
      });

      let mail = null;
      try { mail = await api('/api/admin/mail'); } catch (error) { if (error.message === 'unauthorized') return close(); }
      let notifications = null;
      try { notifications = await api('/api/admin/notifications'); } catch (error) { if (error.message === 'unauthorized') return close(); }
      let premium = { enabled: false };
      try { premium = await api('/api/admin/free-premium'); } catch (error) { if (error.message === 'unauthorized') return close(); }
      paintMailTag(mail);

      const body = document.getElementById('admin-sheet-body');
      body.innerHTML = premiumSection(premium) + ' <div class="set-block">' + mailSection(mail) + '</div> ' + notificationSection(notifications) + ' ' + passwordSection() + ' ' + appearanceSection();
      wirePremiumToggle(body);
      wireMailButtons(mail);
      wireNotificationForm();
      wireNotificationTest();
      wireAppearance(body, close);
      wirePasswordForm(close);
    }

    function wirePremiumToggle(body) {
      var button = body.querySelector('[data-premium-toggle]');
      if (!button) return;
      button.addEventListener('click', async function () {
        if (button.dataset.busy === '1') return;
        var block = document.getElementById('admin-premium');
        var isOn = Boolean(block && block.querySelector('.pill-on'));
        button.dataset.busy = '1';
        button.disabled = true;
        try {
          var data = await api('/api/admin/free-premium', { method: 'POST', body: JSON.stringify({ enabled: !isOn }) });
          if (block) { block.outerHTML = premiumSection(data); wirePremiumToggle(body); }
          toast(data.enabled ? 'Free Premium is ON for all users.' : 'Free Premium is OFF. Normal paid plans are back.');
        } catch (error) {
          if (error.message !== 'unauthorized') toast(error.message);
          button.dataset.busy = '';
          button.disabled = false;
        }
      });
    }

    function wireAppearance(body, close) {
      const repaint = () => {
        const block = document.getElementById('admin-appearance');
        if (block) block.outerHTML = appearanceSection();
        wireAppearance(body, close);
      };
      body.querySelectorAll('[data-admin-theme]').forEach((b) => b.addEventListener('click', () => {
        saveLocalSettings({ theme: b.dataset.adminTheme }); repaint();
      }));
      body.querySelectorAll('[data-admin-skin]').forEach((b) => b.addEventListener('click', () => {
        saveLocalSettings({ skin: b.dataset.adminSkin }); repaint();
      }));
      body.querySelectorAll('[data-admin-accent]').forEach((b) => b.addEventListener('click', () => {
        saveLocalSettings({ accent: b.dataset.adminAccent }); repaint();
      }));
    }

    function wireNotificationForm() {
      const form = document.getElementById('admin-notif-form');
      const errorBox = document.getElementById('admin-notif-error');
      if (!form) return;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (form.dataset.busy === '1') return;
        const inputs = [...form.querySelectorAll('input[type="time"]')];
        const values = inputs.map((input) => input.value.trim());
        if (!values.length || values.some((value) => !/^([01]\\d|2[0-3]):[0-5]\\d$/.test(value))) {
          errorBox.textContent = 'Pick a time for every slot.';
          errorBox.hidden = false;
          return;
        }
        const unique = [...new Set(values)];
        const button = form.querySelector('button[type="submit"]');
        form.dataset.busy = '1';
        button.disabled = true;
        button.textContent = 'Saving…';
        errorBox.hidden = true;
        try {
          const data = await api('/api/admin/notifications', {
            method: 'POST',
            body: JSON.stringify({ times: unique }),
          });
          inputs.forEach((input, index) => {
            if (data?.times?.[index]) input.value = data.times[index];
          });
          toast(\`Notification times saved for \${data.updated} user\${data.updated === 1 ? '' : 's'}.\`);
        } catch (error) {
          if (error.message !== 'unauthorized') {
            errorBox.textContent = error.message;
            errorBox.hidden = false;
          }
        }
        form.dataset.busy = '';
        button.disabled = false;
        button.textContent = 'Save for all users';
      });
    }

    function wireNotificationTest() {
      const button = document.getElementById('admin-notif-test-btn');
      const errorBox = document.getElementById('admin-notif-test-error');
      const resultBox = document.getElementById('admin-notif-test-result');
      if (!button) return;
      button.addEventListener('click', async () => {
        if (button.dataset.busy === '1') return;
        button.dataset.busy = '1';
        button.disabled = true;
        button.textContent = 'Sending…';
        errorBox.hidden = true;
        resultBox.hidden = true;
        try {
          const data = await api('/api/admin/notifications/test', { method: 'POST', body: '{}' });
          const sent = Number(data?.sent || 0);
          const failed = Number(data?.failed || 0);
          if (!sent) {
            resultBox.textContent = failed
              ? \`No test notification went out. \${failed} failed.\`
              : 'No registered browser or Android devices yet.';
          } else {
            const iosCount = Number(data.ios || 0);
            resultBox.textContent = \`Test sent to \${sent} device\${sent === 1 ? '' : 's'} (browser \${data.web || 0}, Android \${data.android || 0}\${iosCount ? \`, iOS \${iosCount}\` : ''})\${failed ? \`, \${failed} failed\` : ''}.\`;
          }
          resultBox.hidden = false;
        } catch (error) {
          if (error.message !== 'unauthorized') {
            errorBox.textContent = error.message || 'Could not send the test notification.';
            errorBox.hidden = false;
          }
        }
        button.dataset.busy = '';
        button.disabled = false;
        button.textContent = 'Send test notification';
      });
    }

    function wirePasswordForm(close) {
      const form = document.getElementById('admin-pass-form');
      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const next = String(fd.get('next') || '');
        if (next !== String(fd.get('repeat') || '')) { toast('The new passwords do not match.'); return; }
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        try {
          await api('/api/admin/password', {
            method: 'POST',
            body: JSON.stringify({ current_password: fd.get('current'), new_password: next }),
          });
          form.reset();
          toast('Admin password changed.');
        } catch (error) {
          if (error.message !== 'unauthorized') toast(error.message);
        }
        button.disabled = false;
      });
    }

    function planRequestCard(order, showUser = false, manage = false) {
      const pending = order.status === 'pending';
      const method = String(order.payment_method || '').toLowerCase();
      const methodLabel = method === 'bkash' ? 'bKash' : method === 'nagad' ? 'Nagad' : method === 'bank' ? 'Bank' : (order.payment_method || '—');
      const statusClass = order.status === 'approved' ? 'pill-on' : order.status === 'rejected' ? 'pill-off' : pending ? 'pill-admin' : 'pill-user';
      const actionButtons = [];
      if (pending) {
        actionButtons.push(\`<button class="btn sm primary" type="button" data-order-action="approve" data-user-action="approve" data-user-order="\${escapeHtml(order.id)}" data-order-id="\${escapeHtml(order.id)}">Approve</button>\`);
        actionButtons.push(\`<button class="btn sm" type="button" data-order-action="reject" data-user-action="reject" data-user-order="\${escapeHtml(order.id)}" data-order-id="\${escapeHtml(order.id)}">Reject</button>\`);
      }
      if (manage && order.status === 'approved') {
        actionButtons.push(\`<button class="btn sm" type="button" data-revoke-plan="\${escapeHtml(order.user_id || '')}">Revoke plan</button>\`);
      }
      if (manage) {
        actionButtons.push(\`<button class="btn sm danger" type="button" data-delete-order="\${escapeHtml(order.id)}">Delete request</button>\`);
      }
      const actions = actionButtons.length ? \`<div class="plan-request-actions">\${actionButtons.join('')}</div>\` : '';
      return \`
        <div class="plan-request-row \${pending ? 'is-pending' : ''}">
          <div class="plan-request-main">
            <div class="plan-request-top">
              <strong>\${escapeHtml(order.name_en || order.plan_code || 'Plan')}</strong>
              <span class="pill \${statusClass}">\${escapeHtml(order.status || 'pending')}</span>
              <span class="pill pill-user pay-method">\${escapeHtml(methodLabel)}</span>
              <span style="font-size:12px;color:var(--text-tertiary)">\${escapeHtml(when(order.created_at))}</span>
            </div>
            \${showUser ? \`<div style="font-size:12px;color:var(--text-secondary);overflow-wrap:anywhere">\${escapeHtml(order.user_email || order.user_name || order.user_id || '')}</div>\` : ''}
            <div class="plan-request-meta">
              <span><small>Amount & duration</small>\${escapeHtml(money(order.amount_minor, order.currency || 'BDT'))} · \${Number(order.duration_days || 30)} days</span>
              <span><small>\${escapeHtml(method === 'bank' ? 'Sender account' : methodLabel + ' number')}</small>\${escapeHtml(order.sender_number || '—')}</span>
              <span><small>Transaction ID</small>\${escapeHtml(order.transaction_id || '—')}</span>
              <span><small>Request ID</small>\${escapeHtml(order.id || '—')}</span>
              \${order.admin_note ? \`<span><small>Admin note</small>\${escapeHtml(order.admin_note)}</span>\` : ''}
            </div>
          </div>
          \${actions}
        </div>\`;
    }

    async function renderOverview() {
      const [overview, users, mail, subs] = await Promise.all([
        api('/api/admin/overview'),
        api('/api/admin/users'),
        api('/api/admin/mail').catch(() => null),
        api('/api/admin/subscriptions').catch(() => ({ plans: [], subscriptions: [], orders: [] })),
      ]);
      paintMailTag(mail);
      const plans = subs.plans || [];
      const subscriptions = subs.subscriptions || [];
      const orders = subs.orders || [];
      const pendingOrders = orders.filter((order) => order.status === 'pending');
      const requestOrders = orders.slice().sort((a, b) => (
        (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)
        || Number(b.created_at || 0) - Number(a.created_at || 0)
      ));

      setHtml(\`
        <div class="admin-head">
          <h1>Admin console</h1>
          <p>Everyone using this WalletPlanner instance, with what they keep in it.</p>
        </div>

        <div class="stat-grid">
          \${statCard({ label: 'People', value: String(overview.total_users), sub: \`\${overview.active_users} active · \${overview.verified_users} verified\`, hero: true })}
          \${statCard({ label: 'Entries', value: String(overview.total_transactions), sub: 'across all ledgers' })}
          \${statCard({ label: 'Tracked volume', value: money(overview.volume_minor), sub: 'income plus expense' })}
          \${statCard({ label: 'Recent sign-ups', value: String(overview.recent_signups.length), sub: 'last five accounts' })}
        </div>

        <section class="panel plan-requests \${pendingOrders.length ? 'has-pending' : ''}">
          <div class="panel-head"><h2>Plan requests</h2><span class="count">\${pendingOrders.length} pending · \${orders.length} total</span></div>
          <div class="panel-body">
            \${requestOrders.length ? requestOrders.slice(0, 60).map((order) => planRequestCard(order, true)).join('') : '<div class="empty-state">No plan requests yet. New payment requests from users will appear here.</div>'}
          </div>
        </section>

        <section class="panel">
          <div class="panel-head">
            <h2>Newest accounts</h2>
            <span class="count">\${overview.recent_signups.length}</span>
          </div>
          <div class="panel-body">
            \${overview.recent_signups.length
              ? overview.recent_signups.map((row) => \`
                <div class="list-row">
                  \${avatar(row)}
                  <span class="grow">
                    <div>\${escapeHtml(row.name || 'Unnamed')}</div>
                    <div class="muted">\${escapeHtml(row.email || '')}</div>
                  </span>
                  <span class="pill \${row.email_verified ? 'pill-on' : 'pill-off'}">\${row.email_verified ? 'verified' : 'unverified'}</span>
                  <span class="pill \${row.role === 'admin' ? 'pill-admin' : 'pill-user'}">\${escapeHtml(row.role)}</span>
                  <span class="muted">\${escapeHtml(when(row.created_at))}</span>
                </div>\`).join('')
              : '<div class="empty-state">No accounts yet.</div>'}
          </div>
        </section>

        <section class="panel">
          <div class="panel-head">
            <h2>All users</h2>
            <span class="count">\${users.length} total</span>
          </div>
          <div class="panel-body">
            \${users.length ? users.map(userRow).join('') : '<div class="empty-state">No accounts yet.</div>'}
          </div>
        </section>

        <div class="stat-grid">
          \${statCard({ label: 'Income logged', value: money(overview.income_minor) })}
          \${statCard({ label: 'Spending logged', value: money(overview.expense_minor) })}
        </div>

        <section class="panel">
          <div class="panel-head"><h2>Plans & pricing</h2><span class="count">\${plans.length} plans</span></div>
          <div class="panel-body">
            \${plans.length ? plans.map((plan) => \`
              <div class="list-row">
                <span class="grow">
                  <div>\${escapeHtml(plan.name_en)} <span class="pill \${Number(plan.is_active) ? 'pill-on' : 'pill-off'}">\${Number(plan.is_active) ? 'active' : 'inactive'}</span></div>
                  <div class="muted">\${escapeHtml(plan.code)} · \${Number(plan.price_minor) ? escapeHtml(money(plan.price_minor, plan.currency || 'BDT')) + ' / ' + Number(plan.billing_days || 30) + ' days' : 'free'} · up to \${Number(plan.max_family_members || 0)} members</div>
                </span>
              </div>\`).join('') : '<div class="empty-state">No plans.</div>'}
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><h2>Active subscriptions</h2><span class="count">\${subscriptions.length} records</span></div>
          <div class="panel-body">
            \${subscriptions.length ? subscriptions.slice(0, 30).map((sub) => \`
              <div class="list-row">
                <span class="grow">
                  <div>\${escapeHtml(sub.user_email || sub.user_name || sub.user_id)} · \${escapeHtml(sub.name_en || sub.plan_code)}</div>
                  <div class="muted">\${escapeHtml(sub.effective_status)} · \${sub.expires_at ? 'expires ' + escapeHtml(when(sub.expires_at)) : 'never expires'}\${sub.payment_ref ? ' · ref ' + escapeHtml(sub.payment_ref) : ''}</div>
                </span>
                <span class="pill \${sub.effective_status === 'active' ? 'pill-on' : sub.effective_status === 'grace' ? 'pill-user' : 'pill-off'}">\${escapeHtml(sub.effective_status)}</span>
              </div>\`).join('') : '<div class="empty-state">No subscriptions yet.</div>'}
          </div>
        </section>
      \`);

      document.querySelectorAll('[data-order-action]').forEach((button) => {
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await api(\`/api/admin/subscription-orders/\${encodeURIComponent(button.dataset.orderId)}\`, {
              method: 'POST',
              body: JSON.stringify({ action: button.dataset.orderAction }),
            });
            toast(button.dataset.orderAction === 'approve' ? 'Order approved. Plan activated.' : 'Order rejected.');
            renderOverview();
          } catch (error) {
            toast(error.message);
            button.disabled = false;
          }
        });
      });
    }

    async function renderUser(id) {
      const [data, subs] = await Promise.all([
        api(\`/api/admin/users/\${encodeURIComponent(id)}/ledger\`),
        api(\`/api/admin/subscriptions?user_id=\${encodeURIComponent(id)}\`).catch(() => ({ plans: [], subscriptions: [], orders: [] })),
      ]);
      const user = data.user;
      const summary = data.summary;
      const currency = user.currency || 'BDT';
      const recent = data.transactions.slice(0, 40);
      const plans = subs.plans || [];
      const grantPlans = plans.filter((plan) => plan.code !== 'free' && plan.code !== 'plan_2');
      if (!grantPlans.length) grantPlans.push({ code: 'family', name_en: 'WalletFamily' });
      const userSubs = subs.subscriptions || [];
      const userOrders = (subs.orders || []).slice().sort((a, b) => (
        (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)
        || Number(b.created_at || 0) - Number(a.created_at || 0)
      ));
      const activeSub = userSubs.find((sub) => sub.effective_status === 'active' || sub.effective_status === 'grace') || userSubs[0] || null;

      setHtml(\`
        <a class="back-link" href="/admin">← All users</a>

        <section class="panel">
          <div class="user-hero">
            \${avatar(user)}
            <div class="who">
              <h1>\${escapeHtml(user.name || 'Unnamed')}</h1>
              <p>\${escapeHtml(user.email || '')} · joined \${escapeHtml(when(user.created_at))}</p>
              <p style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">
                <span class="pill \${user.role === 'admin' ? 'pill-admin' : 'pill-user'}">\${escapeHtml(user.role)}</span>
                <span class="pill \${user.is_active ? 'pill-on' : 'pill-off'}">\${user.is_active ? 'active' : 'paused'}</span>
                <span class="pill \${user.email_verified ? 'pill-on' : 'pill-off'}">\${user.email_verified ? 'email verified' : 'email unverified'}</span>
                <span class="pill pill-user">\${user.google_sub ? 'Google linked' : 'password only'}</span>
              </p>
            </div>
            <div class="actions user-actions">
              <button class="btn sm" type="button" data-role="\${user.role === 'admin' ? 'user' : 'admin'}">
                \${user.role === 'admin' ? 'Make user' : 'Make admin'}
              </button>
              <button class="btn sm \${user.is_active ? '' : 'primary'}" type="button" data-active="\${user.is_active ? 0 : 1}">
                \${user.is_active ? 'Pause account' : 'Reactivate'}
              </button>
              \${user.email_verified ? '' : \`
              <button class="btn sm" type="button" data-send-verify>Send verify mail</button>
              <button class="btn sm" type="button" data-verify>Verify manually</button>
              \`}
              <button class="btn sm danger" type="button" data-delete>
                Delete account
              </button>
            </div>
            \${user.email_verified ? '' : '<p class="verify-note">The verify mail can land in spam. Ask the user to check the spam folder.</p>'}
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><h2>Plan & subscription</h2><span class="count">\${activeSub ? escapeHtml(activeSub.effective_status) : 'free'}</span></div>
          <div class="panel-body" style="display:grid;gap:10px;padding:14px 18px">
            <div class="muted" style="font-size:12px">
              \${activeSub
                ? escapeHtml(activeSub.name_en || activeSub.plan_code) + ' · ' + (activeSub.expires_at ? 'expires ' + escapeHtml(when(activeSub.expires_at)) : 'never expires') + (activeSub.effective_status === 'grace' && activeSub.grace_until ? ' · grace until ' + escapeHtml(when(activeSub.grace_until)) : '')
                : 'Free plan'}
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:end">
              <label class="field" style="min-width:150px"><span class="label">Plan</span>
                <select class="input" id="sub-plan">
                  \${grantPlans.map((plan) => \`<option value="\${escapeHtml(plan.code)}" \${activeSub?.plan_code === plan.code ? 'selected' : ''}>\${escapeHtml(plan.name_en)}\${Number(plan.price_minor) ? ' · ' + escapeHtml(money(plan.price_minor, plan.currency || 'BDT')) : ''}</option>\`).join('')}
                </select>
              </label>
              <label class="field" style="min-width:120px"><span class="label">Duration</span>
                <select class="input" id="sub-days">
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                  <option value="365">365 days</option>
                  <option value="0">Lifetime</option>
                </select>
              </label>
              <label class="field" style="min-width:150px"><span class="label">Payment ref (optional)</span>
                <input class="input" id="sub-ref" placeholder="Order or transaction ID" />
              </label>
              <button class="btn sm primary" type="button" data-sub-grant>Grant / Extend</button>
              <button class="btn sm danger" type="button" data-sub-revoke \${activeSub ? '' : 'disabled'}>Revoke</button>
            </div>
          </div>
        </section>

        <section class="panel plan-requests \${userOrders.some((order) => order.status === 'pending') ? 'has-pending' : ''}">
          <div class="panel-head"><h2>Plan & payment requests</h2><span class="count">\${userOrders.filter((order) => order.status === 'pending').length} pending · \${userOrders.length} total</span></div>
          <div class="panel-body">
            \${userOrders.length ? userOrders.map((order) => planRequestCard(order, false, true)).join('') : '<div class="empty-state">No plan requests from this user yet.</div>'}
          </div>
        </section>

        <div class="stat-grid">
          \${statCard({ label: 'Balance', value: money(summary.balance_minor, currency), sub: 'opening plus net', hero: true })}
          \${statCard({ label: 'Income', value: money(summary.income_minor, currency), sub: \`\${summary.transaction_count} entries\` })}
          \${statCard({ label: 'Spending', value: money(summary.expense_minor, currency), sub: 'all time' })}
          \${statCard({ label: 'Net', value: money(summary.net_minor, currency), sub: 'income minus expense' })}
        </div>

        <section class="panel">
          <div class="panel-head"><h2>Wallets</h2><span class="count">\${data.wallets.length}</span></div>
          <div class="panel-body">
            \${data.wallets.length ? data.wallets.map((wallet) => \`
              <div class="list-row">
                <span class="u-avatar" style="background:\${escapeHtml(wallet.color_hex || 'var(--accent-weak)')}22;color:\${escapeHtml(wallet.color_hex || 'var(--accent-strong)')}">\${escapeHtml((wallet.name || '?').charAt(0).toUpperCase())}</span>
                <span class="grow">
                  <div>\${escapeHtml(wallet.name || 'Wallet')} \${wallet.is_default ? '<span class="pill pill-user">default</span>' : ''}</div>
                  <div class="muted">\${escapeHtml(wallet.type || 'cash')} · opening \${escapeHtml(money(wallet.opening_balance_minor, currency))}</div>
                </span>
                <span class="amount">\${escapeHtml(money(wallet.balance_minor, currency))}</span>
              </div>\`).join('') : '<div class="empty-state">No wallets yet.</div>'}
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><h2>Recent entries</h2><span class="count">showing \${recent.length} of \${data.transactions.length}</span></div>
          <div class="panel-body">
            \${recent.length ? recent.map((row) => \`
              <div class="list-row">
                <span class="grow">
                  <div>\${escapeHtml(row.note || row.category_id || 'Entry')}</div>
                  <div class="muted">\${escapeHtml(new Date(Number(row.transaction_at || row.created_at)).toLocaleDateString())} · \${escapeHtml(row.type)}</div>
                </span>
                \${row.receipt_key ? '<span class="pill pill-user">receipt</span>' : ''}
                <span class="amount \${row.type === 'income' ? 'in' : 'out'}">\${row.type === 'income' ? '+' : '−'}\${escapeHtml(money(row.amount_minor, currency))}</span>
              </div>\`).join('') : '<div class="empty-state">No entries yet.</div>'}
          </div>
        </section>
      \`);

      $('[data-role]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api(\`/api/admin/users/\${encodeURIComponent(id)}\`, { method: 'PATCH', body: JSON.stringify({ role: button.dataset.role }) });
          toast('Role updated.');
          renderUser(id);
        } catch (error) {
          toast(error.message);
          button.disabled = false;
        }
      });

      $('[data-send-verify]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api(\`/api/admin/users/\${encodeURIComponent(id)}/verify-mail\`, { method: 'POST', body: '{}' });
          toast('Verify mail sent. Check the spam folder if it is missing.');
        } catch (error) {
          toast(error.message);
        } finally {
          button.disabled = false;
        }
      });

      $('[data-verify]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api(\`/api/admin/users/\${encodeURIComponent(id)}\`, { method: 'PATCH', body: JSON.stringify({ email_verified: 1 }) });
          toast('Account verified.');
          renderUser(id);
        } catch (error) {
          toast(error.message);
          button.disabled = false;
        }
      });

      $('[data-active]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api(\`/api/admin/users/\${encodeURIComponent(id)}\`, { method: 'PATCH', body: JSON.stringify({ is_active: Number(button.dataset.active) }) });
          toast(Number(button.dataset.active) ? 'Account reactivated.' : 'Account paused.');
          renderUser(id);
        } catch (error) {
          toast(error.message);
          button.disabled = false;
        }
      });

      $('[data-delete]')?.addEventListener('click', () => {
        openDeleteSheet(user, summary, data.wallets.length);
      });

      $('[data-sub-grant]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api('/api/admin/subscriptions', {
            method: 'POST',
            body: JSON.stringify({
              user_id: id,
              plan_code: $('#sub-plan').value,
              duration_days: Number($('#sub-days').value),
              payment_ref: $('#sub-ref').value.trim() || null,
            }),
          });
          toast('Subscription updated.');
          renderUser(id);
        } catch (error) {
          toast(error.message);
          button.disabled = false;
        }
      });

      $('[data-sub-revoke]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api('/api/admin/subscriptions', {
            method: 'POST',
            body: JSON.stringify({ user_id: id, plan_code: 'free', revoke: true }),
          });
          toast('Subscription revoked.');
          renderUser(id);
        } catch (error) {
          toast(error.message);
          button.disabled = false;
        }
      });

      document.querySelectorAll('[data-user-order]').forEach((button) => {
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await api('/api/admin/subscription-orders/' + encodeURIComponent(button.dataset.userOrder), {
              method: 'POST',
              body: JSON.stringify({ action: button.dataset.userAction }),
            });
            toast(button.dataset.userAction === 'approve' ? 'Order approved. Plan activated.' : 'Order rejected.');
            renderUser(id);
          } catch (error) {
            toast(error.message);
            button.disabled = false;
          }
        });
      });

      document.querySelectorAll('[data-revoke-plan]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!window.confirm('Revoke the active paid plan for this user?')) return;
          button.disabled = true;
          try {
            await api('/api/admin/subscriptions', {
              method: 'POST',
              body: JSON.stringify({ user_id: button.dataset.revokePlan, plan_code: 'free', revoke: true }),
            });
            toast('Paid plan revoked.');
            renderUser(id);
          } catch (error) {
            toast(error.message);
            button.disabled = false;
          }
        });
      });

      document.querySelectorAll('[data-delete-order]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!window.confirm('Delete this paid plan request from the database? This cannot be undone.')) return;
          button.disabled = true;
          try {
            await api('/api/admin/subscription-orders/' + encodeURIComponent(button.dataset.deleteOrder), { method: 'DELETE' });
            toast('Plan request deleted from the database.');
            renderUser(id);
          } catch (error) {
            toast(error.message);
            button.disabled = false;
          }
        });
      });
    }

    // Two steps: mail a code to the admin, then remove the account on that code.
    function openDeleteSheet(user, summary, walletCount) {
      if (document.getElementById('admin-sheet')) return;
      const who = user.email || user.name || 'this account';
      const counts = \`\${summary.transaction_count} entries, \${walletCount} wallets\`;
      const { close } = mountSheet({
        title: 'Delete account',
        label: 'Delete account',
        closeLabel: 'Cancel',
        bodyHtml: \`
        <div class="set-block">
          <div class="set-head">
            <h3>\${escapeHtml(user.name || 'Unnamed')}</h3>
            <span class="pill pill-off">permanent</span>
          </div>
          <p class="sheet-note">This removes \${escapeHtml(who)} and every row it owns: \${escapeHtml(counts)}, budgets, goals, settings and receipt files. It cannot be undone.</p>
        </div>
        <div class="set-block" id="delete-step-one">
          <p class="sheet-note">Step 1 of 2. We mail a six-digit code to your admin address <strong>\${escapeHtml(SELF.email)}</strong>. You need it for the next step.</p>
          <div class="mail-actions">
            <button class="btn sm primary" type="button" id="delete-send">Send code</button>
          </div>
          <p class="mail-note" id="delete-send-note"></p>
        </div>
        <div class="set-block" id="delete-step-two" hidden>
          <p class="sheet-note">Step 2 of 2. Type the code from the mail to delete the account.</p>
          <label class="field"><span class="label">Code from the mail</span>
            <input class="input code-input" id="delete-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" aria-label="Six-digit code" /></label>
          <div class="mail-actions">
            <button class="btn sm danger" type="button" id="delete-confirm">Delete permanently</button>
            <button class="btn sm ghost" type="button" id="delete-resend">Send a new code</button>
          </div>
          <p class="mail-note" id="delete-note"></p>
        </div>\`,
      });

      const sendButton = $('#delete-send');
      const sendNote = $('#delete-send-note');
      const resendButton = $('#delete-resend');
      const confirmButton = $('#delete-confirm');
      const codeInput = $('#delete-code');
      const stepTwo = $('#delete-step-two');
      const note = $('#delete-note');

      const say = (text, bad = false) => {
        note.textContent = text;
        note.className = bad ? 'mail-error' : 'mail-note';
      };

      const askForCode = async () => {
        for (const button of [sendButton, resendButton]) {
          button.disabled = true;
          button.textContent = 'Sending…';
        }
        sendNote.className = 'mail-note';
        sendNote.textContent = 'Sending a code…';
        try {
          const data = await api(\`/api/admin/users/\${encodeURIComponent(user.id)}/delete-code\`, { method: 'POST', body: '{}' });
          stepTwo.hidden = false;
          sendNote.textContent = \`Code sent to \${data.to}. It expires in 10 minutes.\`;
          codeInput.focus({ preventScroll: true });
          toast(\`Code sent to \${data.to}.\`);
        } catch (error) {
          if (error.message !== 'unauthorized') {
            sendNote.className = 'mail-error';
            sendNote.textContent = error.message;
          }
        }
        sendButton.textContent = 'Send code';
        resendButton.textContent = 'Send a new code';
        sendButton.disabled = false;
        resendButton.disabled = false;
      };

      sendButton.addEventListener('click', askForCode);
      resendButton.addEventListener('click', askForCode);
      codeInput.addEventListener('input', () => {
        codeInput.value = codeInput.value.replace(/[^0-9]/g, '').slice(0, 6);
      });

      const remove = async () => {
        const code = codeInput.value.trim();
        if (code.length !== 6) { say('Type the six digits from the mail.', true); return; }
        confirmButton.disabled = true;
        resendButton.disabled = true;
        confirmButton.textContent = 'Deleting…';
        try {
          const data = await api(\`/api/admin/users/\${encodeURIComponent(user.id)}\`, {
            method: 'DELETE',
            body: JSON.stringify({ code }),
          });
          close();
          toast(\`\${data.user.email || data.user.name} deleted.\`);
          history.replaceState(null, '', '/admin');
          route();
        } catch (error) {
          if (error.message !== 'unauthorized') say(error.message, true);
          confirmButton.disabled = false;
          resendButton.disabled = false;
          confirmButton.textContent = 'Delete permanently';
        }
      };
      confirmButton.addEventListener('click', remove);
      codeInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') remove(); });
    }

    async function route() {
      const path = location.pathname.replace(/\\/+$/, '') || '/admin';
      api('/api/admin/mail').then(paintMailTag).catch(() => paintMailTag(null));
      try {
        const match = path.match(/^\\/admin\\/users\\/([^/]+)$/);
        if (match) await renderUser(decodeURIComponent(match[1]));
        else await renderOverview();
      } catch (error) {
        if (error.message !== 'unauthorized') {
          setHtml(\`<div class="panel"><div class="empty-state"><h2 style="margin:0 0 6px">Could not load</h2><p>\${escapeHtml(error.message)}</p><a class="btn" href="/admin">Try again</a></div></div>\`);
        }
      }
    }

    function mailReturnToast() {
      const params = new URLSearchParams(location.search);
      const result = params.get('mail');
      if (!result) return;
      if (result === 'connected') toast('Gmail connected. Mail sending works again.');
      else if (result === 'cancelled') toast('Connect cancelled. Nothing changed.');
      else toast(\`Connect failed: \${params.get('reason') || 'unknown reason'}\`);
      history.replaceState(null, '', location.pathname);
    }

    window.addEventListener('popstate', route);
    document.getElementById('admin-settings')?.addEventListener('click', openAdminSettings);
    mailReturnToast();
    route();
  </script>
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
