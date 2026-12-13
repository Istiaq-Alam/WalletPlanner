# PocketLedger

Offline-first budget tracker for pocket money, allowances and small monthly budgets.

The web app keeps all data in the browser, so it works with no network. An optional
Cloudflare Worker adds sync between devices and receipt storage.

No framework, no bundler. Plain HTML, CSS and JavaScript.

---

## Repository layout

```text
PocketLedger/
├── webapp/            # The web app. Deploy this folder.
│   ├── public/        # Static PWA: HTML, CSS, JS, icons, fonts, sw.js
│   ├── src/worker.js  # REST API, sync and R2 file handlers
│   ├── migrations/    # Cloudflare D1 schema and seed rows
│   ├── wrangler.jsonc # D1 DB, R2 BUCKET, static assets
│   ├── package.json   # Dev, check, migrate and deploy scripts
│   ├── SPEC.md        # Screens, tables, formulas and API
│   └── README.md      # Full setup and deploy guide
└── app-pwa/           # Android source material (not used at runtime)
    ├── Budget_Planner_*.apk
    ├── decoded_ui/
    └── decoded_src/
```

The app was rebuilt from the Android APK in `app-pwa/`. The decompiled folders are
only reference material. You do not need them to run or deploy the app.

---

## Run locally

```bash
cd webapp
npm install
npx wrangler d1 migrations apply pocketledger-db --local
npm run dev
```

Open `http://localhost:8787`.

The app also runs with no Worker. Serve `webapp/public/` with any static server.
Every feature works except sync and receipt upload.

---

## Deploy

### Cloudflare Workers (app and API together)

```bash
cd webapp
npx wrangler login
npx wrangler d1 create pocketledger-db        # copy database_id into wrangler.jsonc
npx wrangler r2 bucket create pocketledger-storage
npx wrangler d1 migrations apply pocketledger-db --remote
npx wrangler deploy
```

### Cloudflare Pages from GitHub (static app only)

1. Push this repository to GitHub.
2. Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git.
3. Set root directory `webapp`, framework preset `None`, build command empty,
   build output directory `public`.
4. Deploy. The app works offline and without an API. To add sync, deploy the Worker
   and paste its URL in Settings → Sync.

Step-by-step details are in [webapp/README.md](webapp/README.md).

---

## Use the app

- **Onboarding:** three short slides, then **Get started**.
- **Add a transaction:** tap the **+** button in the bottom bar. Pick income or
  expense, type the amount, pick a category and a wallet, then **Save**.
- **Home:** this month totals, what is left, and the safe daily amount.
- **Activity:** all transactions. Tap one to edit or delete it.
- **Budgets:** set a monthly cap for each category.
- **Insights:** charts of spending and cashflow.
- **Settings** (gear icon): currency, theme, accent color, export, import, sync.

---

## Checks

```bash
cd webapp
npm run check                 # syntax check on every JS file
npx wrangler deploy --dry-run # validate the bundle and config
```

---

## License

MIT. See [LICENSE](LICENSE).
