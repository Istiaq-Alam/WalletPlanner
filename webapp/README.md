# WalletPlanner

Offline-first budget tracker for pocket money, allowances and small monthly budgets.
Vanilla HTML, CSS and ES modules on the front. Cloudflare Workers + D1 + R2 on the
back. No framework, no bundler.

The Android APK and its decompiled resources used as the source of truth stay in
`../app-pwa/`. See `SPEC.md` for the screens, tables, formulas and API.

## Run locally

```bash
cd webapp
npm install
npx wrangler d1 migrations apply wallet-planner-db --local
npm run dev            # http://localhost:8787
```

The app works with no Worker at all: serve `public/` with any static server and every
feature except sync and R2 receipts still works.

## Deploy — Cloudflare Pages (pages.dev)

The app runs as a Pages project. Pages serves `public/` and runs
`functions/api/[[path]].js` for every `/api/*` call, so the sync API lives on the
same origin. D1 database: `wallet-planner-db`, id `56bceb7b-701e-4d42-af2a-98291da6fdef`
(schema already applied with `wrangler d1 migrations apply --remote`).

### From GitHub (Pages build)

1. Push this repository to GitHub (`Istiaq-Alam/Wallet-planner`).
2. Dashboard → Workers & Pages → Create → Pages → Connect to Git. Pick the repo
   and name the Pages project `wallet-planner`.
3. Build settings:
   - Root directory: `webapp`
   - Framework preset: `None`
   - Build command: *(empty)*
   - Build output directory: `public`
4. Settings → Bindings → add **D1 database**: variable name `DB`,
database `wallet-planner-db`. Do this before the first build if the build log says
the binding is missing.
5. Deploy. The site is live at `https://<project>.pages.dev`.

If the build log shows `Executing user deploy command: npx wrangler deploy` and then
`Missing entry-point to Worker script or to assets directory`, the project is a
**Worker** (Workers Builds), not a Pages project. A Worker has no pages.dev address.
Delete that project and create a Pages project as above. A Pages build never runs
`wrangler deploy`; it only copies the build output directory.

### From the CLI

```bash
cd webapp
npx wrangler pages deploy          # builds functions/ and uploads public/
```

Receipts use R2. Bucket `wallet-planner-storage` is bound as `BUCKET` in
`wrangler.jsonc`, so a Pages build picks the binding up on its own. Objects are
stored as `receipts/<date>/<uuid>-<name>` and are served from `/api/files/<key>`.
If uploads answer 503 with code `no_storage`, the binding is missing on the Pages
project: Settings → Bindings → add **R2 bucket**, variable name `BUCKET`, bucket
`wallet-planner-storage`.

Leave Settings → Sync empty: the app calls `/api` on its own origin. Set an API URL
there only if you later move the API to a separate Worker.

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
  functions/api/     Pages Function that runs worker.js on /api/*
  migrations/        D1 schema and seed rows
  wrangler.jsonc     D1 DB, R2 BUCKET, assets
  SPEC.md            reverse-engineered specification
```
