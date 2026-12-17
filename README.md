<img width="1200" height="630" alt="og-info" src="https://github.com/user-attachments/assets/5821e8e0-d4b3-42a3-adc8-9689402f3fe2" />


# WalletPlanner

An offline-first budget tracker for pocket money, allowances and small monthly budgets.
It answers one question every day: **how much is safe to spend today?**

WalletPlanner is one project with two public faces on the same domain:

| URL | What it is |
| --- | --- |
| `https://walletplanner.pages.dev/` | The web app. Works online and offline. |
| `https://walletplanner.pages.dev/info` | The landing page. Explains the app and how to install it. |
| `https://walletplanner.pages.dev/admin` | The admin console. Only for accounts with the `admin` role. Only available with a Worker backend. |

The app keeps every record in the browser, so it opens and works with no network.
An optional Cloudflare backend adds sign-in, sync between devices and receipt storage.

No framework. No bundler. Plain HTML, CSS and JavaScript on the front.
Cloudflare Pages, Functions, D1 and R2 on the back.

---

## What the app does

- **Daily budget:** Home shows this month's income, spending, what is left, and the safe amount per day.
- **Transactions:** income and expenses with category, wallet, date, note and an optional receipt photo.
- **Wallets:** cash, bKash, Nagad, bank and other accounts, each with its own balance.
- **Categories:** income and expense groups with icons and colours. A default set is created for each new account.
- **Budgets:** a monthly cap per category, with a progress bar and an alert when a cap is close.
- **Goals:** saving targets with a target amount and date. They show on Home.
- **Recurring entries:** rent, bills and salary that repeat each month.
- **Insights:** spending by category, cashflow over the month, and a month picker.
- **Sync:** a delta sync between the browser and D1. Changes made offline wait in a queue and go up when the network returns.
- **Accounts:** email and password, an emailed one-time code to activate, Google sign-in when configured, and account deletion with a code.
- **Themes:** light, dark and auto, plus three full skins — Classic, Glass and Vertex.
- **Install:** the app installs to a phone home screen and runs as a standalone app.
- **Export and import:** a JSON backup of all local records.

## What the landing page does

`/info` is a separate document, not a route of the app. It carries its own CSS and JS.
It explains the app, shows phone screenshots, lists the features, shows a QR code and gives
step-by-step install notes for Android and iPhone. A switch on the page changes it between
English and Bangla, and the choice is remembered in the browser. The "About & install app" links inside the
app open this page in a new window, so the phone browser shows it instead of the app window.

---

## Tech stack

| Layer | Choice |
| --- | --- |
| Front end | Vanilla HTML, CSS and ES modules. No framework, no build step. |
| Routing | `public/js/router.js`, history API, animated page changes. |
| Local data | IndexedDB, one database per signed-in user, plus an outbox queue. |
| Offline shell | Service worker in `public/sw.js`, precached app and landing page. |
| Hosting | Cloudflare Pages, static assets from `webapp/public`. |
| API | Cloudflare Pages Functions, `functions/api/[[path]].js` runs `src/worker.js`. |
| Database | Cloudflare D1 (`DB`, database `wallet-planner-db`), SQL migrations in `webapp/migrations`. |
| Files | Cloudflare R2 (`BUCKET`, bucket `wallet-planner-storage`) for receipts. |
| Mail | Resend API (verified domain) or Gmail API with an OAuth refresh token. One-time codes and admin mail. |
| Auth | JWT session in an HttpOnly cookie, password hashing with PBKDF2, role based access. |
| Type | Manrope, self-hosted in `public/fonts`. |

---

## Repository layout

```text
WalletPlanner/
├── README.md
├── LICENSE                 Proprietary (all rights reserved)
├── DESIGN.md               design system and visual rules
├── AGENTS.md, CLAUDE.md    notes for AI coding agents
└── webapp/                 the deployable project
    ├── public/             static PWA, served as the Pages asset directory
    │   ├── index.html      app shell            -> /
    │   ├── info.html       landing page         -> /info
    │   ├── sw.js           service worker: cache-first shell, network-first /api
    │   ├── manifest.webmanifest
    │   ├── _headers        security headers and CSP
    │   ├── _redirects      unknown paths fall back to the app shell
    │   ├── css/            theme tokens, layout, components, skins, animations
    │   ├── js/             app, boot, router, api, store, db-offline, gestures, motion
    │   ├── js/views/       dashboard, transactions, entry-sheet, budgets, analytics,
    │   │                   settings, auth, onboarding, not-found
    │   ├── icons/ fonts/ img/ screenshots/   assets, OG images, theme previews
    ├── functions/
    │   ├── _middleware.js      security headers on every response
    │   ├── api/[[path]].js     runs src/worker.js for /api/*
    │   └── admin/[[path]].js   serves the admin console to admins only
    ├── private/admin/page.js   admin console markup, kept outside public/
    ├── src/
    │   ├── worker.js           REST API, sync, files, admin routes
    │   ├── auth.js             JWT, password hashing, roles, cookies
    │   ├── otp.js              one-time codes and the mail builder
    │   ├── mail.js             Gmail OAuth, token refresh, mail status
    │   └── security.js         response hardening, CSP nonce
    ├── migrations/             D1 schema and seed rows, 0001 to 0009
    ├── wrangler.jsonc          D1, R2, vars, Pages build output
    └── package.json            dev, check and migrate scripts
```

---

## Run locally

```bash
cd webapp
npm install
npm run db:migrate:local     # apply migrations to the local D1 database
npm run dev                  # wrangler pages dev public
```

Open the URL that wrangler prints in the terminal.

Without mail credentials the one-time code is not sent. It prints in the terminal instead:

```text
[DEV OTP] you@example.com password_reset 482915
```

### Static only, no backend

Serve `webapp/public/` with any static server. Every feature works except sign-in,
sync, receipt upload and the admin console.

```bash
npx serve webapp/public
```

---

## Configuration

Public values live in `webapp/wrangler.jsonc`. Secrets never go in the repository.

| Name | Kind | Needed for |
| --- | --- | --- |
| `SUPPORT_EMAIL` | var | The mail sender and the reply address. |
| `RESEND_API_KEY` | secret | Resend API key for OTP and admin mail. |
| `MAIL_FROM` | var | Verified sender, for example `WalletPlanner <no-reply@yourdomain.com>`. |
| `JWT_SECRET` | secret | Stable sessions. Without it a development secret is used and a warning is logged. |
| `GOOGLE_CLIENT_ID` | secret or var | The "Continue with Google" button on `/auth`. Without it the button is hidden. |
| `GMAIL_CLIENT_ID` | secret | Sending mail through the Gmail API. |
| `GMAIL_CLIENT_SECRET` | secret | Sending mail through the Gmail API. |
| `GMAIL_REFRESH_TOKEN` | secret | Sending mail through the Gmail API. |

```bash
cd webapp
npx wrangler pages secret put JWT_SECRET
npx wrangler pages secret put GOOGLE_CLIENT_ID
npx wrangler pages secret put GMAIL_CLIENT_ID
npx wrangler pages secret put GMAIL_CLIENT_SECRET
npx wrangler pages secret put GMAIL_REFRESH_TOKEN
```

### Better OTP delivery (recommended)

Personal Gmail sending often lands in spam. To fix it properly, send OTP mail
from your own domain through Resend:

1. Add your domain in Resend and create the DNS records it shows (SPF, DKIM and
   the return-path record).
2. Add a DMARC record: `v=DMARC1; p=quarantine; rua=mailto:dmarc@yourdomain.com`.
3. Set the sender variable and secret on the Pages project:

```bash
npx wrangler pages secret put RESEND_API_KEY
npx wrangler pages secret put MAIL_FROM
```

Use a full sender such as `WalletPlanner <no-reply@yourdomain.com>`. When both
are set, OTP mail and admin mail use Resend. Otherwise they fall back to Gmail.

Mail credentials can also be stored in the database through the mail consent flow
(`mail_credentials` table) when Gmail is connected in the admin console.


### Android and iOS app updates

The Android and iOS shells check the latest GitHub release when the app opens.
The web app compares the installed app version with the release tag. If the
release is newer, it shows an update sheet. Android downloads the first `.apk`
asset and opens the system install prompt. iOS opens the latest release page.

To publish an update:

1. Bump the version in `androidapp/pubspec.yaml` (for example `1.1.1+14`) and
   `webapp/package.json` (for example `1.1.1`).
2. Build the arm64 release files (smaller APK; 64-bit Android phones only):
   ```bash
   cd androidapp
   flutter build apk --release --target-platform android-arm64
   flutter build appbundle --release --target-platform android-arm64
   ```
3. Create a GitHub release with tag `v1.1.1` and attach the `.apk` asset named
   `WalletPlanner.Release.v1.1.1.apk`.

The release APK is about 9 MB. It contains one CPU type (`arm64-v8a`), not the
32-bit ARM and x86 copies. Old 32-bit phones and x86 emulators cannot install it.
Native libraries are compressed in the APK and extracted on install.

The app shows **Check for updates** in Settings -> About on Android and iOS.
Apps older than 1.1.0 do not have the native update bridge, so they need one
manual install first.

---

## Database

The schema is built by ordered SQL files in `webapp/migrations`:

| File | Adds |
| --- | --- |
| `0001_init.sql` | wallets, categories, transactions, budgets, budget details, goals, goal details, recurring entries |
| `0002_auth_rbac.sql` | users, sessions, roles and admin access |
| `0003_otp_google.sql` | one-time codes and the Google account link |
| `0004_mail_credentials.sql` | stored Gmail credentials |
| `0005_settings.sql` | per-user settings |
| `0006_login_attempts.sql` | login rate limiting |
| `0007_utility_category.sql` | the utility category seed row |
| `0008_admin_delete_otp.sql` | the admin deletion purpose in `otp_codes` |
| `0009_account_delete_otp.sql` | the self-service deletion purpose in `otp_codes` |

```bash
npm run db:migrate:local     # local D1
npm run db:migrate:remote    # production D1, run before you deploy new code
```

Deletes are soft. A row gets `deleted_at` instead of vanishing, so an offline client can pull
the tombstone and remove its own copy.

---

## API

Every route is on the same origin under `/api`, served by `functions/api/[[path]].js`.

- **Public:** `GET /api/health`, `GET /api/auth/config`, signup, verify-otp, resend-otp, login,
  forgot-password, reset-password, logout, me, Google preview, account deletion codes.
- **Signed in:** categories, transactions, budgets, budget-details, goals, goal-details, wallets,
  recurring, `GET /api/summary?year=&month=`, `GET /api/sync?since=`, `POST /api/sync`,
  `POST /api/files/upload`, `GET|DELETE /api/files/:key`.
- **Admin:** `GET /api/admin/overview`, user list, user edit and delete, a user ledger,
  and an admin deletion code.

Requests carry a Bearer token or the session cookie. Answers use one envelope:
`{ data }` on success and `{ error: { code, message } }` on failure.

---

## Offline and the service worker

`public/sw.js` holds three caches and one version string:

- **Shell cache:** the app page `/`, the landing page `/info`, and every static asset.
  Served cache-first with a background refresh, so the second load is instant.
- **Navigation fallback:** a page load that fails offline returns the cached `/` for app
  routes, and the cached `/info` for `/info` paths. The landing page never falls back to the app.
- **Data cache:** `/api/*` is network-first. When the network fails the last answer is used,
  or a 503 with `code: "offline"`.

Each shell file caches on its own, so one missing file cannot stop the install.
`/index.html` and `/info.html` are not in the list: Pages answers both with a 308 redirect
to `/` and `/info`, and the app only ever asks for those two.

When a new worker takes over, `public/js/app.js` reloads the page once, so an installed
app does not stay on old files.

Browser data lives in IndexedDB. Each user gets a database of their own. A change is written
locally first, added to the outbox, and pushed to D1 when the network is up.

---

## Security

- CSP, `X-Frame-Options: DENY`, `nosniff`, HSTS, a referrer policy and a permissions policy
  in `public/_headers` and in `functions/_middleware.js`.
- The admin console markup lives in `webapp/private`, outside the served folder.
  `functions/admin/[[path]].js` renders it only for a live admin session, with a nonce CSP.
- Passwords are hashed. Sessions are HttpOnly cookies with a token lifetime.
- Login attempts are counted and limited.
- Secrets stay in Cloudflare, not in the repository.

---

## Checks

```bash
cd webapp
npm run check     # node --check on every source, function and public script
```

---

## Deploy

### Pages, from GitHub

1. Push this repository to GitHub.
2. Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git. Pick the repo.
3. Build settings: root directory `webapp`, framework preset `None`, build command empty,
   build output directory `public`.
4. Add the bindings before the first build: D1 variable `DB` → `wallet-planner-db`,
   R2 variable `BUCKET` → `wallet-planner-storage`.
5. Add the secrets listed above.
6. Deploy. The site is live at `https://<project>.pages.dev`.

A Pages build only copies the output folder. If the log shows `wrangler deploy` and
`Missing entry-point to Worker script`, the project is a Worker, not a Pages project.
Delete it and create a Pages project instead.

### Pages, from the CLI

```bash
cd webapp
npx wrangler pages deploy
```

### Separate Worker and static site

`src/worker.js` also runs as a standalone Worker with `wrangler dev` and `wrangler deploy`.
Then serve `public/` on any static host and set the API URL in Settings → Sync.

---

## Use the app

- **Onboarding:** three short slides, then **Get started**.
- **Add an entry:** tap the **+** button in the bottom bar. Pick income or expense, type the
  amount, pick a category and a wallet, then **Save**.
- **Home:** this month totals, what is left, the safe daily amount and your goals.
- **Budget:** set a monthly cap for each category.
- **Insights:** charts of spending and cashflow.
- **Activity:** all entries. Tap one to edit or delete it.
- **Settings** (gear icon): currency, theme style, light or dark, accent colour, export,
  import, sync, account and the install link.

Swipe left and right to move between tabs. Page changes animate; with reduced motion turned
on in the system settings, the animation is skipped.

---

## License

Proprietary. All rights reserved. No copying, redistribution or commercial resale without written permission. See [LICENSE](LICENSE).
