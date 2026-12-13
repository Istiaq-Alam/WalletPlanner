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

export function renderAdminPage({ user, path }) {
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
  <script>
    (function () {
      try {
        var raw = JSON.parse(localStorage.getItem('wp_settings') || '{}');
        var theme = raw.theme || 'auto';
        var dark = theme === 'dark' || (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        document.documentElement.dataset.accent = raw.accent || 'teal';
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
    .stat-card .sub { font-size: 12px; color: var(--text-tertiary); }
    .stat-card.hero { background: var(--accent-gradient); border-color: transparent; color: var(--accent-contrast); }
    .stat-card.hero .label, .stat-card.hero .sub { color: rgba(255, 255, 255, 0.82); }

    .panel { background: var(--surface-card); border: 1px solid var(--border-subtle); border-radius: 20px; box-shadow: var(--shadow-card); overflow: hidden; margin-bottom: 22px; }
    .panel-head { display: flex; align-items: center; gap: 10px; padding: 16px 18px; border-bottom: 1px solid var(--divider); }
    .panel-head h2 { margin: 0; font-size: 15px; font-weight: 700; }
    .panel-head .count { font-size: 12px; color: var(--text-secondary); margin-left: auto; }
    .panel-body { padding: 6px 0; }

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

    .mail-wrap { padding: 16px 18px; display: grid; gap: 12px; }
    .mail-wrap p { margin: 0; font-size: 13px; line-height: 1.55; color: var(--text-secondary); }
    .mail-facts { display: grid; gap: 8px; }
    .mail-fact { display: grid; grid-template-columns: 130px minmax(0, 1fr); gap: 10px; font-size: 13px; align-items: baseline; }
    .mail-fact .k { color: var(--text-tertiary); font-weight: 600; }
    .mail-fact .v { color: var(--text-primary); overflow-wrap: anywhere; }
    @media (max-width: 560px) { .mail-fact { grid-template-columns: 1fr; gap: 2px; } }
    .mail-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .mail-note { font-size: 12px; color: var(--text-tertiary); }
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
  </style>
</head>
<body class="admin-body">
  <header class="admin-top">
    <a class="brand" href="/" aria-label="WalletPlanner home" style="display:flex;align-items:center;gap:9px;text-decoration:none;color:inherit">
      <img src="/icons/logo-128.png" width="28" height="28" alt="" aria-hidden="true" />
      <span class="brand-name">WalletPlanner</span>
    </a>
    <span class="admin-tag">Admin</span>
    <div class="admin-nav">
      <span class="admin-who">${escapeHtml(user.email || '')}</span>
      <a class="btn sm" href="/">Open app</a>
    </div>
  </header>

  <main class="admin-main" id="admin">
    <div class="empty-state">Loading…</div>
  </main>

  <p class="admin-foot">WalletPlanner admin console · data from the same D1 database as the app</p>
  <div class="toast-line" id="toast" role="status" aria-live="polite"></div>

  <script type="module">
    const SELF = ${JSON.stringify({ id: user.id, email: user.email || '', name: user.name || '' })};
    const START = ${JSON.stringify(path)};

    const $ = (sel, root = document) => root.querySelector(sel);
    const setHtml = (html) => { $('#admin').innerHTML = html; };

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
        return (list.find((entry) => entry.id === active) || {}).token || '';
      } catch {
        return '';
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
    function avatar(row, big = false) {
      const letter = escapeHtml((row.name || row.email || '?').charAt(0).toUpperCase());
      const url = typeof row.avatar_url === 'string' && /^https:\/\//.test(row.avatar_url) ? row.avatar_url : '';
      if (!url) return \`<span class="u-avatar\${big ? ' u-avatar-big' : ''}">\${letter}</span>\`;
      return \`<span class="u-avatar\${big ? ' u-avatar-big' : ''}">
        <img src="\${escapeHtml(url)}" alt="\${escapeHtml(row.name || 'Profile')}" loading="lazy" referrerpolicy="no-referrer"
          onerror="this.remove()" />
        <span class="u-avatar-letter">\${letter}</span>
      </span>\`;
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

    function mailPanel(mail) {
      if (!mail) return '';
      const healthy = mail.status === 'ok' && mail.has_token;
      const label = !mail.has_token ? 'no token'
        : mail.status === 'invalid' ? 'needs reconnect'
        : healthy ? 'sending' : mail.status;
      const sourceText = mail.source === 'console' ? 'Connected here by an admin'
        : mail.source === 'secret' ? 'Deployment secret GMAIL_REFRESH_TOKEN'
        : 'Nothing connected yet';

      return \`<section class="panel">
        <div class="panel-head">
          <h2>Mail sending</h2>
          <span class="count"><span class="pill \${healthy ? 'pill-on' : 'pill-off'}">\${escapeHtml(label)}</span></span>
        </div>
        <div class="mail-wrap">
          <p>Account codes and password resets go out through the Gmail API. If the token stops working, connect the Google account again here. No redeploy needed.</p>
          <div class="mail-facts">
            <div class="mail-fact"><span class="k">Token source</span><span class="v">\${escapeHtml(sourceText)}</span></div>
            <div class="mail-fact"><span class="k">Sender account</span><span class="v">\${escapeHtml(mail.account_email || mail.support_email || 'not known yet')}</span></div>
            <div class="mail-fact"><span class="k">Last connected</span><span class="v">\${escapeHtml(when(mail.connected_at))}</span></div>
            <div class="mail-fact"><span class="k">Google client</span><span class="v">\${mail.configured ? 'client id and secret set' : 'client id or secret missing'}</span></div>
            \${mail.last_error ? \`<div class="mail-fact"><span class="k">Last error</span><span class="v mail-error">\${escapeHtml(mail.last_error)}</span></div>\` : ''}
          </div>
          <div class="mail-actions">
            <button class="btn primary sm" type="button" data-mail="connect">\${mail.has_token ? 'Reconnect Gmail' : 'Connect Gmail'}</button>
            <button class="btn sm" type="button" data-mail="test" \${mail.has_token ? '' : 'disabled'}>Send test mail</button>
          </div>
          <p class="mail-note">Add this redirect URI to the Google OAuth client before you connect:</p>
          <div class="code-line">\${escapeHtml(mail.redirect_uri || '')}</div>
        </div>
      </section>\`;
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

    async function renderOverview() {
      const [overview, users, mail] = await Promise.all([
        api('/api/admin/overview'),
        api('/api/admin/users'),
        api('/api/admin/mail').catch(() => null),
      ]);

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

        \${mailPanel(mail)}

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
      \`);

      wireMailButtons(mail);
    }

    async function renderUser(id) {
      const data = await api(\`/api/admin/users/\${encodeURIComponent(id)}/ledger\`);
      const user = data.user;
      const summary = data.summary;
      const currency = user.currency || 'BDT';
      const recent = data.transactions.slice(0, 40);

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
            <div class="actions">
              <button class="btn sm" type="button" data-role="\${user.role === 'admin' ? 'user' : 'admin'}">
                \${user.role === 'admin' ? 'Make user' : 'Make admin'}
              </button>
              <button class="btn sm \${user.is_active ? '' : 'primary'}" type="button" data-active="\${user.is_active ? 0 : 1}">
                \${user.is_active ? 'Pause account' : 'Reactivate'}
              </button>
            </div>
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
                  <div class="muted">\${escapeHtml(wallet.type || 'cash')}</div>
                </span>
                <span class="amount">\${escapeHtml(money(wallet.opening_balance_minor, currency))}</span>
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
    }

    async function route() {
      const path = location.pathname.replace(/\\/+$/, '') || '/admin';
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
    mailReturnToast();
    route();
  </script>
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
