# PocketLedger

Offline-first budget tracker for pocket money, allowances and small monthly budgets.
Vanilla HTML, CSS and ES modules on the front. Cloudflare Workers + D1 + R2 on the
back. No framework, no bundler.

The Android APK and its decompiled resources used as the source of truth stay in
`../app-pwa/`. See `SPEC.md` for the screens, tables, formulas and API.

## Run locally

```bash
cd webapp
npm install
npx wrangler d1 migrations apply pocketledger-db --local
npm run dev            # http://localhost:8787
```

The app works with no Worker at all: serve `public/` with any static server and every
feature except sync and R2 receipts still works.

## Deploy

### Option A — Workers with static assets (one deploy, API included)

```bash
cd webapp
npx wrangler login
npx wrangler d1 create pocketledger-db        # copy database_id into wrangler.jsonc
npx wrangler r2 bucket create pocketledger-storage
npx wrangler d1 migrations apply pocketledger-db --remote
npx wrangler secret put API_TOKEN             # optional shared token
npx wrangler deploy
```

### Option B — Cloudflare Pages from GitHub (static app only)

1. Push this repository to GitHub.
2. Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git.
3. Build settings:
   - Root directory: `webapp`
   - Framework preset: `None`
   - Build command: *(empty)*
   - Build output directory: `public`
4. Deploy. Pages serves the PWA; `/api/*` calls return 404 until you also deploy the
   Worker and set its URL in Settings → Sync.

### Option C — Workers Builds from GitHub

Connect the repo, set root directory `webapp`, build command `npm install`, deploy
command `npx wrangler deploy`. Add the D1 `database_id` and create the R2 bucket first.

After deploying, open the site, finish onboarding, then paste the Worker URL in
Settings → Sync. Set the same `API_TOKEN` there if the Worker uses one.

## Checks

```bash
npm run check                                    # node --check on every JS file
npm run db:migrate:local                         # apply migrations to local D1
npx wrangler deploy --dry-run                    # bundle and validate config
```

## Layout

```
webapp/
  public/            static PWA (served as the asset directory)
    css/             theme tokens, layout, components
    js/              app, router, api, db-offline, store, ui
    js/views/        dashboard, transactions, entry-sheet, budgets, analytics, settings
    icons/ fonts/    generated PNG icons, self-hosted Manrope
    sw.js            CacheFirst shell, NetworkFirst /api
  src/worker.js      REST API, sync, R2 files
  migrations/        D1 schema and seed rows
  wrangler.jsonc     D1 DB, R2 BUCKET, assets
  SPEC.md            reverse-engineered specification
```
