# WalletPlanner Full Source Code

## `README.md`

```md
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

## Deploy

### Option A — Workers with static assets (one deploy, API included)

```bash
cd webapp
npx wrangler login
npx wrangler d1 create wallet-planner-db        # copy database_id into wrangler.jsonc
npx wrangler r2 bucket create wallet-planner-storage
npx wrangler d1 migrations apply wallet-planner-db --remote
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

```

## `SPEC.md`

```md
# WalletPlanner — Specification

Derived from the Android app **Budget Planner** (`com.tet.thebudgetingapp.thebudgeting`,
version 1.0.5.1) by reading `app-pwa/decoded_ui` (apktool resources) and
`app-pwa/decoded_src` (jadx sources, including the Room database definition in
`defpackage/py.java`).

The Android app stays untouched in `app-pwa/`. This document describes the PWA in
`webapp/`.

---

## 1. Product summary

WalletPlanner is an offline-first tracker for pocket money, allowances and small
monthly budgets. It has no user account: every record is written to IndexedDB first
and the UI only reads that local mirror. A Cloudflare Worker with D1 is an optional
backup target; R2 stores receipt photos.

Money is stored as **integer minor units** everywhere (DB, API, sync). Formatting to
`1,250.00` happens only in `ui.js`.

---

## 2. Inventory of the Android app

### Screens found in the APK

| Android screen | Purpose | PWA equivalent |
| --- | --- | --- |
| Home / dashboard | Balance, recent entries, budget bars | `views/dashboard.js` |
| Transaction list | History, grouped by date | `views/transactions.js` |
| Add / edit transaction | Amount pad, category grid, date, note, photo | `views/entry-sheet.js` |
| Budgets | Monthly total, per-category caps | `views/budgets.js` |
| Budget detail | Progress and remaining per category | inside `budgets.js` |
| Analytics | Category donut, monthly bars, period switch | `views/analytics.js` |
| Settings | Currency, theme, categories, backup | `views/settings.js` |
| Onboarding | Three welcome slides | `views/onboarding.js` |
| Recurring transactions | Repeat a bill or income | settings list + sheet |

Goals (`goals`, `goal_details`) exist in the APK and in the schema, but are not
surfaced in this version of the UI. They are still synced so no data is lost.

### Tables found in the Room schema

`categories`, `transactions`, `budgets`, `budget_details`, `recurring_transactions`,
`goals`, `goal_details`.

---

## 3. Data model

All tables carry `id TEXT PRIMARY KEY`, `created_at`, `updated_at`, `deleted_at`.
Deletes are soft so an offline client can pull tombstones.

### categories

`id, name, type (income|expense), icon_key, color_hex, is_default`

Seeded: Salary, Pocket Money, Allowance, Gifts In, Food & Drink, Groceries,
Transport, School, Fun & Games, Health, Shopping, Savings.

### wallets

`id, name, type (cash|bank|card|savings), opening_balance_minor, color_hex, is_default`

Added for Task 2 (the APK tracks a single implicit balance). One wallet is the
default and is pre-selected in the entry sheet.

### transactions

`id, type (income|expense), category_id, wallet_id, amount_minor, note, receipt_key,
recurrence_template_id, recurrence_occurrence_date_millis, transaction_at, is_pending`

`transaction_at` is epoch milliseconds. `receipt_key` points to an R2 object
(`receipts/YYYY-MM-DD/uuid-name`) or to a local blob key (`loc_…`).

### budgets

One row per month: `id, amount_minor, month (1-12), year, is_every_month`.
`is_every_month = 1` makes the cap repeat for months without an explicit row.

### budget_details

Per-category cap for a month: `id, category_id, amount_minor, month, year`.
Exact-month only, matching the APK.

### recurring_transactions

`id, type, category_id, amount_minor, note, repeat_type (daily|weekly|monthly|yearly),
repeat_start_date_millis, repeat_end_type, repeat_end_date_millis, repeat_interval,
repeat_week_days, repeat_month_days, last_processed_date_millis`.

### goals / goal_details

Kept for parity: `name, target_amount_minor, saved_amount_minor, start_date_millis,
target_date_millis, icon_key, color_key, funding_type, funding_amount_minor,
is_completed`; details hold contributions and withdrawals.

---

## 4. Business rules

### Balance

```
wallet balance   = opening_balance_minor + Σ(income) − Σ(expense)
total balance    = Σ wallet balance
```

`opening_balance_minor` covers money that existed before tracking started.
Transactions without a wallet do not affect any wallet balance but still affect the
monthly totals.

### Monthly totals

For the month of a date range `[start, end)`:

```
income  = Σ amount_minor where type = 'income'
expense = Σ amount_minor where type = 'expense'
net     = income − expense
```

### Budget progress

```
amount  = every-month row for that month, else exact month row
spent   = Σ expense in the month (category-scoped for budget_details)
remaining = amount − spent
percent   = amount ? spent / amount × 100 : 0
over      = spent > amount
```

An over-budget row is red and shows `Over by X`. Over 85% turns amber.

### Safe to spend

```
target    = month budget, else expected monthly income, else none
remaining = max(target − expense, 0)
daysLeft  = days in month − today's date + 1   (current month, includes today)
daily     = daysLeft > 0 ? floor(remaining / daysLeft) : 0
```

For a past month the daily figure is 0; for a future month `daysLeft` is the whole
month. The card states which target it used so the number is never unexplained.

### Recurring entries

A recurring row describes the schedule. Recording an occurrence creates a normal
transaction with `recurrence_template_id` and advances `last_processed_date_millis`.
Weekly entries use `repeat_week_days`, monthly entries `repeat_month_days`.

### First run

`localStorage.wp_onboarded` gates the app. Until it is `1`, every route renders the
three onboarding slides. Finishing sets the flag and the chosen currency.

---

## 5. Screens and interactions

### Shell

- Top bar: brand, sync chip (On device / Synced / N pending / Offline), settings gear.
- Bottom tab bar: Home, Activity, center `+` FAB, Budgets, Insights.
- FAB opens the entry sheet from any route.
- Skip link to `#view`; `100dvh` layout; safe-area insets on top, tab bar and sheets.

### Dashboard

Hero total balance, month stepper, income/expense stats, safe-to-spend card, budget
preview with progress, recent five entries, wallet lines, install banner, first-run
empty state.

### Activity

Search over notes, type chips, filter sheet (wallet, category, from/to date), entries
grouped by day with a daily net, tap for a detail sheet with receipt, edit and delete.

### Entry sheet

Keypad-style amount input, income/expense toggle, category grid, wallet select, date,
note, optional receipt upload. Edit and delete from the same sheet. Deleting a
transaction deletes its R2 object when one exists.

### Budgets

Month stepper, month cap card with progress and over-budget notice, category caps with
progress and edit/delete, add cap sheet, "how the daily figure works" note.

### Insights

Period chips (this month, last month, 3 months, this year), totals, category donut with
legend, six-month income/expense bars, three plain-language observations.

### Settings

Currency, monthly income, theme (auto/light/dark), accent, wallet manager, category
manager, recurring manager, JSON export/import, CSV export, delete all data, sync URL
and token.

---

## 6. API (Cloudflare Worker)

All endpoints are JSON and live under `/api`. If `API_TOKEN` is set, every request
needs `Authorization: Bearer <token>`.

| Method + path | Notes |
| --- | --- |
| `GET /api/health` | Liveness, no auth data |
| `GET /api/summary?year=&month=&income=` | Balance, income/expense, budget figures, `safe_to_spend_minor`, `safe_to_spend_daily_minor`, `days_left`, `spent_by_category`, `wallets` |
| `GET /api/transactions?type=&category_id=&wallet_id=&from=&to=` | Filters, newest first |
| `POST /api/transactions`, `PUT /api/transactions/:id`, `DELETE /api/transactions/:id` | Validates type, positive amount, category and wallet |
| `GET /api/budgets?year=&month=` | Rows enriched with `spent_minor`, `remaining_minor`, `percentage_used`, `over_budget` |
| `GET /api/budget-details?year=&month=` | Same enrichment, category scoped |
| `GET/POST/PUT/DELETE /api/wallets` | Default wallet is exclusive |
| `GET/POST/PUT/DELETE /api/recurring` | Alias of `recurring_transactions` |
| `GET /api/categories?type=` | Seed categories plus custom |
| `POST /api/files/upload` | Multipart `file` or raw body, max 10 MB, key `receipts/...` |
| `GET /api/files/:key` | Streams the R2 object with its content type |
| `DELETE /api/files/:key` | Receipt keys only |
| `GET /api/sync?since=` | Delta rows for every table plus `server_time` |
| `POST /api/sync` | Batch `{ changes: [{ table, op, data }] }`, 207 when some rows are rejected |

Booleans are stored as 0/1. `updated_at` is set by the server on write.

---

## 7. Offline and sync

- Writes: IndexedDB row → outbox entry (`upsert`/`delete`).
- Reads: always local. `store.js` builds read models from the mirror.
- `syncNow()`:
  1. push up to 100 outbox rows with `POST /api/sync`,
  2. remove accepted rows, keep rejected ones,
  3. pull `GET /api/sync?since=cursor`,
  4. merge by `updated_at` (server wins on ties), store the cursor.
- Offline: entries still save; the chip shows the queue; sync retries on
  `online`, on visibility change, after every write, and on a timer.
- Local receipts are saved as blobs (`files` store) and uploaded when online.

---

## 8. Edge cases

- Zero or negative amounts are rejected with a field error.
- Deleting the last wallet is blocked; deleting a wallet keeps its transactions.
- Deleting a category keeps historical rows; they show as Uncategorised.
- A month with no budget and no income shows "Set income" rather than a fake daily
  figure.
- Future months disable the next-month button once the current month is reached.
- `prefers-reduced-motion` removes transitions; no motion is required to understand a
  screen.
- Import rejects files without a `transactions` array; valid rows merge by id.
- Sync failures never block local writes.

---

## 9. Not implemented

- Goals UI (schema and sync only).
- Server-side scheduled generation of recurring transactions (the client stores the
  schedule; occurrences are recorded manually).
- Multi-user sharing or auth beyond an optional shared token.

```

## `migrations/0001_init.sql`

```sql
-- WalletPlanner D1 schema
-- Mirrors the Budget Planner Android data model (Room tables reverse-engineered
-- from the APK). All money is stored as integers in minor units (cents).
-- The local app mirrors these rows and pulls changes with ?since=<updated_at>.

CREATE TABLE IF NOT EXISTS categories (
  id          TEXT PRIMARY KEY,
  name        TEXT    NOT NULL,
  type        TEXT    NOT NULL,              -- 'income' | 'expense'
  icon_key    TEXT    NOT NULL DEFAULT 'tag',
  color_hex   TEXT    NOT NULL DEFAULT '#2f9e6e',
  is_default  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);

CREATE TABLE IF NOT EXISTS wallets (
  id                      TEXT PRIMARY KEY,
  name                    TEXT    NOT NULL,
  type                    TEXT    NOT NULL DEFAULT 'cash', -- 'cash' | 'bank' | 'card' | 'savings'
  opening_balance_minor   INTEGER NOT NULL DEFAULT 0,
  color_hex               TEXT    NOT NULL DEFAULT '#0f6f5c',
  is_default              INTEGER NOT NULL DEFAULT 0,
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL,
  deleted_at              INTEGER
);

CREATE TABLE IF NOT EXISTS transactions (
  id                              TEXT PRIMARY KEY,
  type                            TEXT    NOT NULL,   -- 'income' | 'expense'
  category_id                     TEXT    NOT NULL,
  wallet_id                       TEXT,
  amount_minor                    INTEGER NOT NULL,
  note                            TEXT,
  receipt_key                     TEXT,
  recurrence_template_id          TEXT,
  recurrence_occurrence_date_millis INTEGER,
  transaction_at                  INTEGER NOT NULL,   -- epoch millis
  is_pending                      INTEGER NOT NULL DEFAULT 0,
  created_at                      INTEGER NOT NULL,
  updated_at                      INTEGER NOT NULL,
  deleted_at                      INTEGER,
  FOREIGN KEY (category_id) REFERENCES categories(id)
);

CREATE TABLE IF NOT EXISTS recurring_transactions (
  id                              TEXT PRIMARY KEY,
  type                            TEXT    NOT NULL,
  category_id                     TEXT    NOT NULL,
  amount_minor                    INTEGER NOT NULL,
  note                            TEXT,
  repeat_type                     TEXT    NOT NULL,   -- 'daily' | 'weekly' | 'monthly' | 'yearly'
  repeat_start_date_millis        INTEGER,
  repeat_end_type                 TEXT,               -- 'never' | 'on_date'
  repeat_end_date_millis          INTEGER,
  repeat_interval                 INTEGER,
  repeat_week_days                TEXT    NOT NULL DEFAULT '',
  repeat_month_days               TEXT    NOT NULL DEFAULT '',
  last_processed_date_millis      INTEGER,
  created_at                      INTEGER NOT NULL,
  updated_at                      INTEGER NOT NULL,
  deleted_at                      INTEGER
);

CREATE TABLE IF NOT EXISTS budgets (
  id              TEXT PRIMARY KEY,
  amount_minor    INTEGER NOT NULL,
  month           INTEGER NOT NULL,      -- 1-12
  year            INTEGER NOT NULL,
  is_every_month  INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);

CREATE TABLE IF NOT EXISTS budget_details (
  id              TEXT PRIMARY KEY,
  category_id     TEXT    NOT NULL,
  amount_minor    INTEGER NOT NULL,
  month           INTEGER NOT NULL,
  year            INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER,
  FOREIGN KEY (category_id) REFERENCES categories(id)
);

CREATE TABLE IF NOT EXISTS goals (
  id                                  TEXT PRIMARY KEY,
  name                                TEXT    NOT NULL,
  target_amount_minor                 INTEGER NOT NULL,
  saved_amount_minor                  INTEGER NOT NULL DEFAULT 0,
  start_date_millis                   INTEGER NOT NULL,
  target_date_millis                  INTEGER NOT NULL,
  icon_key                            TEXT    NOT NULL DEFAULT 'flag',
  color_key                           TEXT    NOT NULL DEFAULT 'green',
  funding_type                        TEXT    NOT NULL DEFAULT 'manual', -- 'manual' | 'fixed' | 'income_percent'
  funding_amount_minor                INTEGER NOT NULL DEFAULT 0,
  auto_contribution_last_processed_year_month_key INTEGER,
  is_force_completed                  INTEGER NOT NULL DEFAULT 0,
  is_completed                        INTEGER NOT NULL DEFAULT 0,
  created_at                          INTEGER NOT NULL,
  updated_at                          INTEGER NOT NULL,
  deleted_at                          INTEGER
);

CREATE TABLE IF NOT EXISTS goal_details (
  id                          TEXT PRIMARY KEY,
  goal_id                     TEXT    NOT NULL,
  amount_minor                INTEGER NOT NULL,
  type                        TEXT    NOT NULL,  -- 'contribution' | 'withdrawal'
  contribution_year_month_key INTEGER,
  is_pending                  INTEGER NOT NULL DEFAULT 0,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL,
  deleted_at                  INTEGER,
  FOREIGN KEY (goal_id) REFERENCES goals(id)
);

-- Keys and indexes used by the list, summary and delta-sync queries.
CREATE INDEX IF NOT EXISTS idx_transactions_at      ON transactions (transaction_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_cat     ON transactions (category_id, transaction_at);
CREATE INDEX IF NOT EXISTS idx_transactions_updated ON transactions (updated_at);
CREATE INDEX IF NOT EXISTS idx_categories_updated   ON categories (updated_at);
CREATE INDEX IF NOT EXISTS idx_wallets_updated      ON wallets (updated_at);
CREATE INDEX IF NOT EXISTS idx_transactions_wallet  ON transactions (wallet_id);
CREATE INDEX IF NOT EXISTS idx_budgets_month        ON budgets (year, month);
CREATE INDEX IF NOT EXISTS idx_budget_details_month ON budget_details (year, month);
CREATE INDEX IF NOT EXISTS idx_goals_updated        ON goals (updated_at);
CREATE INDEX IF NOT EXISTS idx_goal_details_goal    ON goal_details (goal_id);
CREATE INDEX IF NOT EXISTS idx_goal_details_updated ON goal_details (updated_at);

-- Default categories, matching the seed list the Android app ships with.
INSERT OR IGNORE INTO categories
  (id, name, type, icon_key, color_hex, is_default, created_at, updated_at)
VALUES
  ('cat_salary',      'Salary',       'income',  'briefcase',   '#1f7a5a', 1, 0, 0),
  ('cat_pocket',      'Pocket Money', 'income',  'coin',        '#2f9e6e', 1, 0, 0),
  ('cat_allowance',   'Allowance',    'income',  'gift',        '#1c6fa8', 1, 0, 0),
  ('cat_gift_in',     'Gifts In',     'income',  'gift',        '#9a6a12', 1, 0, 0),
  ('cat_food',        'Food & Drink', 'expense', 'cutlery',     '#c2410c', 1, 0, 0),
  ('cat_groceries',   'Groceries',    'expense', 'basket',      '#a16207', 1, 0, 0),
  ('cat_transport',   'Transport',    'expense', 'bus',         '#1d6fb8', 1, 0, 0),
  ('cat_school',      'School',       'expense', 'book',        '#7c5c2e', 1, 0, 0),
  ('cat_fun',         'Fun & Games',  'expense', 'gamepad',     '#b45309', 1, 0, 0),
  ('cat_health',      'Health',       'expense', 'heart',       '#b23a48', 1, 0, 0),
  ('cat_shopping',    'Shopping',     'expense', 'bag',         '#b35c44', 1, 0, 0),
  ('cat_savings',     'Savings',      'expense', 'piggy',       '#0f6f5c', 1, 0, 0);

INSERT OR IGNORE INTO wallets
  (id, name, type, opening_balance_minor, color_hex, is_default, created_at, updated_at)
VALUES
  ('wal_cash', 'Cash', 'cash', 0, '#0f6f5c', 1, 0, 0);

```

## `public/css/app.css`

```css
/* WalletPlanner - application layout and components.
   Mobile first. Breakpoints: <640, 640-1023, >=1024. */

#app { min-height: 100dvh; }

/* ------------------------------- Top bar -------------------------------- */

.topbar {
  position: sticky;
  top: 0;
  z-index: 30;
  padding-top: var(--safe-top);
  background: color-mix(in srgb, var(--bg-primary) 92%, transparent);
  backdrop-filter: blur(14px);
  border-bottom: 1px solid var(--border-subtle);
}
.topbar-inner {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  max-width: var(--content-max);
  margin: 0 auto;
  height: var(--header-h);
  padding: 0 var(--space-4);
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: 800;
  letter-spacing: -0.02em;
  font-size: var(--fs-lg);
  color: var(--text-primary);
  text-decoration: none;
  margin-right: auto;
}
.brand-mark {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--accent-primary);
  color: var(--accent-contrast);
  display: grid;
  place-items: center;
  flex: none;
}
.brand-mark svg { width: 18px; height: 18px; }

.topbar-actions { display: flex; align-items: center; gap: var(--space-1); min-width: 0; }

@media (max-width: 360px) {
  .topbar-inner { gap: 8px; }
  .brand { font-size: 15px; gap: 8px; }
  .brand-mark { width: 30px; height: 30px; }
  .sync-chip { padding: 6px 8px; }
  #sync-label { display: none; }
}

.icon-btn {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  transition: background var(--dur-base) var(--ease-out), color var(--dur-base) var(--ease-out);
}
.icon-btn:hover { background: var(--surface-muted); color: var(--text-primary); }
.icon-btn:active { transform: scale(0.96); }
.icon-btn[aria-current='page'] { color: var(--accent-primary); background: var(--accent-weak); }

.sync-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: var(--fs-xs);
  font-weight: 600;
  white-space: nowrap;
}
.sync-chip .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--income-color); }
.sync-chip[data-state='offline'] .dot { background: var(--warning-color); }
.sync-chip[data-state='pending'] .dot { background: var(--warning-color); }
.sync-chip[data-state='syncing'] .dot { background: var(--accent-primary); animation: pulse 1.1s var(--ease-out) infinite; }
.sync-chip[data-state='error'] .dot { background: var(--expense-color); }

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}

/* -------------------------------- Layout -------------------------------- */

.view {
  max-width: var(--content-max);
  margin: 0 auto;
  padding: var(--space-4) var(--space-4) calc(var(--tabbar-h) + var(--safe-bottom) + var(--space-6));
  animation: view-in var(--dur-slow) var(--ease-out) both;
}
@keyframes view-in {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: none; }
}

.stack-xs > * + * { margin-top: var(--space-1); }
.stack-sm > * + * { margin-top: var(--space-2); }
.stack-md > * + * { margin-top: var(--space-4); }
.stack-lg > * + * { margin-top: var(--space-5); }

.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-4);
}
.page-title { font-size: var(--fs-2xl); font-weight: 800; }
.page-sub { color: var(--text-secondary); font-size: var(--fs-sm); margin-top: var(--space-1); }

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin: var(--space-5) 0 var(--space-3);
}
.section-title { font-size: var(--fs-md); font-weight: 700; }
.section-title .muted { color: var(--text-tertiary); font-weight: 500; margin-left: 6px; }

.link-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  padding: 0 8px;
  margin-right: -8px;
  color: var(--accent-primary);
  font-size: var(--fs-sm);
  font-weight: 600;
  border-radius: var(--radius-sm);
}
.link-btn:hover { background: var(--accent-weak); }

/* -------------------------------- Cards --------------------------------- */

.card {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: var(--space-4);
}
.card-flat { box-shadow: none; }
.card-title {
  font-size: var(--fs-sm);
  font-weight: 700;
  color: var(--text-secondary);
  letter-spacing: 0.01em;
}

/* Hero balance card: flat colour, no gradient */
.hero {
  background: var(--accent-primary);
  color: var(--accent-contrast);
  border-radius: var(--radius-lg);
  padding: var(--space-5) var(--space-4) var(--space-4);
  position: relative;
  overflow: hidden;
}
.hero::after {
  content: '';
  position: absolute;
  right: -56px;
  top: -56px;
  width: 168px;
  height: 168px;
  border-radius: 50%;
  border: 22px solid color-mix(in srgb, var(--accent-contrast) 10%, transparent);
  pointer-events: none;
}
.hero-row { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
.hero-label {
  font-size: var(--fs-xs);
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: color-mix(in srgb, var(--accent-contrast) 78%, transparent);
}
.hero-amount {
  font-size: var(--fs-3xl);
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.1;
  margin: var(--space-2) 0 var(--space-1);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.hero-note {
  font-size: var(--fs-sm);
  color: color-mix(in srgb, var(--accent-contrast) 80%, transparent);
}
.hero-actions { display: flex; gap: var(--space-2); margin-top: var(--space-4); position: relative; z-index: 1; }
.hero .btn-ghost {
  background: color-mix(in srgb, var(--accent-contrast) 14%, transparent);
  color: var(--accent-contrast);
  border-color: color-mix(in srgb, var(--accent-contrast) 26%, transparent);
}
.hero .btn-ghost:hover { background: color-mix(in srgb, var(--accent-contrast) 22%, transparent); }

/* Stats */
.stat-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
  margin-top: var(--space-3);
}
.stat {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: var(--space-3);
}
.stat-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-xs);
  font-weight: 600;
  color: var(--text-secondary);
}
.stat-value {
  font-size: var(--fs-lg);
  font-weight: 700;
  margin-top: 2px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.stat-value.income { color: var(--income-color); }
.stat-value.expense { color: var(--expense-color); }

/* Safe to spend */
.safe-card { display: flex; gap: var(--space-4); align-items: center; }
.safe-ring { flex: none; position: relative; width: 84px; height: 84px; }
.safe-ring svg { width: 84px; height: 84px; transform: rotate(-90deg); }
.safe-ring-label {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  text-align: center;
  font-size: var(--fs-md);
  font-weight: 800;
  line-height: 1.1;
}
.safe-copy { min-width: 0; }
.safe-amount { font-size: var(--fs-xl); font-weight: 800; font-variant-numeric: tabular-nums; }
.safe-hint { font-size: var(--fs-sm); color: var(--text-secondary); margin-top: 2px; }
.safe-hint.warn { color: var(--warning-color); }
.safe-hint.bad { color: var(--expense-color); }

/* Progress */
.progress {
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--surface-muted);
  overflow: hidden;
}
.progress-bar {
  height: 100%;
  border-radius: inherit;
  background: var(--accent-primary);
  transform-origin: left;
  transition: transform var(--dur-slow) var(--ease-out);
}
.progress-bar.warn { background: var(--warning-color); }
.progress-bar.bad { background: var(--expense-color); }

.budget-row { display: grid; gap: 6px; padding: var(--space-3) 0; }
.budget-row + .budget-row { border-top: 1px solid var(--border-subtle); }
.budget-line { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 2px var(--space-3); }
.budget-name { font-weight: 600; font-size: var(--fs-sm); display: flex; align-items: center; gap: 8px; min-width: 0; }
.budget-name .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.budget-values { font-size: var(--fs-xs); color: var(--text-secondary); font-variant-numeric: tabular-nums; white-space: nowrap; }
.budget-values .over { color: var(--expense-color); font-weight: 700; }

/* --------------------------- Transaction rows --------------------------- */

.tx-group-label {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-4) 2px var(--space-2);
  font-size: var(--fs-xs);
  font-weight: 700;
  color: var(--text-tertiary);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.tx-list { border-radius: var(--radius-lg); border: 1px solid var(--border-subtle); background: var(--surface-card); overflow: hidden; }
.tx-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  padding: var(--space-3) var(--space-4);
  min-height: 64px;
  text-align: left;
  transition: background var(--dur-base) var(--ease-out);
}
.tx-row:hover { background: var(--surface-muted); }
.tx-row:active { background: var(--bg-sunken); }
.tx-row + .tx-row { border-top: 1px solid var(--border-subtle); }
.tx-main { min-width: 0; flex: 1; }
.tx-title { font-size: var(--fs-sm); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tx-meta { font-size: var(--fs-xs); color: var(--text-secondary); display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.tx-amount { font-size: var(--fs-sm); font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
.tx-amount.income { color: var(--income-color); }
.tx-amount.expense { color: var(--text-primary); }
.tx-receipt { color: var(--text-tertiary); flex: none; }

.avatar {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  flex: none;
}
.avatar svg { width: 20px; height: 20px; }

/* Empty and skeleton */
.empty {
  text-align: center;
  padding: var(--space-6) var(--space-4);
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-lg);
  background: var(--surface-card);
}
.empty-icon {
  width: 52px;
  height: 52px;
  margin: 0 auto var(--space-3);
  border-radius: 14px;
  display: grid;
  place-items: center;
  background: var(--accent-weak);
  color: var(--accent-primary);
}
.empty h3 { font-size: var(--fs-md); }
.empty p { color: var(--text-secondary); font-size: var(--fs-sm); margin: var(--space-1) auto var(--space-4); max-width: 32ch; }

.skeleton {
  background: linear-gradient(90deg, var(--surface-muted) 25%, var(--bg-sunken) 37%, var(--surface-muted) 63%);
  background-size: 400% 100%;
  animation: shimmer 1.4s ease infinite;
  border-radius: var(--radius-sm);
}
@keyframes shimmer {
  from { background-position: 100% 0; }
  to { background-position: 0 0; }
}
.sk-line { height: 12px; }
.sk-block { border-radius: var(--radius-lg); }

/* ------------------------------- Controls ------------------------------- */

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 44px;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: var(--fs-sm);
  font-weight: 600;
  transition: background var(--dur-base) var(--ease-out), transform 120ms var(--ease-out),
    border-color var(--dur-base) var(--ease-out);
}
.btn:hover { background: var(--surface-muted); }
.btn:active { transform: scale(0.98); }
.btn:disabled { opacity: 0.55; cursor: not-allowed; }
.btn.primary { background: var(--accent-primary); border-color: var(--accent-primary); color: var(--accent-contrast); }
.btn.primary:hover { filter: brightness(1.06); }
.btn.ghost { background: transparent; }
.btn.danger { color: var(--danger-color); border-color: color-mix(in srgb, var(--danger-color) 40%, transparent); }
.btn.block { width: 100%; }
.btn.sm { min-height: 36px; padding: 4px 10px; font-size: var(--fs-xs); }

.btn .spinner {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 2px solid currentColor;
  border-top-color: transparent;
  animation: spin 0.7s linear infinite;
}
.btn[aria-busy='true'] { cursor: progress; }
@keyframes spin { to { transform: rotate(360deg); } }

.chips {
  display: flex;
  gap: var(--space-2);
  overflow-x: auto;
  padding: 2px 2px var(--space-1);
  scrollbar-width: none;
}
.chips::-webkit-scrollbar { display: none; }
.chips.wrap { flex-wrap: wrap; overflow: visible; }
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: var(--fs-sm);
  font-weight: 600;
  white-space: nowrap;
}
.chip[aria-pressed='true'] {
  background: var(--accent-primary);
  border-color: var(--accent-primary);
  color: var(--accent-contrast);
}
.chip .count { font-variant-numeric: tabular-nums; opacity: 0.7; }

.segmented {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  background: var(--surface-muted);
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
}
.segmented button {
  min-height: 36px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: var(--fs-sm);
  font-weight: 600;
  color: var(--text-secondary);
}
.segmented button[aria-pressed='true'] {
  background: var(--surface-card);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

/* Forms */
.field { display: grid; gap: 6px; }
.field > .label { font-size: var(--fs-sm); font-weight: 600; color: var(--text-secondary); }
.input, .select, .textarea {
  width: 100%;
  min-height: 48px;
  padding: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-strong);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 16px; /* stops iOS zoom */
  transition: border-color var(--dur-base) var(--ease-out), box-shadow var(--dur-base) var(--ease-out);
}
.input:focus, .select:focus, .textarea:focus {
  outline: none;
  border-color: var(--accent-primary);
  box-shadow: 0 0 0 3px var(--accent-weak);
}
.input::placeholder { color: var(--text-tertiary); }
.textarea { min-height: 76px; resize: vertical; }
.field-error { font-size: var(--fs-xs); color: var(--danger-color); font-weight: 600; }
.field-hint { font-size: var(--fs-xs); color: var(--text-tertiary); }
.form-grid { display: grid; gap: var(--space-3); }
.form-row { display: grid; gap: var(--space-3); }

.search-wrap { position: relative; }
.search-wrap svg { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: var(--text-tertiary); }
.search-wrap .input { padding-left: 40px; }

.switch {
  position: relative;
  width: 48px;
  height: 28px;
  border-radius: var(--radius-pill);
  background: var(--border-strong);
  transition: background var(--dur-base) var(--ease-out);
  flex: none;
}
.switch::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  transition: transform var(--dur-base) var(--ease-out);
}
.switch[aria-checked='true'] { background: var(--accent-primary); }
.switch[aria-checked='true']::after { transform: translateX(20px); }

/* Amount display inside the entry sheet */
.amount-box {
  background: var(--surface-muted);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
  text-align: right;
}
.amount-type {
  display: flex;
  justify-content: space-between;
  font-size: var(--fs-xs);
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-tertiary);
}
.amount-value {
  font-size: var(--fs-3xl);
  font-weight: 800;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  margin-top: 2px;
}
.amount-value.income { color: var(--income-color); }
.amount-value.expense { color: var(--text-primary); }

.keypad {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-2);
}
.key {
  min-height: 52px;
  border-radius: var(--radius-sm);
  background: var(--surface-muted);
  border: 1px solid transparent;
  font-size: var(--fs-xl);
  font-weight: 700;
  color: var(--text-primary);
  transition: background var(--dur-fast) var(--ease-out), transform 120ms var(--ease-out);
}
.key:hover { background: var(--bg-sunken); }
.key:active { transform: translateY(1px); }
.key[data-key='del'] { font-size: var(--fs-md); }
.key[data-key='clear'] { font-size: var(--fs-md); }

/* -------------------------------- Tab bar ------------------------------- */

.tabbar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 40;
  padding: 0 var(--safe-right) var(--safe-bottom) var(--safe-left);
  background: color-mix(in srgb, var(--surface-card) 94%, transparent);
  backdrop-filter: blur(16px);
  border-top: 1px solid var(--border-subtle);
}
.tabbar-inner {
  max-width: 560px;
  margin: 0 auto;
  height: var(--tabbar-h);
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  align-items: center;
  padding: 0 var(--space-2);
}
.tab {
  display: grid;
  justify-items: center;
  gap: 3px;
  min-height: 48px;
  align-content: center;
  color: var(--text-tertiary);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.01em;
  border-radius: var(--radius-sm);
  transition: color var(--dur-base) var(--ease-out);
}
.tab:hover { color: var(--text-primary); }
.tab[aria-current='page'] { color: var(--accent-primary); }
.tab svg { width: 22px; height: 22px; }
.tab-fab-slot { display: grid; place-items: center; }
.fab {
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: var(--accent-primary);
  color: var(--accent-contrast);
  display: grid;
  place-items: center;
  box-shadow: var(--shadow-fab);
  transform: translateY(-12px);
  border: 3px solid var(--surface-card);
  transition: transform var(--dur-base) var(--ease-out), filter var(--dur-base) var(--ease-out);
}
.fab:hover { transform: translateY(-14px) scale(1.04); }
.fab:active { transform: translateY(-10px) scale(0.97); }
.fab svg { width: 26px; height: 26px; }

/* -------------------------------- Sheets -------------------------------- */

.sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: var(--overlay);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  animation: fade-in var(--dur-base) var(--ease-out) both;
}
@keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }
.sheet {
  width: 100%;
  max-width: 520px;
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--surface-elevated);
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
  padding: var(--space-2) var(--space-4) calc(var(--safe-bottom) + var(--space-4));
  box-shadow: var(--shadow-raised);
  animation: sheet-up var(--dur-slow) var(--ease-out) both;
}
@keyframes sheet-up { from { transform: translateY(24px); opacity: 0.4; } to { transform: none; opacity: 1; } }
.sheet::before {
  content: '';
  display: block;
  width: 40px;
  height: 4px;
  border-radius: var(--radius-pill);
  background: var(--border-strong);
  margin: 0 auto var(--space-3);
}
.sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}
.sheet-title { font-size: var(--fs-lg); font-weight: 800; }
.sheet-body > * + * { margin-top: var(--space-3); }
.sheet-actions {
  display: flex;
  gap: var(--space-2);
  justify-content: flex-end;
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-subtle);
}
.sheet-actions .btn { flex: 1; }

/* -------------------------------- Charts -------------------------------- */

.donut-wrap { display: grid; gap: var(--space-4); align-items: center; }
.donut { width: 100%; max-width: 240px; margin: 0 auto; }
.donut-center-value { font-size: 15px; font-weight: 800; fill: var(--text-primary); }
.donut-center-label { font-size: 9px; fill: var(--text-secondary); letter-spacing: 0.06em; text-transform: uppercase; }
.legend { display: grid; gap: var(--space-2); }
.legend-row { display: grid; grid-template-columns: 10px 1fr auto; gap: 10px; align-items: center; font-size: var(--fs-sm); }
.legend-dot { width: 10px; height: 10px; border-radius: 3px; }
.legend-name { color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.legend-value { color: var(--text-secondary); font-variant-numeric: tabular-nums; text-align: right; }

.bar-chart { display: flex; align-items: flex-end; gap: 6px; height: 132px; padding-top: var(--space-2); }
.bar-col { flex: 1; display: grid; align-items: end; gap: 6px; min-width: 0; }
.bar {
  width: 100%;
  min-height: 2px;
  border-radius: 5px 5px 2px 2px;
  background: var(--accent-primary);
  opacity: 0.9;
}
.bar.expense { background: var(--expense-color); }
.bar.income { background: var(--income-color); }
.bar-label { font-size: 10px; color: var(--text-tertiary); text-align: center; white-space: nowrap; overflow: hidden; }
.chart-axis { display: flex; justify-content: space-between; font-size: 10px; color: var(--text-tertiary); }

/* ------------------------------- Settings ------------------------------- */

.list-card { border-radius: var(--radius-lg); border: 1px solid var(--border-subtle); background: var(--surface-card); overflow: hidden; }
.setting-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 60px;
  padding: var(--space-3) var(--space-4);
  text-align: left;
}
.setting-row + .setting-row { border-top: 1px solid var(--border-subtle); }
.setting-row:hover { background: var(--surface-muted); }
.setting-row .segmented,
.setting-row .swatches { margin-left: auto; }
@media (max-width: 480px) {
  .setting-row.stack { flex-wrap: wrap; }
  .setting-row.stack .setting-main { flex: 1 1 calc(100% - 56px); }
  .setting-row.stack .segmented,
  .setting-row.stack .swatches { flex: 1 1 100%; margin-left: 44px; }
}
.setting-main { min-width: 0; flex: 1; }
.setting-title { display: block; font-size: var(--fs-sm); font-weight: 600; }
.setting-sub { display: block; margin-top: 2px; font-size: var(--fs-xs); color: var(--text-secondary); overflow-wrap: anywhere; }
.setting-value { font-size: var(--fs-sm); color: var(--text-secondary); font-variant-numeric: tabular-nums; }
.setting-icon {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  background: var(--surface-muted);
  color: var(--text-secondary);
  flex: none;
}

/* ------------------------------ Onboarding ------------------------------ */

.onboard {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  max-width: 520px;
  margin: 0 auto;
  padding: calc(var(--safe-top) + var(--space-3)) var(--space-5) calc(var(--safe-bottom) + var(--space-4));
}
.onboard-top { display: flex; align-items: center; justify-content: space-between; min-height: 44px; }
.onboard-skip { min-height: 44px; padding: 0 8px; color: var(--text-secondary); font-weight: 600; font-size: var(--fs-sm); }
.slides { flex: 1; display: grid; align-items: center; padding: var(--space-5) 0; }
.slide { display: none; }
.slide.active { display: block; animation: view-in var(--dur-slow) var(--ease-out) both; }
.slide-art {
  border-radius: var(--radius-lg);
  background: var(--accent-weak);
  padding: var(--space-5) var(--space-4);
  margin-bottom: var(--space-6);
  color: var(--accent-primary);
}
.slide-art svg { width: 100%; height: auto; }
.slide h1 { font-size: var(--fs-3xl); letter-spacing: -0.03em; max-width: 20ch; }
.slide p { color: var(--text-secondary); margin-top: var(--space-3); max-width: 38ch; }
.onboard-foot { display: grid; gap: var(--space-4); }
.dots { display: flex; gap: 8px; justify-content: center; }
.dot-btn { width: 44px; height: 20px; display: grid; place-items: center; }
.dot-btn span { width: 8px; height: 8px; border-radius: var(--radius-pill); background: var(--border-strong); transition: width var(--dur-base) var(--ease-out), background var(--dur-base) var(--ease-out); }
.dot-btn[aria-current='true'] span { width: 22px; background: var(--accent-primary); }

/* --------------------------- Install / offline -------------------------- */

.install-banner {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--accent-weak);
  border: 1px solid color-mix(in srgb, var(--accent-primary) 24%, transparent);
}
.install-banner .main { flex: 1; min-width: 0; }
.install-banner strong { font-size: var(--fs-sm); display: block; }
.install-banner span { font-size: var(--fs-xs); color: var(--text-secondary); }

/* -------------------------------- Toasts -------------------------------- */

.toast-stack {
  position: fixed;
  left: 50%;
  bottom: calc(var(--tabbar-h) + var(--safe-bottom) + 16px);
  transform: translateX(-50%);
  z-index: 80;
  display: grid;
  gap: 8px;
  width: min(92vw, 420px);
  pointer-events: none;
}
.toast {
  background: var(--text-primary);
  color: var(--bg-primary);
  padding: 10px 14px;
  border-radius: var(--radius-sm);
  font-size: var(--fs-sm);
  font-weight: 600;
  text-align: center;
  box-shadow: var(--shadow-raised);
  animation: toast-in var(--dur-slow) var(--ease-out) both;
}
.toast.error { background: var(--danger-color); color: #fff; }
@keyframes toast-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }

/* -------------------------------- Responsive ---------------------------- */

@media (min-width: 640px) {
  .view { padding: var(--space-5) var(--space-5) calc(var(--tabbar-h) + var(--safe-bottom) + var(--space-7)); }
  .hero { padding: var(--space-6) var(--space-5) var(--space-5); }
  .hero-amount { font-size: 44px; }
  .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .donut-wrap { grid-template-columns: 240px 1fr; }
  .form-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .sheet { border-radius: var(--radius-lg); margin-bottom: 24px; }
  .sheet-backdrop { align-items: center; }
  .tabbar-inner { max-width: 640px; }
}

@media (min-width: 1024px) {
  .view { padding-top: var(--space-6); }
  .view-home {
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) minmax(300px, 1fr);
    gap: var(--space-6);
    align-items: start;
  }
  .view-home > * { min-width: 0; }
  .view-split {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) minmax(320px, 1fr);
    gap: var(--space-6);
    align-items: start;
  }
  .view-split > * { min-width: 0; }
  .hero-amount { font-size: 40px; }
  .tabbar-inner { max-width: 720px; }
}

@media (min-width: 640px) and (max-width: 1023px) {
  .view-home .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (prefers-reduced-motion: reduce) {
  .view, .slide.active, .sheet, .sheet-backdrop, .toast { animation: none; }
}

/* --------------------------------- Extras -------------------------------- */

.muted-text { color: var(--text-secondary); font-size: var(--fs-sm); }

.skeleton-card { display: grid; gap: var(--space-3); }
.skeleton-row { display: flex; align-items: center; gap: var(--space-3); }

.receipt-preview { display: flex; align-items: center; gap: var(--space-3); }
.receipt-preview img {
  width: 64px;
  height: 64px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
}
.receipt-image {
  width: 100%;
  max-height: 280px;
  object-fit: contain;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--surface-muted);
}

.page-head .segmented button:disabled { opacity: 0.4; cursor: not-allowed; }

.settings-section-title {
  font-size: var(--fs-xs);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--text-tertiary);
  margin: var(--space-5) 0 var(--space-2) 4px;
}

.swatches { display: flex; gap: var(--space-2); }
.swatch {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 2px solid transparent;
  box-shadow: inset 0 0 0 2px var(--surface-card);
}
.swatch[aria-pressed='true'] { border-color: var(--text-primary); }

.notice {
  display: flex;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--warning-weak);
  color: var(--text-primary);
  font-size: var(--fs-sm);
  border: 1px solid color-mix(in srgb, var(--warning-color) 30%, transparent);
}
.notice svg { flex: none; color: var(--warning-color); }

.chart-card { display: grid; gap: var(--space-4); }
.bars-legend { display: flex; gap: var(--space-4); font-size: var(--fs-xs); color: var(--text-secondary); }
.bars-legend span { display: inline-flex; align-items: center; gap: 6px; }
.bars-legend i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }

.period-note { font-size: var(--fs-sm); color: var(--text-secondary); }

@media (min-width: 640px) {
  .form-row.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

/* --------------------------- Onboarding shell --------------------------- */

body.is-onboarding .topbar,
body.is-onboarding .tabbar,
body.is-onboarding .fab { display: none; }

body.is-onboarding .view {
  padding: 0;
  max-width: none;
  min-height: 100dvh;
}

.onboarding-step {
  font-size: var(--fs-xs);
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-tertiary);
  margin-bottom: var(--space-2);
}

.onboard .brand { gap: 8px; font-weight: 800; letter-spacing: -0.01em; }
.onboard .brand-mark { width: 34px; height: 34px; }
.onboard .field { margin-top: var(--space-5); }
.onboard .dots { margin-bottom: var(--space-1); }
.btn.lg { min-height: 52px; padding: 0 20px; font-size: var(--fs-md); border-radius: var(--radius-md); }

```

## `public/css/theme.css`

```css
/* WalletPlanner - design tokens, themes and base element styles.
   Tokens follow the names required by Task.md phase 2. There is no DESIGN.md
   in this repository, so this file is the source of truth for the palette. */

@font-face {
  font-family: 'Manrope';
  src: url('../fonts/manrope-latin.woff2') format('woff2');
  font-weight: 400 800;
  font-style: normal;
  font-display: swap;
  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA,
    U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193,
    U+2212, U+2215, U+FEFF, U+FFFD;
}
@font-face {
  font-family: 'Manrope';
  src: url('../fonts/manrope-latin-ext.woff2') format('woff2');
  font-weight: 400 800;
  font-style: normal;
  font-display: swap;
  unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF,
    U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB,
    U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF;
}

:root {
  color-scheme: light;

  /* Task 2 required tokens */
  --bg-primary: #f4f6f4;
  --surface-card: #ffffff;
  --surface-elevated: #ffffff;
  --accent-primary: #0f6f5c;
  --income-color: #186e3f;
  --expense-color: #b3432b;
  --warning-color: #8a5a00;
  --text-primary: #161c19;
  --text-secondary: #5c6761;
  --border-subtle: #e3e8e4;
  --radius-md: 12px;
  --radius-lg: 16px;

  /* Supporting tokens */
  --bg-sunken: #e9eeea;
  --surface-muted: #f0f4f1;
  --text-tertiary: #7b857f;
  --danger-color: #a42a2a;
  --accent-contrast: #ffffff;
  --accent-weak: #dceee8;
  --income-weak: #e2f2e7;
  --expense-weak: #fbe9e4;
  --warning-weak: #fbf0d8;
  --border-strong: #c9d3cc;
  --overlay: rgba(18, 24, 21, 0.42);
  --shadow-card: 0 1px 2px rgba(18, 24, 21, 0.05);
  --shadow-raised: 0 12px 32px rgba(18, 24, 21, 0.12);
  --shadow-fab: 0 10px 24px rgba(15, 111, 92, 0.32);

  /* Spacing scale (4 / 8 / 12 / 16 / 24 / 32 / 48) */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;
  --space-7: 48px;

  /* Radii */
  --radius-sm: 8px;
  --radius-pill: 999px;

  /* Type scale */
  --font-sans: 'Manrope', system-ui, -apple-system, 'Segoe UI', sans-serif;
  --fs-xs: 12px;
  --fs-sm: 14px;
  --fs-md: 16px;
  --fs-lg: 18px;
  --fs-xl: 20px;
  --fs-2xl: 24px;
  --fs-3xl: 36px;
  --lh-tight: 1.15;
  --lh-body: 1.5;

  /* Motion */
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --dur-fast: 200ms;
  --dur-base: 300ms;
  --dur-slow: 500ms;

  --header-h: 56px;
  --tabbar-h: 64px;
  --safe-top: env(safe-area-inset-top, 0px);
  --safe-bottom: env(safe-area-inset-bottom, 0px);
  --safe-left: env(safe-area-inset-left, 0px);
  --safe-right: env(safe-area-inset-right, 0px);
  --content-max: 1120px;
}

[data-theme='dark'] {
  color-scheme: dark;
  --bg-primary: #131614;
  --surface-card: #1b1f1c;
  --surface-elevated: #222724;
  --surface-muted: #1f2421;
  --bg-sunken: #0f1211;
  --accent-primary: #4ec3a3;
  --accent-contrast: #08140f;
  --accent-weak: #1d3a32;
  --income-color: #63d69b;
  --income-weak: #1b3226;
  --expense-color: #f08b74;
  --expense-weak: #3a231e;
  --warning-color: #e6b95c;
  --warning-weak: #372e1b;
  --danger-color: #f08b8b;
  --text-primary: #eef2ef;
  --text-secondary: #a5b1aa;
  --text-tertiary: #85908a;
  --border-subtle: #2c332f;
  --border-strong: #3a433d;
  --overlay: rgba(0, 0, 0, 0.62);
  --shadow-card: 0 1px 2px rgba(0, 0, 0, 0.4);
  --shadow-raised: 0 14px 36px rgba(0, 0, 0, 0.5);
  --shadow-fab: 0 10px 24px rgba(0, 0, 0, 0.5);
}

/* Accent variants (settings > appearance) */
[data-accent='blue'] { --accent-primary: #1c5fa8; --accent-weak: #dde9f7; }
[data-accent='clay'] { --accent-primary: #a1502f; --accent-weak: #f7e5dc; }
[data-accent='plum'] { --accent-primary: #6d4a7c; --accent-weak: #ede3f1; }
[data-theme='dark'][data-accent='blue'] { --accent-primary: #6aa7e8; --accent-weak: #1b2c3d; }
[data-theme='dark'][data-accent='clay'] { --accent-primary: #e08a63; --accent-weak: #3a271e; }
[data-theme='dark'][data-accent='plum'] { --accent-primary: #b993c9; --accent-weak: #302436; }

*,
*::before,
*::after { box-sizing: border-box; }

html {
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}

body {
  margin: 0;
  min-height: 100dvh;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: var(--fs-md);
  line-height: var(--lh-body);
  -webkit-font-smoothing: antialiased;
  overflow-x: hidden;
}

h1, h2, h3, h4 {
  margin: 0;
  line-height: var(--lh-tight);
  letter-spacing: -0.015em;
  font-weight: 700;
}

p { margin: 0; }

a { color: var(--accent-primary); text-underline-offset: 3px; }

button, input, select, textarea {
  font: inherit;
  color: inherit;
}

button {
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

ul, ol { margin: 0; padding: 0; list-style: none; }

img, svg { display: block; max-width: 100%; }

:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

::selection { background: var(--accent-weak); color: var(--text-primary); }

.sr-only {
  position: absolute;
  width: 1px; height: 1px;
  padding: 0; margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

.skip-link {
  position: absolute;
  left: var(--space-4);
  top: -60px;
  z-index: 100;
  padding: 10px 16px;
  border-radius: var(--radius-sm);
  background: var(--accent-primary);
  color: var(--accent-contrast);
  font-weight: 600;
  text-decoration: none;
  transition: transform var(--dur-base) var(--ease-out);
}
.skip-link:focus { transform: translateY(72px); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    scroll-behavior: auto !important;
  }
}

```

## `public/icons/app-icon.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect width="1024" height="1024" rx="232" fill="#0F6F5C"/>
  <rect x="232" y="288" width="560" height="448" rx="72" fill="none" stroke="#FFFFFF" stroke-width="56"/>
  <path d="M232 424h560" stroke="#FFFFFF" stroke-width="56" stroke-linecap="round"/>
  <path d="M336 616h168" stroke="#FFFFFF" stroke-width="56" stroke-linecap="round"/>
  <circle cx="688" cy="616" r="72" fill="#7BE0C1"/>
  <path d="M688 580v72M664 604h48" stroke="#0F6F5C" stroke-width="26" stroke-linecap="round"/>
</svg>

```

## `public/icons/favicon.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="64" height="64">
  <rect width="1024" height="1024" rx="232" fill="#0F6F5C"/>
  <rect x="232" y="288" width="560" height="448" rx="72" fill="none" stroke="#FFFFFF" stroke-width="56"/>
  <path d="M232 424h560" stroke="#FFFFFF" stroke-width="56" stroke-linecap="round"/>
  <path d="M336 616h168" stroke="#FFFFFF" stroke-width="56" stroke-linecap="round"/>
  <circle cx="688" cy="616" r="72" fill="#7BE0C1"/>
</svg>

```

## `public/icons/maskable.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect width="1024" height="1024" fill="#0F6F5C"/>
  <g transform="translate(512 512) scale(0.72) translate(-512 -512)">
    <rect x="232" y="288" width="560" height="448" rx="72" fill="none" stroke="#FFFFFF" stroke-width="56"/>
    <path d="M232 424h560" stroke="#FFFFFF" stroke-width="56" stroke-linecap="round"/>
    <path d="M336 616h168" stroke="#FFFFFF" stroke-width="56" stroke-linecap="round"/>
    <circle cx="688" cy="616" r="72" fill="#7BE0C1"/>
    <path d="M688 580v72M664 604h48" stroke="#0F6F5C" stroke-width="26" stroke-linecap="round"/>
  </g>
</svg>

```

## `public/index.html`

```html
<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>WalletPlanner - offline budget tracker</title>
  <meta name="description" content="Track spending, plan budgets and see what is safe to spend. WalletPlanner works offline and keeps your data on your device." />
  <meta name="theme-color" content="#f4f6f4" media="(prefers-color-scheme: light)" />
  <meta name="theme-color" content="#131614" media="(prefers-color-scheme: dark)" />
  <meta name="color-scheme" content="light dark" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="WalletPlanner" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="WalletPlanner - offline budget tracker" />
  <meta property="og:description" content="Know what is safe to spend before you spend it. Budgets, wallets and daily totals that work with no connection." />
  <meta property="og:image" content="/icons/og.png" />
  <meta name="twitter:card" content="summary_large_image" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="icon" href="/icons/favicon.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="/icons/icon-192.png" />
  <link rel="preload" href="/fonts/manrope-latin.woff2" as="font" type="font/woff2" crossorigin />
  <link rel="stylesheet" href="/css/theme.css" />
  <link rel="stylesheet" href="/css/app.css" />
  <script>
    // Apply the saved theme before first paint so there is no flash.
    (function () {
      try {
        var raw = JSON.parse(localStorage.getItem('wp_settings') || '{}');
        var theme = raw.theme || 'auto';
        var dark = theme === 'dark' || (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        document.documentElement.dataset.accent = raw.accent || 'teal';
      } catch (e) { /* defaults are already in the markup */ }
    })();
  </script>
</head>
<body>
  <a class="skip-link" href="#view">Skip to content</a>
  <div id="app">
    <header class="topbar" id="topbar">
      <div class="topbar-inner">
        <a class="brand" href="/" data-route="/" aria-label="WalletPlanner home">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 17V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10" />
              <path d="M4 10h16" />
              <path d="M8 14.5h3" />
            </svg>
          </span>
          WalletPlanner
        </a>
        <div class="topbar-actions">
          <button class="sync-chip" id="sync-chip" data-state="pending" type="button" aria-label="Sync status: loading">
            <span class="dot" aria-hidden="true"></span><span id="sync-label">Loading</span>
          </button>
          <a class="icon-btn" href="/settings" data-route="/settings" aria-label="Settings" id="settings-link">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.6 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
            </svg>
          </a>
        </div>
      </div>
    </header>

    <main id="view" class="view" tabindex="-1"></main>

    <nav class="tabbar" aria-label="Primary navigation">
      <div class="tabbar-inner">
        <a class="tab" href="/" data-route="/" data-tab="home">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9.5 21v-6h5v6" /></svg>
          Home
        </a>
        <a class="tab" href="/transactions" data-route="/transactions" data-tab="transactions">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h13" /><path d="M4 12h9" /><path d="M4 17h13" /><path d="m17 7 3 0" /><path d="m17 17 3 0" /></svg>
          Activity
        </a>
        <div class="tab-fab-slot">
          <button class="fab" id="fab" type="button" aria-label="Add a transaction">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
          </button>
        </div>
        <a class="tab" href="/budgets" data-route="/budgets" data-tab="budgets">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9h-9z" /><path d="M14 3.5A9 9 0 0 1 20.5 10H14z" /></svg>
          Budgets
        </a>
        <a class="tab" href="/analytics" data-route="/analytics" data-tab="analytics">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V4" /><path d="M4 20h16" /><path d="M8 17v-5" /><path d="M12.5 17V8" /><path d="M17 17v-7" /></svg>
          Insights
        </a>
      </div>
    </nav>
  </div>

  <noscript>
    <div class="view">
      <div class="empty"><h3>JavaScript is off</h3><p>WalletPlanner stores your ledger in this browser. Turn JavaScript on to use it.</p></div>
    </div>
  </noscript>

  <script type="module" src="/js/app.js"></script>
</body>
</html>

```

## `public/js/api.js`

```js
/**
 * REST client and offline sync engine.
 *
 * - Every UI write goes to IndexedDB first (see db-offline.js).
 * - syncNow() pushes the outbox to /api/sync, then pulls changes since the
 *   stored server cursor. It runs on start, on reconnect, on tab focus and
 *   every 60 seconds.
 */

import {
  TABLES,
  getOutbox,
  removeOutbox,
  getMeta,
  setMeta,
  mergeServerRow,
  getLocalFile,
  deleteLocalFile,
  outboxCount,
} from './db-offline.js';

const TABLE_ORDER = ['categories', 'wallets', 'transactions', 'budgets', 'budget_details', 'goals', 'goal_details', 'recurring_transactions'];
const SYNC_INTERVAL_MS = 60_000;

export function isOnline() {
  return navigator.onLine !== false;
}

export function apiBase() {
  return (localStorage.getItem('wp_api_base') || '').replace(/\/+$/, '');
}

export async function request(path, { method = 'GET', body, form, blob, timeout = 15_000 } = {}) {
  const headers = {};
  const token = localStorage.getItem('wp_api_token');
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) {
    payload = form;
  } else if (blob) {
    payload = blob;
    if (blob.type) headers['content-type'] = blob.type;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      method, headers, body: payload, signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const data = await response.json();
      message = data?.error?.message || message;
    } catch { /* not JSON */ }
    throw new Error(message);
  }
  if (response.status === 204) return null;
  const type = response.headers.get('content-type') || '';
  return type.includes('application/json') ? response.json() : response;
}

function emitSync(detail) {
  window.dispatchEvent(new CustomEvent('wp:sync', { detail }));
}

async function uploadPendingReceipts(changes) {
  for (const change of changes) {
    const data = change.data;
    if (change.table !== 'transactions' || !data || !data.receipt_key) continue;
    if (!data.receipt_key.startsWith('loc_')) continue;
    const local = await getLocalFile(data.receipt_key);
    if (!local) continue;
    const result = await request('/api/files/upload', { blob: local.blob, method: 'POST' });
    const key = result?.data?.key;
    if (key) {
      data.receipt_key = key;
      await deleteLocalFile(local.id);
    }
  }
}

let syncing = null;

export function syncNow({ force = false } = {}) {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const pending = await outboxCount();
      if (!isOnline()) {
        emitSync({ state: 'offline', pending });
        return { skipped: true, pending };
      }
      emitSync({ state: 'syncing', pending });
      const outbox = await getOutbox();
      if (outbox.length) {
        const ordered = outbox.slice().sort((a, b) => {
          const ta = TABLE_ORDER.indexOf(a.table);
          const tb = TABLE_ORDER.indexOf(b.table);
          return ta === tb ? a.seq - b.seq : ta - tb;
        });
        try {
          await uploadPendingReceipts(ordered);
        } catch (error) {
          console.warn('Receipt upload failed, will retry later:', error.message);
        }
        const response = await request('/api/sync', {
          method: 'POST',
          body: { changes: ordered.map(({ table, op, data }) => ({ table, op, data })) },
          timeout: 25_000,
        });
        const applied = new Set((response?.data?.applied || []).map((a) => `${a.table}:${a.id}`));
        const rejected = response?.data?.rejected || [];
        const rejectedKeys = new Set(rejected.map((r) => `${r.table}:${r.id}`));
        const seqs = ordered
          .filter((item) => {
            const id = item.data?.id || item.id;
            // Rejected changes are dropped too: the server already said why,
            // and retrying them forever would jam the queue.
            return applied.has(`${item.table}:${id}`) || rejectedKeys.has(`${item.table}:${id}`);
          })
          .map((item) => item.seq);
        await removeOutbox(seqs);
        if (rejected.length) {
          emitSync({ state: 'error', pending: Math.max(ordered.length - seqs.length, 0), message: rejected[0].error });
        }
      }

      const cursor = (await getMeta('sync_cursor', 0)) || 0;
      const pull = await request(`/api/sync?since=${encodeURIComponent(cursor)}`, { timeout: 25_000 });
      const payload = pull?.data || {};
      for (const table of TABLES) {
        const rows = payload[table] || [];
        for (const row of rows) await mergeServerRow(table, row);
      }
      if (payload.server_time) await setMeta('sync_cursor', payload.server_time);
      await setMeta('last_sync', Date.now());

      const remaining = await outboxCount();
      emitSync({ state: remaining ? 'pending' : 'synced', pending: remaining });
      return { ok: true, pending: remaining, pulled: Object.keys(payload).length };
    } catch (error) {
      const remaining = await outboxCount();
      emitSync({ state: 'error', pending: remaining, message: error.message });
      return { ok: false, error: error.message, pending: remaining };
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

export async function uploadReceipt(blob) {
  const result = await request('/api/files/upload', { method: 'POST', blob });
  return result?.data?.key || null;
}

export async function deleteReceipt(key) {
  if (!key || key.startsWith('loc_')) return;
  try {
    await request(`/api/files/${key}`, { method: 'DELETE' });
  } catch (error) {
    console.warn('Receipt delete failed:', error.message);
  }
}

export function receiptUrl(key) {
  if (!key) return null;
  if (key.startsWith('loc_')) return null;
  return `${apiBase()}/api/files/${key}`;
}

let started = false;
let retryTimer = null;

/** Wait before retrying a queue that is still pending. */
const RETRY_DELAY_MS = 15_000;

export function startSyncLoop() {
  if (started) return;
  started = true;

  const safeSync = () => {
    if (document.visibilityState === 'visible') syncNow();
  };
  window.addEventListener('online', safeSync);
  window.addEventListener('offline', () => emitSync({ state: 'offline', pending: 0 }));
  document.addEventListener('visibilitychange', safeSync);
  window.addEventListener('wp:changed', () => { syncNow(); });
  // Queued changes that could not go up (offline, server down) retry sooner
  // than the regular interval.
  window.addEventListener('wp:sync', (event) => {
    if (!event.detail?.pending || !isOnline()) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(safeSync, RETRY_DELAY_MS);
  });
  setInterval(safeSync, SYNC_INTERVAL_MS);

  outboxCount().then((pending) => emitSync({ state: isOnline() ? 'pending' : 'offline', pending }));
  syncNow();
}

```

## `public/js/app.js`

```js
/**
 * Boot sequence: seed the mirror, paint the shell, start the router and the
 * background sync loop, and keep the topbar honest about offline state.
 */

import { seedDefaults, getSettings, outboxCount, getMeta } from './db-offline.js';
import { startRouter, refresh, navigate } from './router.js';
import { startSyncLoop, isOnline, syncNow } from './api.js';
import { toast } from './ui.js';
import { applyTheme } from './views/settings.js';
import { openEntrySheet } from './views/entry-sheet.js';

async function boot() {
  await seedDefaults();
  applyTheme();
  startRouter();

  const fab = document.getElementById('fab');
  fab?.addEventListener('click', () => openEntrySheet({ type: 'expense' }));

  const chip = document.getElementById('sync-chip');
  chip?.addEventListener('click', async () => {
    if (!getSettings().api_base) {
      navigate('/settings');
      toast('Add a backup server to sync.');
      return;
    }
    const result = await syncNow();
    if (result.ok) toast('Sync complete.');
    else if (!result.skipped) toast(`Sync failed. ${result.error}`, 'error');
  });

  window.addEventListener('wp:changed', () => refresh());
  window.addEventListener('wp:sync', paintSyncState);

  window.addEventListener('online', () => {
    paintSyncState();
    syncNow();
  });
  window.addEventListener('offline', paintSyncState);

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (getSettings().theme === 'auto') applyTheme();
  });

  startSyncLoop();
  paintSyncState();
  window.addEventListener('load', paintSyncState);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('Service worker registration failed', error);
    });
  }

  let installEvent = null;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installEvent = event;
    document.dispatchEvent(new CustomEvent('wp:installable', { detail: event }));
  });
  document.addEventListener('wp:install-request', async () => {
    if (!installEvent) {
      toast('Use your browser menu to add WalletPlanner to the home screen.');
      return;
    }
    installEvent.prompt();
    const choice = await installEvent.userChoice;
    if (choice.outcome === 'accepted') toast('WalletPlanner installed.');
    installEvent = null;
  });
}

async function paintSyncState() {
  const chip = document.getElementById('sync-chip');
  const label = document.getElementById('sync-label');
  if (!chip || !label) return;
  const settings = getSettings();
  const pending = await outboxCount().catch(() => 0);
  const lastSync = await getMeta('last_sync', 0).catch(() => 0);

  if (!isOnline()) {
    chip.dataset.state = 'offline';
    label.textContent = pending ? `${pending} queued` : 'Offline';
    chip.setAttribute('aria-label', `Offline. ${pending} change${pending === 1 ? '' : 's'} waiting to sync.`);
    return;
  }
  if (!settings.api_base) {
    chip.dataset.state = 'local';
    label.textContent = 'On device';
    chip.setAttribute('aria-label', 'Saved on this device. No backup server configured.');
    return;
  }
  if (pending) {
    chip.dataset.state = 'pending';
    label.textContent = `${pending} to sync`;
    chip.setAttribute('aria-label', `${pending} change${pending === 1 ? '' : 's'} waiting to sync. Tap to sync now.`);
    return;
  }
  chip.dataset.state = 'synced';
  label.textContent = lastSync ? 'Synced' : 'Ready';
  chip.setAttribute('aria-label', lastSync ? 'All changes synced.' : 'Ready to sync.');
}

boot().catch((error) => {
  console.error('WalletPlanner failed to start', error);
  const main = document.getElementById('view');
  if (main) {
    main.innerHTML = `<div class="empty" style="margin-top:12vh">
      <h1>WalletPlanner could not start</h1>
      <p>${String(error.message || error)}</p>
      <button class="btn primary" type="button" onclick="location.reload()">Reload</button>
    </div>`;
  }
});

```

## `public/js/db-offline.js`

```js
/**
 * IndexedDB layer for WalletPlanner.
 *
 * The UI always reads from this local mirror, so the app works with no network.
 * Writes update the mirror and append to the `outbox`; api.js flushes the
 * outbox to the Worker and pulls changed rows back down.
 */

export const TABLES = [
  'categories',
  'wallets',
  'transactions',
  'budgets',
  'budget_details',
  'goals',
  'goal_details',
  'recurring_transactions',
];

const DB_NAME = 'wallet-planner';
const DB_VERSION = 2;
const STORES = [...TABLES, 'outbox', 'meta', 'files'];

/** Default categories, identical to the seed rows in migrations/0001_init.sql. */
export const DEFAULT_CATEGORIES = [
  ['cat_salary', 'Salary', 'income', 'briefcase', '#1f7a5a'],
  ['cat_pocket', 'Pocket Money', 'income', 'coin', '#2f9e6e'],
  ['cat_allowance', 'Allowance', 'income', 'gift', '#1c6fa8'],
  ['cat_gift_in', 'Gifts In', 'income', 'gift', '#9a6a12'],
  ['cat_food', 'Food & Drink', 'expense', 'cutlery', '#c2410c'],
  ['cat_groceries', 'Groceries', 'expense', 'basket', '#a16207'],
  ['cat_transport', 'Transport', 'expense', 'bus', '#1d6fb8'],
  ['cat_school', 'School', 'expense', 'book', '#7c5c2e'],
  ['cat_fun', 'Fun & Games', 'expense', 'gamepad', '#b45309'],
  ['cat_health', 'Health', 'expense', 'heart', '#b23a48'],
  ['cat_shopping', 'Shopping', 'expense', 'bag', '#b35c44'],
  ['cat_savings', 'Savings', 'expense', 'piggy', '#0f6f5c'],
];

export const DEFAULT_WALLET = {
  id: 'wal_cash',
  name: 'Cash',
  type: 'cash',
  opening_balance_minor: 0,
  color_hex: '#0f6f5c',
  is_default: 1,
  created_at: 0,
  updated_at: 0,
  deleted_at: null,
};

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store)) {
          const keyPath = store === 'outbox' ? 'seq' : store === 'meta' ? 'key' : 'id';
          db.createObjectStore(store, { keyPath, autoIncrement: store === 'outbox' });
        }
      }
      const transaction = request.transaction;
      const txStore = transaction.objectStore('transactions');
      if (!txStore.indexNames.contains('by_time')) txStore.createIndex('by_time', 'transaction_at');
      if (!txStore.indexNames.contains('by_category')) txStore.createIndex('by_category', 'category_id');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function tx(store, mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const target = Array.isArray(store) ? store.map((s) => transaction.objectStore(s)) : transaction.objectStore(store);
    let result;
    try {
      result = run(target, transaction);
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function getAll(table) {
  const db = await openDb();
  return req(db.transaction(table, 'readonly').objectStore(table).getAll());
}

export async function getRow(table, id) {
  const db = await openDb();
  return req(db.transaction(table, 'readonly').objectStore(table).get(id));
}

/** Write a row locally. Pass {queue:true} to also queue it for the server. */
export async function putRow(table, row, { queue = true, op = 'upsert' } = {}) {
  const record = { ...row };
  const now = Date.now();
  if (!record.id) record.id = `${table.slice(0, 3)}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  if (!record.created_at) record.created_at = now;
  record.updated_at = now;
  await tx(table, 'readwrite', (store) => store.put(record));
  if (queue) await enqueue({ table, op, data: record });
  return record;
}

export async function softDeleteRow(table, id, { queue = true } = {}) {
  const existing = await getRow(table, id);
  if (!existing) return null;
  const record = { ...existing, deleted_at: Date.now(), updated_at: Date.now() };
  await tx(table, 'readwrite', (store) => store.put(record));
  if (queue) await enqueue({ table, op: 'delete', data: { id } });
  return record;
}

/** Rows written by a sync pull must not be queued again. */
export async function mergeServerRow(table, row) {
  const pending = await pendingIds(table);
  if (pending.has(row.id)) return;
  await tx(table, 'readwrite', (store) => store.put(row));
}

async function pendingIds(table) {
  const items = await getAll('outbox');
  const ids = new Set();
  for (const item of items) {
    if (item.table === table && item.data && item.data.id) ids.add(item.data.id);
  }
  return ids;
}

export function enqueue(change) {
  return tx('outbox', 'readwrite', (store) => store.add({ ...change, ts: Date.now() }));
}

export async function getOutbox() {
  const items = await getAll('outbox');
  return items.sort((a, b) => a.seq - b.seq);
}

export async function removeOutbox(seqs) {
  if (!seqs.length) return;
  await tx('outbox', 'readwrite', (store) => {
    for (const seq of seqs) store.delete(seq);
  });
}

export async function outboxCount() {
  const db = await openDb();
  return req(db.transaction('outbox', 'readonly').objectStore('outbox').count());
}

export async function getMeta(key, fallback = null) {
  const row = await (async () => {
    const db = await openDb();
    return req(db.transaction('meta', 'readonly').objectStore('meta').get(key));
  })();
  return row ? row.value : fallback;
}

export async function setMeta(key, value) {
  await tx('meta', 'readwrite', (store) => store.put({ key, value }));
}

/** Receipt blobs that still need an R2 upload. */
export async function saveLocalFile(blob) {
  const id = `loc_${crypto.randomUUID()}`;
  await tx('files', 'readwrite', (store) => store.put({ id, blob, type: blob.type, name: blob.name || 'receipt.jpg' }));
  return id;
}

export async function getLocalFile(id) {
  const db = await openDb();
  return req(db.transaction('files', 'readonly').objectStore('files').get(id));
}

export async function deleteLocalFile(id) {
  await tx('files', 'readwrite', (store) => store.delete(id));
}

/** First-run seed so the app is usable before the first sync. */
export async function seedDefaults() {
  const existing = await getAll('categories');
  if (!existing.length) {
    const now = 0;
    const rows = DEFAULT_CATEGORIES.map(([id, name, type, icon_key, color_hex]) => ({
      id, name, type, icon_key, color_hex, is_default: 1, created_at: now, updated_at: now, deleted_at: null,
    }));
    await tx('categories', 'readwrite', (store) => {
      for (const row of rows) store.put(row);
    });
  }
  const wallets = await getAll('wallets');
  if (!wallets.length) {
    await tx('wallets', 'readwrite', (store) => store.put({ ...DEFAULT_WALLET }));
  }
}

export async function exportAll() {
  const data = {};
  for (const table of TABLES) data[table] = await getAll(table);
  data.exported_at = new Date().toISOString();
  data.app = 'WalletPlanner';
  data.version = 1;
  return data;
}

/* ---------------- Preferences (kept in localStorage for sync access) ------- */

export const DEFAULT_SETTINGS = {
  currency: 'USD',
  locale: 'en-US',
  theme: 'auto',
  accent: 'teal',
  monthly_income_minor: 0,
  api_token: '',
  api_base: '',
};

export function getSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem('wp_settings') || '{}');
    return { ...DEFAULT_SETTINGS, ...raw };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  localStorage.setItem('wp_settings', JSON.stringify(next));
  if ('api_token' in patch) localStorage.setItem('wp_api_token', patch.api_token || '');
  if ('api_base' in patch) localStorage.setItem('wp_api_base', patch.api_base || '');
  return next;
}

export async function importAll(data) {
  for (const table of TABLES) {
    if (!Array.isArray(data[table])) continue;
    for (const row of data[table]) {
      if (row && row.id) await tx(table, 'readwrite', (store) => store.put(row));
    }
  }
}

```

## `public/js/router.js`

```js
/**
 * Tiny History API router. Every view module exports `render(root)`.
 * Unknown paths render the not-found view with a real 404 title.
 */

import { closeSheet } from './ui.js';

const ROUTES = {
  '/': { view: () => import('./views/dashboard.js'), title: 'WalletPlanner · Home' },
  '/transactions': { view: () => import('./views/transactions.js'), title: 'Activity · WalletPlanner' },
  '/budgets': { view: () => import('./views/budgets.js'), title: 'Budgets · WalletPlanner' },
  '/analytics': { view: () => import('./views/analytics.js'), title: 'Insights · WalletPlanner' },
  '/settings': { view: () => import('./views/settings.js'), title: 'Settings · WalletPlanner' },
};

let current = null;
let renderToken = 0;

export function navigate(path, { replace = false } = {}) {
  const url = new URL(path, window.location.origin);
  const target = url.pathname.replace(/\/+$/, '') || '/';
  if (target === current && !replace) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  if (replace) history.replaceState({}, '', target);
  else history.pushState({}, '', target);
  current = target;
  renderRoute(target);
}

export function startRouter() {
  current = window.location.pathname.replace(/\/+$/, '') || '/';
  if (window.location.pathname !== current) history.replaceState({}, '', current);

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target.closest('a[href]');
    if (!anchor) return;
    if (anchor.target && anchor.target !== '_self') return;
    if (anchor.hasAttribute('download')) return;
    const href = anchor.getAttribute('href');
    if (!href || !href.startsWith('/') || href.startsWith('//')) return;
    const url = new URL(href, window.location.origin);
    if (url.origin !== window.location.origin) return;
    event.preventDefault();
    navigate(url.pathname + url.search);
  });

  window.addEventListener('popstate', () => {
    current = window.location.pathname.replace(/\/+$/, '') || '/';
    renderRoute(current);
  });

  renderRoute(current);
}

export async function refresh() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  const route = ROUTES[path];
  if (!route) return;
  if (!onboarded()) {
    const { render } = await import('./views/onboarding.js');
    await render(document.getElementById('view'));
    return;
  }
  const main = document.getElementById('view');
  const { render } = await route.view();
  await render(main);
}

async function renderRoute(path) {
  const main = document.getElementById('view');
  if (!main) return;
  closeSheet();
  document.body.classList.remove('is-onboarding');
  main.setAttribute('aria-busy', 'true');
  const token = ++renderToken;
  window.scrollTo({ top: 0 });

  if (!onboarded()) {
    document.title = 'Welcome · WalletPlanner';
    const { render } = await import('./views/onboarding.js');
    if (token !== renderToken) return;
    await render(main);
    main.removeAttribute('aria-busy');
    return;
  }

  const route = ROUTES[path];
  if (!route) {
    document.title = 'Page not found · WalletPlanner';
    const { render } = await import('./views/not-found.js');
    if (token !== renderToken) return;
    await render(main);
    main.removeAttribute('aria-busy');
    return;
  }

  document.title = route.title;
  try {
    const { render } = await route.view();
    if (token !== renderToken) return;
    await render(main);
    main.removeAttribute('aria-busy');
    syncTabbar(path);
  } catch (error) {
    console.error('View failed to render', error);
    main.innerHTML = `
      <div class="empty">
        <h1>Something went wrong</h1>
        <p>The view could not load. Reloading usually fixes it.</p>
        <button class="btn primary" type="button" onclick="window.location.reload()">Reload</button>
      </div>`;
    main.removeAttribute('aria-busy');
  }
}

function onboarded() {
  return localStorage.getItem('wp_onboarded') === '1';
}

function syncTabbar(path) {
  document.querySelectorAll('[data-tab]').forEach((link) => {
    const tabPath = link.dataset.route || '/';
    const active = tabPath === '/' ? path === '/' : path.startsWith(tabPath);
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

```

## `public/js/store.js`

```js
/**
 * Read models shared by the views.
 *
 * Everything here runs against the local IndexedDB mirror, so it needs no
 * network. Money stays in integer minor units until formatting.
 */

import { getAll, getSettings } from './db-offline.js';
import { monthBounds, sumBy } from './ui.js';

export function live(rows) {
  return (rows || []).filter((row) => !row.deleted_at);
}

export async function loadAll() {
  const [categories, wallets, transactions, budgets, budgetDetails, recurring] = await Promise.all([
    getAll('categories'),
    getAll('wallets'),
    getAll('transactions'),
    getAll('budgets'),
    getAll('budget_details'),
    getAll('recurring_transactions'),
  ]);
  return {
    categories: live(categories).sort((a, b) => a.name.localeCompare(b.name)),
    wallets: live(wallets).sort((a, b) => (b.is_default - a.is_default) || a.name.localeCompare(b.name)),
    transactions: live(transactions),
    budgets: live(budgets),
    budgetDetails: live(budgetDetails),
    recurring: live(recurring),
    settings: getSettings(),
  };
}

export function categoryMap(data) {
  return new Map(data.categories.map((category) => [category.id, category]));
}

export function walletMap(data) {
  return new Map(data.wallets.map((wallet) => [wallet.id, wallet]));
}

export function defaultWallet(data) {
  return data.wallets.find((wallet) => wallet.is_default) || data.wallets[0] || null;
}

export function transactionsBetween(transactions, start, end) {
  return transactions.filter((tx) => tx.transaction_at >= start && tx.transaction_at <= end);
}

export function totals(transactions) {
  return {
    income: sumBy(transactions.filter((tx) => tx.type === 'income'), (tx) => tx.amount_minor),
    expense: sumBy(transactions.filter((tx) => tx.type === 'expense'), (tx) => tx.amount_minor),
    count: transactions.length,
  };
}

/** Balance = opening balances + income - expenses, across every wallet. */
export function walletBalances(data) {
  const byWallet = new Map(data.wallets.map((wallet) => [wallet.id, {
    wallet,
    opening: Number(wallet.opening_balance_minor) || 0,
    income: 0,
    expense: 0,
  }]));
  const unassigned = { wallet: { id: '', name: 'No wallet', color_hex: 'var(--text-tertiary)' }, opening: 0, income: 0, expense: 0 };
  for (const tx of data.transactions) {
    const bucket = byWallet.get(tx.wallet_id) || unassigned;
    if (tx.type === 'income') bucket.income += Number(tx.amount_minor) || 0;
    else bucket.expense += Number(tx.amount_minor) || 0;
  }
  const rows = [...byWallet.values()];
  if (unassigned.income || unassigned.expense) rows.push(unassigned);
  return rows.map((row) => ({ ...row, balance: row.opening + row.income - row.expense }));
}

export function totalBalance(data) {
  return walletBalances(data).reduce((sum, row) => sum + row.balance, 0);
}

export function findOverallBudget(data, year, month) {
  return data.budgets.find((b) => b.year === year && b.month === month)
    || data.budgets.find((b) => b.is_every_month)
    || null;
}

export function categoryBudget(data, categoryId, year, month) {
  return data.budgetDetails.find((detail) => detail.category_id === categoryId && detail.year === year && detail.month === month) || null;
}

/**
 * Budget progress for one month.
 * Category caps come from budget_details (exact month only); the overall cap
 * comes from budgets and may repeat every month.
 */
export function budgetProgress(data, year, month) {
  const { start, end } = monthBounds(year, month);
  const monthTx = transactionsBetween(data.transactions, start, end).filter((tx) => tx.type === 'expense');
  const categorySpent = new Map();
  for (const tx of monthTx) {
    categorySpent.set(tx.category_id, (categorySpent.get(tx.category_id) || 0) + (Number(tx.amount_minor) || 0));
  }
  const categories = categoryMap(data);
  const rows = data.budgetDetails
    .filter((detail) => detail.year === year && detail.month === month)
    .map((detail) => {
      const amount = Number(detail.amount_minor) || 0;
      const spent = categorySpent.get(detail.category_id) || 0;
      return {
        detail,
        category: categories.get(detail.category_id) || { id: detail.category_id, name: 'Uncategorised', color_hex: '#7b857f', icon_key: 'tag' },
        amount,
        spent,
        remaining: amount - spent,
        percent: amount > 0 ? Math.min((spent / amount) * 100, 999) : 0,
        over: spent > amount,
      };
    })
    .sort((a, b) => b.percent - a.percent);

  const overallRow = findOverallBudget(data, year, month);
  const spent = sumBy(monthTx, (tx) => tx.amount_minor);
  const overall = overallRow ? {
    row: overallRow,
    amount: Number(overallRow.amount_minor) || 0,
    spent,
    remaining: (Number(overallRow.amount_minor) || 0) - spent,
    percent: overallRow.amount_minor > 0 ? Math.min((spent / overallRow.amount_minor) * 100, 999) : 0,
    over: spent > Number(overallRow.amount_minor),
    repeats: Boolean(overallRow.is_every_month),
  } : null;

  return { overall, categories: rows, spent, totalCaps: sumBy(rows, (d) => d.amount) };
}

/**
 * Safe to spend: the plan for this month minus what is already spent, spread
 * over the days that are left. The plan is the overall budget for the month,
 * or the expected monthly income when no budget is set.
 */
export function safeToSpend(data, year, month, now = new Date()) {
  const { start, end } = monthBounds(year, month);
  const monthTx = transactionsBetween(data.transactions, start, end);
  const stats = totals(monthTx);
  const budget = findingPlan(data, year, month);
  const monthlyIncome = Number(data.settings.monthly_income_minor) || 0;
  const plan = budget || monthlyIncome;
  const remaining = plan - stats.expense;
  const isCurrentMonth = now.getFullYear() === year && now.getMonth() + 1 === month;
  const daysInMonth = new Date(year, month, 0).getDate();
  const daysLeft = isCurrentMonth ? Math.max(daysInMonth - now.getDate() + 1, 1) : daysInMonth;
  return {
    plan,
    planSource: budget ? 'budget' : monthlyIncome ? 'income' : 'none',
    spent: stats.expense,
    income: stats.income,
    remaining,
    daysLeft,
    daily: plan > 0 ? Math.floor(remaining / daysLeft) : 0,
    over: plan > 0 && remaining < 0,
    percent: plan > 0 ? Math.min((stats.expense / plan) * 100, 100) : 0,
    end,
  };
}

function findingPlan(data, year, month) {
  const overall = findOverallBudget(data, year, month);
  return overall ? Number(overall.amount_minor) || 0 : 0;
}

/** Category spending for a date range, largest first. */
export function spendingByCategory(data, start, end) {
  const categories = categoryMap(data);
  const expenses = transactionsBetween(data.transactions, start, end).filter((tx) => tx.type === 'expense');
  const map = new Map();
  for (const tx of expenses) {
    const entry = map.get(tx.category_id) || { categoryId: tx.category_id, value: 0 };
    entry.value += Number(tx.amount_minor) || 0;
    map.set(tx.category_id, entry);
  }
  return [...map.values()]
    .map((entry) => ({
      ...entry,
      category: categories.get(entry.categoryId) || { name: 'Uncategorised', color_hex: '#7b857f', icon_key: 'tag' },
    }))
    .sort((a, b) => b.value - a.value);
}

/** The last `count` months, oldest first, with income and expense totals. */
export function monthlySeries(transactions, count, now = new Date()) {
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const { start, end } = monthBounds(year, month);
    const stats = totals(transactionsBetween(transactions, start, end));
    out.push({ year, month, label: date.toLocaleString('en', { month: 'short' }), ...stats });
  }
  return out;
}

```

## `public/js/ui.js`

```js
/**
 * Small shared helpers: icons, money/date formatting, toasts and sheets.
 */

import { getSettings } from './db-offline.js';

export const CURRENCIES = [
  { code: 'USD', symbol: '$', label: 'US Dollar', locale: 'en-US', decimals: 2 },
  { code: 'EUR', symbol: '€', label: 'Euro', locale: 'de-DE', decimals: 2 },
  { code: 'GBP', symbol: '£', label: 'British Pound', locale: 'en-GB', decimals: 2 },
  { code: 'INR', symbol: '₹', label: 'Indian Rupee', locale: 'en-IN', decimals: 2 },
  { code: 'BDT', symbol: '৳', label: 'Bangladeshi Taka', locale: 'en-BD', decimals: 2 },
  { code: 'JPY', symbol: '¥', label: 'Japanese Yen', locale: 'ja-JP', decimals: 0 },
  { code: 'IDR', symbol: 'Rp', label: 'Indonesian Rupiah', locale: 'id-ID', decimals: 0 },
  { code: 'PHP', symbol: '₱', label: 'Philippine Peso', locale: 'en-PH', decimals: 2 },
  { code: 'NGN', symbol: '₦', label: 'Nigerian Naira', locale: 'en-NG', decimals: 2 },
  { code: 'BRL', symbol: 'R$', label: 'Brazilian Real', locale: 'pt-BR', decimals: 2 },
  { code: 'AUD', symbol: 'A$', label: 'Australian Dollar', locale: 'en-AU', decimals: 2 },
  { code: 'CAD', symbol: 'C$', label: 'Canadian Dollar', locale: 'en-CA', decimals: 2 },
];

export function currencyInfo(code) {
  return CURRENCIES.find((c) => c.code === code) || CURRENCIES[0];
}

/** minor units (cents) -> display string */
export function fmtMoney(minor, { compact = false } = {}) {
  const settings = getSettings();
  const info = currencyInfo(settings.currency);
  const value = (Number(minor) || 0) / 10 ** info.decimals;
  try {
    return new Intl.NumberFormat(settings.locale || info.locale, {
      style: 'currency',
      currency: info.code,
      minimumFractionDigits: compact ? 0 : info.decimals,
      maximumFractionDigits: compact ? 0 : info.decimals,
      notation: compact ? 'compact' : 'standard',
    }).format(value);
  } catch {
    return `${info.symbol}${value.toFixed(info.decimals)}`;
  }
}

export function currencySymbol() {
  return currencyInfo(getSettings().currency).symbol;
}

/** "12.34" | "$12.34" -> minor units integer */
export function parseAmountToMinor(text) {
  const info = currencyInfo(getSettings().currency);
  const cleaned = String(text ?? '')
    .replace(/[^\d.,-]/g, '')
    .replace(/,/g, '.');
  // Keep only the last decimal separator: "1.234.56" -> "1234.56"
  const parts = cleaned.split('.');
  const normalised = parts.length > 2
    ? `${parts.slice(0, -1).join('')}.${parts.pop()}`
    : cleaned;
  const value = Number(normalised);
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10 ** info.decimals);
}

export function fmtDate(ms, style = 'short') {
  const settings = getSettings();
  const date = new Date(Number(ms) || Date.now());
  try {
    return new Intl.DateTimeFormat(settings.locale, {
      day: '2-digit', month: style === 'long' ? 'long' : 'short',
      year: style === 'long' ? 'numeric' : undefined,
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function fmtDayLabel(ms) {
  const date = new Date(Number(ms) || Date.now());
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, today)) return 'Today';
  if (sameDay(date, yesterday)) return 'Yesterday';
  return fmtDate(ms, 'short');
}

export function monthBounds(year, month) {
  const start = new Date(year, month - 1, 1, 0, 0, 0, 0).getTime();
  const end = new Date(year, month, 0, 23, 59, 59, 999).getTime();
  return { start, end };
}

export function currentMonth() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

export function shiftMonth({ year, month }, delta) {
  const date = new Date(year, month - 1 + delta, 1);
  return { year: date.getFullYear(), month: date.getMonth() + 1 };
}

export function monthKey(ms) {
  const d = new Date(Number(ms));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function sumBy(rows, pick) {
  return rows.reduce((total, row) => total + (Number(pick(row)) || 0), 0);
}

export function spinner() {
  return '<span class="spinner" aria-hidden="true"></span>';
}

/** Toggle a button's busy state: keeps its label and width stable. */
export function setBusy(button, busy, label = 'Saving') {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.innerHTML;
    button.setAttribute('aria-busy', 'true');
    button.disabled = true;
    button.innerHTML = `${spinner()}<span>${escapeHtml(label)}</span>`;
  } else {
    button.removeAttribute('aria-busy');
    button.disabled = false;
    if (button.dataset.label) button.innerHTML = button.dataset.label;
    delete button.dataset.label;
  }
}

export function skeletonList(rows = 3) {
  return `<div class="card skeleton-card" aria-hidden="true">
    ${Array.from({ length: rows }, () => `<div class="skeleton-row">
      <div class="skeleton" style="width:40px;height:40px;border-radius:12px"></div>
      <div style="flex:1;display:grid;gap:6px">
        <div class="skeleton sk-line" style="width:52%"></div>
        <div class="skeleton sk-line" style="width:32%;height:9px"></div>
      </div>
      <div class="skeleton sk-line" style="width:56px"></div>
    </div>`).join('')}
  </div>`;
}

/** Donut chart from [{label, value, color}]. Pure SVG, no library. */
export function donutChart(segments, { centerLabel = 'Spent', centerValue = '' } = {}) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const arcs = segments.filter((s) => s.value > 0).map((s) => {
    const length = (Math.max(0, s.value) / total) * circumference;
    const arc = `<circle cx="60" cy="60" r="${radius}" fill="none" stroke="${s.color}"
      stroke-width="16" stroke-dasharray="${length} ${circumference - length}"
      stroke-dashoffset="${-offset}" />`;
    offset += length;
    return arc;
  }).join('');
  return `<svg class="donut" viewBox="0 0 120 120" role="img" aria-label="Spending split by category">
    <circle cx="60" cy="60" r="${radius}" fill="none" stroke="var(--surface-muted)" stroke-width="16" />
    <g transform="rotate(-90 60 60)">${total > 0 ? arcs : ''}</g>
    <text class="donut-center-value" x="60" y="58" text-anchor="middle">${escapeHtml(centerValue)}</text>
    <text class="donut-center-label" x="60" y="74" text-anchor="middle">${escapeHtml(centerLabel)}</text>
  </svg>`;
}

export function fmtMonth(year, month) {
  const date = new Date(year, month - 1, 1);
  try {
    return new Intl.DateTimeFormat(getSettings().locale, { month: 'long', year: 'numeric' }).format(date);
  } catch {
    return `${year}-${String(month).padStart(2, '0')}`;
  }
}

export function todayInputValue(ms) {
  const d = ms ? new Date(Number(ms)) : new Date();
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 10);
}

export function inputValueToMs(value, keepTimeFrom) {
  const [y, m, d] = String(value || '').split('-').map(Number);
  const base = keepTimeFrom ? new Date(Number(keepTimeFrom)) : new Date();
  const date = new Date(y || base.getFullYear(), (m || 1) - 1, d || 1,
    base.getHours(), base.getMinutes(), 0, 0);
  return date.getTime();
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ------------------------------- Icons ---------------------------------- */

const ICON_PATHS = {
  ledger: '<path d="M4 17V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10"/><path d="M4 10h16"/><path d="M8 14.5h3"/>',
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
  activity: '<path d="M3 6h13"/><path d="M3 12h9"/><path d="M3 18h13"/><circle cx="19" cy="12" r="2"/><circle cx="16" cy="6" r="2"/>',
  budget: '<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M14 3.5A9 9 0 0 1 20.5 10H14z"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H1a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 2.6 7a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 7 2.6h.1A1.7 1.7 0 0 0 8.2 1V1a2 2 0 1 1 4 0v.1A1.7 1.7 0 0 0 15 2.6a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.6 1.1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1.1z"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
  check: '<path d="M4 12.5 9 17.5 20 6.5"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l1 13h9l1-13"/>',
  edit: '<path d="M4 20h4L20 8l-4-4L4 16z"/>',
  arrowLeft: '<path d="M15 5 8 12l7 7"/>',
  arrowRight: '<path d="M9 5l7 7-7 7"/>',
  arrowDown: '<path d="M12 5v14"/><path d="M6 13l6 6 6-6"/>',
  arrowUp: '<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>',
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6"/><path d="M9 12h6"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17"/><path d="M8 3v4"/><path d="M16 3v4"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v9"/><path d="M14.5 9.5c-.6-.8-1.5-1.2-2.5-1.2-1.4 0-2.5.7-2.5 1.8 0 1.2 1.2 1.6 2.5 1.9 1.3.3 2.5.7 2.5 1.9 0 1.1-1.1 1.8-2.5 1.8-1 0-1.9-.4-2.5-1.2"/>',
  gift: '<rect x="3.5" y="8" width="17" height="12" rx="2"/><path d="M3.5 12.5h17"/><path d="M12 8v12"/><path d="M12 8C10 4.5 6 4 6 6.5 6 8 9 8 12 8z"/><path d="M12 8c2-3.5 6-4 6-1.5 0 1.5-3 1.5-6 1.5z"/>',
  briefcase: '<rect x="3" y="7.5" width="18" height="12" rx="2"/><path d="M9 7.5V5h6v2.5"/><path d="M3 12.5h18"/>',
  cutlery: '<path d="M7 3v7a2 2 0 0 0 2 2v9"/><path d="M5 3v4"/><path d="M9 3v4"/><path d="M17 3c-1.5 0-2.5 2-2.5 5s1 4 2.5 4v9"/>',
  basket: '<path d="M3 9h18l-2 10H5z"/><path d="M8 9l2-5"/><path d="M16 9l-2-5"/>',
  bus: '<rect x="4" y="4" width="16" height="12" rx="2"/><path d="M4 10h16"/><circle cx="8" cy="19" r="1.6"/><circle cx="16" cy="19" r="1.6"/>',
  book: '<path d="M5 4.5h9a3 3 0 0 1 3 3V21H8a3 3 0 0 1-3-3z"/><path d="M17 4.5h2v16.5h-2"/>',
  gamepad: '<rect x="2.5" y="7.5" width="19" height="10" rx="5"/><path d="M8 10.5v4"/><path d="M6 12.5h4"/><circle cx="16.5" cy="11.5" r="1"/><circle cx="18.5" cy="13.5" r="1"/>',
  heart: '<path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.6-7 9-7 9z"/>',
  bag: '<path d="M5 8h14l-1 13H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
  piggy: '<path d="M4 13a6 6 0 0 1 6-6h5a5 5 0 0 1 5 5v2a4 4 0 0 1-4 4h-1v2h-3v-2H9v2H6v-3a6 6 0 0 1-2-4z"/><circle cx="16" cy="11" r="1"/><path d="M9 7V5h4v2"/>',
  tag: '<path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8" cy="8" r="1.2"/>',
  flag: '<path d="M5 21V4"/><path d="M5 5h11l-2 4 2 4H5"/>',
  chart: '<path d="M4 20V4"/><path d="M4 20h16"/><path d="M8 17v-5"/><path d="M12.5 17V8"/><path d="M17 17v-7"/>',
  wifiOff: '<path d="M2 3l20 18"/><path d="M8.5 15.5a5 5 0 0 1 6 0"/><path d="M5 12a10 10 0 0 1 4-2.4"/><path d="M14.5 9.6A10 10 0 0 1 19 12"/><circle cx="12" cy="19" r="1"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5"/>',
  download: '<path d="M12 4v11"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>',
  upload: '<path d="M12 16V5"/><path d="M7 10l5-5 5 5"/><path d="M4 20h16"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M4 13 6 5h12l2 8v6H4z"/>',
  wallet: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18"/><path d="M16 14.5h2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  filter: '<path d="M3 6h18"/><path d="M6 12h12"/><path d="M10 18h4"/>',
  sparkles: '<path d="M12 3.5 13.6 9l5.4 1.6L13.6 12 12 17.5 10.4 12 5 10.6 10.4 9z"/><path d="M19 16.5l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
  alert: '<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4"/><path d="M12 17h.01"/>',
  cloud: '<path d="M7 18h9.5a3.5 3.5 0 0 0 .3-7A5.5 5.5 0 0 0 6.4 9.6 4.2 4.2 0 0 0 7 18z"/>',
  cloudOff: '<path d="M3 3l18 18"/><path d="M8.2 5.6A5.5 5.5 0 0 1 17 10.9a3.5 3.5 0 0 1 1.6 6.1"/><path d="M6.4 9.6A4.2 4.2 0 0 0 7 18h9"/>',
  chevronRight: '<path d="m9 5 7 7-7 7"/>',
  walletArrow: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18"/><path d="M15 15h3"/>',
  file: '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/>',
  repeat: '<path d="M4 9V7a3 3 0 0 1 3-3h9"/><path d="m13 1.5 3 2.5-3 2.5"/><path d="M20 15v2a3 3 0 0 1-3 3H8"/><path d="m11 22.5-3-2.5 3-2.5"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2"/><path d="M12 19.5v2"/><path d="M2.5 12h2"/><path d="M19.5 12h2"/><path d="m5.2 5.2 1.4 1.4"/><path d="m17.4 17.4 1.4 1.4"/><path d="m18.8 5.2-1.4 1.4"/><path d="m6.6 17.4-1.4 1.4"/>',
  chevronLeft: '<path d="m15 5-7 7 7 7"/>',
};

export function icon(name, size = 20) {
  const path = ICON_PATHS[name] || ICON_PATHS.tag;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

export function avatar(category, fallbackName = '') {
  if (!category) {
    return `<span class="avatar">${escapeHtml(fallbackName.slice(0, 1).toUpperCase() || '?')}</span>`;
  }
  return `<span class="avatar" style="background:${category.color_hex}22;color:${category.color_hex}">
    ${icon(category.icon_key)}</span>`;
}

/* ------------------------------ Toasts ---------------------------------- */

export function toast(message, type = 'info') {
  let stack = document.querySelector('.toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'toast-stack';
    stack.setAttribute('role', 'status');
    stack.setAttribute('aria-live', 'polite');
    document.body.append(stack);
  }
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' error' : ''}`;
  el.textContent = message;
  stack.append(el);
  setTimeout(() => el.remove(), 3200);
}

/* ------------------------------ Sheets ---------------------------------- */

let openSheetClose = null;

export function closeSheet() {
  if (!openSheetClose) return;
  const close = openSheetClose;
  openSheetClose = null;
  close();
}

/**
 * Open a bottom sheet. Returns a promise that resolves when it closes.
 * `render(close)` returns the sheet HTML; `mount(sheetEl, close)` wires events.
 */
export function openSheet({ title, render, mount, dismissible = true }) {
  closeSheet();
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'sheet-backdrop';
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', title);
    backdrop.append(sheet);
    document.body.append(backdrop);

    const previousFocus = document.activeElement;
    document.body.style.overflow = 'hidden';

    const close = () => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      openSheetClose = null;
      if (previousFocus && previousFocus.focus) previousFocus.focus({ preventScroll: true });
      resolve();
    };
    openSheetClose = close;

    const onKey = (event) => {
      if (event.key === 'Escape' && dismissible) {
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = sheet.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    if (dismissible) {
      backdrop.addEventListener('click', (event) => {
        if (event.target === backdrop) close();
      });
    }

    sheet.innerHTML = render(close);
    mount?.(sheet, close);
    const firstField = sheet.querySelector('input:not([type="file"]):not([type="hidden"]), select, textarea');
    (firstField || sheet.querySelector('button'))?.focus({ preventScroll: true });
  });
}

export function confirmSheet({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const answer = (value) => {
      if (answered) return;
      answered = true;
      resolve(value);
    };
    openSheet({
      title,
      render: () => `
        <div class="sheet-head"><h2 class="sheet-title">${escapeHtml(title)}</h2></div>
        <p class="muted-text">${escapeHtml(message)}</p>
        <div class="sheet-actions">
          <button class="btn" data-act="cancel" type="button">Cancel</button>
          <button class="btn ${danger ? 'danger' : 'primary'}" data-act="ok" type="button">${escapeHtml(confirmLabel)}</button>
        </div>`,
      mount: (sheet, close) => {
        sheet.querySelector('[data-act="cancel"]').addEventListener('click', () => {
          answer(false);
          close();
        });
        sheet.querySelector('[data-act="ok"]').addEventListener('click', () => {
          answer(true);
          close();
        });
      },
    }).then(() => answer(false));
  });
}

```

## `public/js/views/analytics.js`

```js
/**
 * Insights: category split, six month trend and plain-language observations.
 * Charts are hand-written SVG; no chart library is loaded.
 */

import { loadAll, spendingByCategory, monthlySeries, transactionsBetween, totals } from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMonth, icon, donutChart, monthBounds, currentMonth, shiftMonth, sumBy,
} from '../ui.js';

const PERIODS = [
  { id: 'month', label: 'This month' },
  { id: 'last', label: 'Last month' },
  { id: 'quarter', label: '3 months' },
  { id: 'year', label: 'This year' },
];

let period = 'month';

export async function render(root) {
  const data = await loadAll();
  const range = periodRange(period);
  const rows = transactionsBetween(data.transactions, range.start, range.end)
    .sort((a, b) => b.transaction_at - a.transaction_at);
  const stats = totals(rows);
  const split = spendingByCategory(data, range.start, range.end);
  const top = split.slice(0, 6);
  const series = monthlySeries(data.transactions, 6);
  const maxSeries = Math.max(...series.map((m) => Math.max(m.income, m.expense)), 1);
  const previous = periodRange(period, true);
  const previousStats = totals(transactionsBetween(data.transactions, previous.start, previous.end));
  const saved = stats.income - stats.expense;
  const days = Math.max(Math.round((range.end - range.start) / 86400000), 1);

  root.className = 'view';
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Insights</h1>
        <p class="page-sub">${escapeHtml(range.label)}</p>
      </div>
    </div>

    <div class="chips wrap" role="group" aria-label="Choose period">
      ${PERIODS.map((item) => `<button class="chip" type="button" data-period="${item.id}" aria-pressed="${period === item.id}">${item.label}</button>`).join('')}
    </div>

    ${rows.length ? `
      <div class="stat-grid" style="margin-top:16px">
        <div class="stat">
          <p class="stat-label">${icon('arrowDown', 14)} Income</p>
          <p class="stat-value income">${fmtMoney(stats.income)}</p>
        </div>
        <div class="stat">
          <p class="stat-label">${icon('arrowUp', 14)} Spending</p>
          <p class="stat-value expense">${fmtMoney(stats.expense)}</p>
        </div>
        <div class="stat">
          <p class="stat-label">Kept</p>
          <p class="stat-value" style="color:${saved >= 0 ? 'var(--income-color)' : 'var(--expense-color)'}">${fmtMoney(saved)}</p>
        </div>
        <div class="stat">
          <p class="stat-label">Average day</p>
          <p class="stat-value">${fmtMoney(Math.round(stats.expense / days))}</p>
        </div>
      </div>

      <div class="section-head"><h2 class="section-title">Where it went</h2></div>
      <div class="card chart-card">
        ${stats.expense > 0 ? `
          <div class="donut-wrap">
            ${donutChart(split.slice(0, 6).map((row) => ({ value: row.value, color: row.category.color_hex })), {
              centerLabel: 'Spent', centerValue: fmtMoney(stats.expense, { compact: true }),
            })}
            <div class="legend">
              ${top.map((row) => `
                <div class="legend-row">
                  <span class="legend-dot" style="background:${escapeHtml(row.category.color_hex)}"></span>
                  <span class="legend-name">${escapeHtml(row.category.name)}</span>
                  <span class="legend-value">${fmtMoney(row.value)} · ${Math.round((row.value / stats.expense) * 100)}%</span>
                </div>`).join('')}
            </div>
          </div>
          ${split.length > 6 ? `<p class="field-hint">Top 6 categories shown. ${split.length - 6} more account for ${fmtMoney(sumBy(split.slice(6), (row) => row.value))}.</p>` : ''}
        ` : `<div class="empty"><div class="empty-icon">${icon('chart', 24)}</div><h3>No spending here</h3><p>Income came in but nothing went out in this period.</p></div>`}
      </div>

      <div class="section-head"><h2 class="section-title">Six month trend</h2></div>
      <div class="card chart-card">
        <div class="bars-legend">
          <span><i style="background:var(--income-color)"></i> Income</span>
          <span><i style="background:var(--expense-color)"></i> Spending</span>
        </div>
        <div class="bar-chart" role="img" aria-label="Income and spending for the last six months">
          ${series.map((month) => `
            <div class="bar-col">
              <div style="display:flex;align-items:flex-end;gap:2px;height:112px">
                <div class="bar income" style="height:${Math.max((month.income / maxSeries) * 100, month.income ? 2 : 0)}%" title="${escapeHtml(month.label)} income ${fmtMoney(month.income)}"></div>
                <div class="bar expense" style="height:${Math.max((month.expense / maxSeries) * 100, month.expense ? 2 : 0)}%" title="${escapeHtml(month.label)} spending ${fmtMoney(month.expense)}"></div>
              </div>
              <span class="bar-label">${escapeHtml(month.label)}</span>
            </div>`).join('')}
        </div>
        <div class="chart-axis"><span>${escapeHtml(fmtMonth(series[0].year, series[0].month))}</span><span>${escapeHtml(fmtMonth(series[series.length - 1].year, series[series.length - 1].month))}</span></div>
      </div>

      <div class="section-head"><h2 class="section-title">What stands out</h2></div>
      <div class="stack-sm">
        ${insights({ stats, previousStats, split, days, saved }).map((text) => `
          <div class="card" style="display:flex;gap:12px;align-items:flex-start;padding:14px 16px">
            <span style="color:var(--accent-primary);flex:none">${icon('sparkles', 18)}</span>
            <p class="muted-text" style="color:var(--text-primary)">${text}</p>
          </div>`).join('')}
      </div>
    ` : `
      <div class="empty" style="margin-top:16px">
        <div class="empty-icon">${icon('chart', 24)}</div>
        <h3>Nothing to chart yet</h3>
        <p>${escapeHtml(range.label)} has no entries. Add a transaction or switch the period.</p>
        <a class="btn primary" href="/transactions" data-route="/transactions">Go to activity</a>
      </div>`}`;

  root.querySelectorAll('[data-period]').forEach((button) => {
    button.addEventListener('click', () => {
      period = button.dataset.period;
      render(root);
    });
  });
  root.querySelectorAll('[data-route]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      import('../router.js').then(({ navigate }) => navigate(link.getAttribute('data-route')));
    });
  });
}

function periodRange(id, previous = false) {
  const now = new Date();
  const thisMonth = currentMonth();
  if (id === 'month') {
    const target = previous ? shiftMonth(thisMonth, -1) : thisMonth;
    const bounds = monthBounds(target.year, target.month);
    return { ...bounds, label: previous ? 'Previous month' : fmtMonth(target.year, target.month) };
  }
  if (id === 'last') {
    const target = previous ? shiftMonth(thisMonth, -2) : shiftMonth(thisMonth, -1);
    const bounds = monthBounds(target.year, target.month);
    return { ...bounds, label: previous ? 'Two months ago' : fmtMonth(target.year, target.month) };
  }
  if (id === 'quarter') {
    const endMonth = previous ? -1 : 0;
    const endDate = new Date(now.getFullYear(), now.getMonth() + endMonth + 1, 0, 23, 59, 59, 999);
    const startDate = new Date(endDate.getFullYear(), endDate.getMonth() - 2, 1);
    return {
      start: startDate.getTime(),
      end: endDate.getTime(),
      label: previous ? 'Previous 3 months' : 'Last 3 months',
    };
  }
  const targetYear = previous ? now.getFullYear() - 1 : now.getFullYear();
  return {
    start: new Date(targetYear, 0, 1).getTime(),
    end: new Date(targetYear, 11, 31, 23, 59, 59, 999).getTime(),
    label: String(targetYear),
  };
}

function insights({ stats, previousStats, split, days, saved }) {
  const out = [];
  if (split.length) {
    const top = split[0];
    out.push(`<strong>${escapeHtml(top.category.name)}</strong> takes the largest share: ${fmtMoney(top.value)}, or ${Math.round((top.value / stats.expense) * 100)}% of spending.`);
  }
  if (previousStats.expense > 0) {
    const change = ((stats.expense - previousStats.expense) / previousStats.expense) * 100;
    spinnerLine(out, change);
  }
  out.push(`You spend about <strong>${fmtMoney(Math.round(stats.expense / days))}</strong> a day across this period.`);
  if (saved >= 0 && stats.income > 0) {
    out.push(`Income covered spending with <strong>${fmtMoney(saved)}</strong> left over.`);
  } else if (saved < 0) {
    out.push(`Spending passed income by <strong>${fmtMoney(-saved)}</strong>. Check the caps in Budgets.`);
  }
  return out.slice(0, 3);
}

function spinnerLine(out, change) {
  if (!Number.isFinite(change)) return;
  if (Math.abs(change) < 3) {
    out.push('Spending is level with the previous period.');
  } else if (change > 0) {
    out.push(`Spending is up <strong>${Math.round(change)}%</strong> on the period before.`);
  } else {
    out.push(`Spending is down <strong>${Math.round(Math.abs(change))}%</strong> on the period before.`);
  }
}

```

## `public/js/views/budgets.js`

```js
/**
 * Budgets: one cap for the month plus optional caps per category.
 */

import { loadAll, budgetProgress } from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMonth, icon, openSheet, closeSheet, toast, setBusy,
  currentMonth, shiftMonth, parseAmountToMinor, currencySymbol, currencyInfo,
} from '../ui.js';
import { putRow, softDeleteRow } from '../db-offline.js';

let month = currentMonth();

export async function render(root) {
  const data = await loadAll();
  const progress = budgetProgress(data, month.year, month.month);
  const existingOverall = progress.overall;
  const overallRow = existingOverall?.row || null;
  const usedCategories = new Set(progress.categories.map((row) => row.category.id));
  const available = data.categories.filter((category) => category.type === 'expense' && !usedCategories.has(category.id));
  const now = new Date();
  const isCurrent = now.getFullYear() === month.year && now.getMonth() + 1 === month.month;

  root.className = 'view';
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Budgets</h1>
        <p class="page-sub">${escapeHtml(fmtMonth(month.year, month.month))}${existingOverall?.repeats && !isCurrent ? ' · repeats monthly' : ''}</p>
      </div>
      <div class="segmented" role="group" aria-label="Change month">
        <button type="button" data-month="-1" aria-label="Previous month">${icon('arrowLeft', 18)}</button>
        <button type="button" data-month="1" aria-label="Next month" ${isCurrent ? 'disabled' : ''}>${icon('arrowRight', 18)}</button>
      </div>
    </div>

    <section class="card">
      <div class="budget-line">
        <p class="card-title">Month total</p>
        ${overallRow ? `<p class="budget-values">${fmtMoney(existingOverall.spent)} of ${fmtMoney(existingOverall.amount)}</p>` : ''}
      </div>
      ${overallRow ? `
        <p class="safe-amount" style="margin-top:6px">${fmtMoney(Math.max(existingOverall.remaining, 0))} <span class="field-hint">left</span></p>
        <div class="progress" style="margin-top:12px" role="img"
          aria-label="${Math.round(existingOverall.percent)} percent of the month budget used">
          <div class="progress-bar ${existingOverall.over ? 'bad' : existingOverall.percent > 85 ? 'warn' : ''}"
            style="transform:scaleX(${Math.min(existingOverall.percent, 100) / 100})"></div>
        </div>
        <div class="budget-line" style="margin-top:8px">
          <span class="budget-values">${Math.round(existingOverall.percent)}% used${existingOverall.repeats ? ' · repeats every month' : ''}</span>
          <span class="budget-values">${existingOverall.over ? `<span class="over">Over by ${fmtMoney(-existingOverall.remaining)}</span>` : `${fmtMoney(existingOverall.remaining)} remaining`}</span>
        </div>
        ${existingOverall.over ? `<div class="notice" style="margin-top:12px">${icon('alert', 18)}<span>This month is over the cap. Lower a category cap or add income to rebalance.</span></div>` : ''}
        <div style="display:flex;gap:8px;margin-top:16px">
          <button class="btn" type="button" data-edit-overall>Edit cap</button>
          <button class="btn danger" type="button" data-delete-overall>Remove</button>
        </div>
      ` : `
        <p class="page-sub" style="margin-top:4px">No cap for this month. One number is enough to get a daily spending figure.</p>
        <button class="btn primary" type="button" data-edit-overall style="margin-top:12px">${icon('plus', 18)} Set month budget</button>
      `}
    </section>

    <div class="section-head">
      <h2 class="section-title">Category caps <span class="muted">${progress.categories.length}</span></h2>
      <button class="btn sm" type="button" data-add-category ${available.length ? '' : 'disabled'}>${icon('plus', 16)} Add</button>
    </div>

    ${progress.categories.length ? `
      <div class="card">
        ${progress.categories.map((row) => `
          <div class="budget-row">
            <div class="budget-line">
              <p class="budget-name">
                <span class="dot" style="background:${escapeHtml(row.category.color_hex)}"></span>
                ${escapeHtml(row.category.name)}
              </p>
              <div style="display:flex;align-items:center;gap:4px">
                <p class="budget-values">${fmtMoney(row.spent)} / ${fmtMoney(row.amount)}</p>
                <button class="icon-btn" type="button" data-edit-category="${escapeHtml(row.detail.id)}"
                  aria-label="Edit ${escapeHtml(row.category.name)} cap" style="width:36px;height:36px">${icon('edit', 16)}</button>
              </div>
            </div>
            <div class="progress" role="img" aria-label="${escapeHtml(row.category.name)}: ${Math.round(row.percent)} percent used">
              <div class="progress-bar ${row.over ? 'bad' : row.percent > 85 ? 'warn' : ''}"
                style="transform:scaleX(${Math.min(row.percent, 100) / 100})"></div>
            </div>
            ${row.over
              ? `<p class="budget-values"><span class="over">Over by ${fmtMoney(-row.remaining)}</span></p>`
              : `<p class="budget-values">${fmtMoney(row.remaining)} left</p>`}
          </div>`).join('')}
      </div>` : `
      <div class="empty">
        <div class="empty-icon">${icon('budget', 24)}</div>
        <h3>No category caps yet</h3>
        <p>Cap the categories that tend to drift, like food or fun. The rest stay uncapped.</p>
        <button class="btn primary" type="button" data-add-category ${available.length ? '' : 'disabled'}>Add a category cap</button>
      </div>`}

    <div class="card" style="margin-top:24px">
      <p class="card-title">How the daily figure works</p>
      <p class="page-sub" style="margin-top:6px">Safe to spend takes the month cap (or your expected income when no cap is set), subtracts what you have spent, and divides the rest by the days left. It updates after every entry.</p>
    </div>`;

  root.querySelectorAll('[data-month]').forEach((button) => {
    button.addEventListener('click', () => {
      month = shiftMonth(month, Number(button.dataset.month));
      render(root);
    });
  });

  root.querySelectorAll('[data-edit-overall]').forEach((button) => {
    button.addEventListener('click', () => openOverallSheet(overallRow, root));
  });
  root.querySelector('[data-delete-overall]')?.addEventListener('click', async () => {
    if (!overallRow) return;
    await softDeleteRow('budgets', overallRow.id);
    window.dispatchEvent(new Event('wp:changed'));
    toast('Month budget removed.');
    render(root);
  });
  root.querySelectorAll('[data-add-category]').forEach((button) => {
    button.addEventListener('click', () => openCategorySheet({ categories: available, root }));
  });
  root.querySelectorAll('[data-edit-category]').forEach((button) => {
    button.addEventListener('click', () => {
      const row = progress.categories.find((item) => item.detail.id === button.dataset.editCategory);
      if (row) openCategorySheet({ row, root });
    });
  });
}

function openOverallSheet(existing, root) {
  const settingsMinor = existing?.amount_minor ?? 0;
  const decimals = 10 ** currencyInfo().decimals;
  openSheet({
    title: 'Month budget',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">Month budget</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="b-amount">Cap for ${escapeHtml(fmtMonth(month.year, month.month))}</label>
          <div class="amount-box" style="padding:12px">
            <div class="amount-type"><span>${escapeHtml(currencySymbol())}</span><span>${escapeHtml(fmtMonth(month.year, month.month))}</span></div>
            <input class="input" id="b-amount" inputmode="decimal" autocomplete="off"
              style="border:0;background:transparent;padding:0;font-size:32px;font-weight:800;text-align:right;min-height:44px"
              value="${settingsMinor ? (settingsMinor / decimals).toFixed(2) : ''}" placeholder="0.00" aria-describedby="b-amount-hint" />
          </div>
          <p class="field-hint" id="b-amount-hint">Spending above this cap shows as over budget.</p>
          <p class="field-error" id="b-error" hidden>Enter an amount greater than zero.</p>
        </div>
        <label class="setting-row" style="border:0;padding:8px 0;gap:12px;min-height:44px">
          <span class="setting-main">
            <span class="setting-title">Repeat every month</span>
            <span class="setting-sub">Applies to new months too.</span>
          </span>
          <button class="switch" type="button" role="switch" aria-checked="${existing?.is_every_month ? 'true' : 'false'}" data-repeat></button>
        </label>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">Cancel</button>
          <button class="btn primary" type="button" data-act="save">Save budget</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      const toggle = sheet.querySelector('[data-repeat]');
      toggle.addEventListener('click', () => toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true')));
      sheet.querySelectorAll('[data-act="close"]').forEach((button) => button.addEventListener('click', close));
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const minor = parseAmountToMinor(sheet.querySelector('#b-amount').value);
        if (!minor || minor <= 0) {
          sheet.querySelector('#b-error').hidden = false;
          return;
        }
        setBusy(save, true, 'Saving');
        try {
          await putRow('budgets', {
            ...(existing || {}),
            amount_minor: minor,
            month: month.month,
            year: month.year,
            is_every_month: toggle.getAttribute('aria-checked') === 'true' ? 1 : 0,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Month budget saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
    },
  });
}

function openCategorySheet({ row, categories = [], root }) {
  const isEdit = Boolean(row);
  openSheet({
    title: isEdit ? 'Edit category cap' : 'Add category cap',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${isEdit ? 'Edit category cap' : 'Add category cap'}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        ${isEdit ? `
          <div class="field"><span class="label">Category</span>
            <p class="budget-name" style="min-height:32px">${icon(row.category.icon_key, 18)} ${escapeHtml(row.category.name)}</p>
          </div>` : `
          <div class="field">
            <label class="label" for="c-category">Category</label>
            <select class="select" id="c-category">
              ${categories.map((category) => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`).join('')}
            </select>
          </div>`}
        <div class="field">
          <label class="label" for="c-amount">Cap amount</label>
          <input class="input" id="c-amount" inputmode="decimal" autocomplete="off"
            value="${row ? (row.detail.amount_minor / 10 ** currencyInfo().decimals).toFixed(2) : ''}" placeholder="0.00" />
          <p class="field-error" id="c-error" hidden>Enter an amount greater than zero.</p>
        </div>
        <div class="sheet-actions">
          ${isEdit ? '<button class="btn danger" type="button" data-act="delete">Remove</button>' : ''}
          <button class="btn primary" type="button" data-act="save">Save</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const minor = parseAmountToMinor(sheet.querySelector('#c-amount').value);
        if (!minor || minor <= 0) {
          sheet.querySelector('#c-error').hidden = false;
          return;
        }
        setBusy(save, true, 'Saving');
        try {
          const categoryId = isEdit ? row.category.id : sheet.querySelector('#c-category').value;
          await putRow('budget_details', {
            ...(isEdit ? row.detail : {}),
            category_id: categoryId,
            amount_minor: minor,
            month: month.month,
            year: month.year,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Category cap saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('budget_details', row.detail.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast('Category cap removed.');
        render(root);
      });
    },
  });
}

```

## `public/js/views/dashboard.js`

```js
/**
 * Home: balance, safe-to-spend, month totals, budget progress and recent
 * activity for the selected month.
 */

import {
  loadAll, totalBalance, safeToSpend, budgetProgress, transactionsBetween, totals,
} from '../store.js';
import {
  escapeHtml, fmtMoney, fmtMonth, fmtDate, fmtDayLabel, icon, monthBounds,
  currentMonth, shiftMonth, sumBy,
} from '../ui.js';
import { openEntrySheet, openTransactionDetail } from './entry-sheet.js';

let month = currentMonth();

export async function render(root) {
  const data = await loadAll();
  const { start, end } = monthBounds(month.year, month.month);
  const monthTx = transactionsBetween(data.transactions, start, end)
    .sort((a, b) => b.transaction_at - a.transaction_at);
  const stats = totals(monthTx);
  const safe = safeToSpend(data, month.year, month.month);
  const budgets = budgetProgress(data, month.year, month.month);
  const categories = new Map(data.categories.map((category) => [category.id, category]));
  const recent = monthTx.slice(0, 6);
  const now = new Date();
  const isCurrent = now.getFullYear() === month.year && now.getMonth() + 1 === month.month;
  const install = !localStorage.getItem('wp_install_dismissed') && window.__wpInstallPrompt;
  const firstRun = data.transactions.length === 0;

  const safeTone = safe.plan === 0 ? '' : safe.over ? 'bad' : safe.percent > 85 ? 'warn' : '';
  const ringOffset = 2 * Math.PI * 34 * (1 - Math.min(safe.percent, 100) / 100);

  root.className = 'view view-home';
  root.innerHTML = `
    <div class="col-main">
      <div class="page-head">
        <div>
          <p class="page-sub">${isCurrent ? 'This month' : 'Reviewing'}</p>
          <h1 class="page-title">${escapeHtml(fmtMonth(month.year, month.month))}</h1>
        </div>
        <div class="segmented" role="group" aria-label="Change month">
          <button type="button" data-month="-1" aria-label="Previous month">${icon('arrowLeft', 18)}</button>
          <button type="button" data-month="1" aria-label="Next month" ${isCurrent ? 'disabled' : ''}>${icon('arrowRight', 18)}</button>
        </div>
      </div>

      <section class="hero" aria-labelledby="balance-label">
        <div class="hero-row">
          <div>
            <p class="hero-label" id="balance-label">Total balance</p>
            <p class="hero-amount">${fmtMoney(totalBalance(data))}</p>
            <p class="hero-note">${data.wallets.length} ${data.wallets.length === 1 ? 'wallet' : 'wallets'} · ${monthTx.length} ${monthTx.length === 1 ? 'entry' : 'entries'} this month</p>
          </div>
        </div>
        <div class="hero-actions">
          <button class="btn btn-ghost" type="button" data-add="expense">${icon('minus', 18)} Expense</button>
          <button class="btn btn-ghost" type="button" data-add="income">${icon('plus', 18)} Income</button>
        </div>
      </section>

      <div class="stat-grid">
        <div class="stat">
          <p class="stat-label">${icon('arrowDown', 14)} Income</p>
          <p class="stat-value income">${fmtMoney(stats.income)}</p>
        </div>
        <div class="stat">
          <p class="stat-label">${icon('arrowUp', 14)} Expenses</p>
          <p class="stat-value expense">${fmtMoney(stats.expense)}</p>
        </div>
      </div>

      ${firstRun ? firstRunCard() : `
        <div class="section-head">
          <h2 class="section-title">Recent activity</h2>
          <a class="link-btn" href="/transactions" data-route="/transactions">See all ${icon('chevronRight', 14)}</a>
        </div>
        ${recent.length ? `
          <div class="tx-list">
            ${recent.map((tx) => transactionRow(tx, categories)).join('')}
          </div>` : `
          <div class="empty">
            <div class="empty-icon">${icon('inbox', 24)}</div>
            <h3>Nothing recorded in ${escapeHtml(fmtMonth(month.year, month.month))}</h3>
            <p>Add one small expense. A single entry is enough to see how the month tracks.</p>
            <button class="btn primary" type="button" data-add="expense">Add an expense</button>
          </div>`}
      `}

      <div class="section-head">
        <h2 class="section-title">Budget check</h2>
        <a class="link-btn" href="/budgets" data-route="/budgets">Manage ${icon('chevronRight', 14)}</a>
      </div>
      ${budgets.overall || budgets.categories.length ? `
        <div class="card">
          ${budgets.overall ? `
            <div class="budget-line">
              <p class="budget-name">Month total</p>
              <p class="budget-values">${fmtMoney(budgets.overall.spent)} of ${fmtMoney(budgets.overall.amount)}</p>
            </div>
            <div class="progress" style="margin-top:6px" role="img"
              aria-label="${Math.round(budgets.overall.percent)} percent of the month budget used">
              <div class="progress-bar ${budgets.overall.percent > 100 ? 'bad' : budgets.overall.percent > 85 ? 'warn' : ''}"
                style="transform:scaleX(${Math.min(budgets.overall.percent, 100) / 100})"></div>
            </div>
            ${budgets.overall.over ? `<p class="budget-values" style="margin-top:6px"><span class="over">Over by ${fmtMoney(-budgets.overall.remaining)}</span></p>` : ''}
          ` : ''}
          ${budgets.categories.slice(0, 3).map((row) => `
            <div class="budget-row">
              <div class="budget-line">
                <p class="budget-name">
                  <span class="dot" style="background:${escapeHtml(row.category.color_hex)}"></span>
                  ${escapeHtml(row.category.name)}
                </p>
                <p class="budget-values">${fmtMoney(row.spent)} / ${fmtMoney(row.amount)}</p>
              </div>
              <div class="progress" role="img" aria-label="${escapeHtml(row.category.name)}: ${Math.round(row.percent)} percent used">
                <div class="progress-bar ${row.over ? 'bad' : row.percent > 85 ? 'warn' : ''}"
                  style="transform:scaleX(${Math.min(row.percent, 100) / 100})"></div>
              </div>
            </div>`).join('')}
        </div>` : `
        <div class="card card-flat" style="border-style:dashed">
          <p class="card-title">No budget for this month yet</p>
          <p class="page-sub" style="margin-top:4px">Set one monthly cap and WalletPlanner works out a daily figure to live by.</p>
          <a class="btn primary sm" href="/budgets" data-route="/budgets" style="margin-top:12px;display:inline-flex">Set a budget</a>
        </div>`}
    </div>

    <aside class="col-side">
      ${install ? `
        <div class="install-banner" style="margin-bottom:16px">
          <div class="main">
            <strong>Keep WalletPlanner on your home screen</strong>
            <span>Opens full screen and works with no connection.</span>
          </div>
          <button class="btn sm primary" type="button" data-install>Install</button>
          <button class="icon-btn" type="button" data-install-dismiss aria-label="Not now">${icon('close', 18)}</button>
        </div>` : ''}

      <section class="card" aria-labelledby="safe-title" style="margin-top:16px">
        <div class="safe-card">
          <div class="safe-ring" aria-hidden="true">
            <svg viewBox="0 0 84 84">
              <circle cx="42" cy="42" r="34" fill="none" stroke="var(--surface-muted)" stroke-width="10" />
              <circle cx="42" cy="42" r="34" fill="none" stroke="${safeTone === 'bad' ? 'var(--expense-color)' : safeTone === 'warn' ? 'var(--warning-color)' : 'var(--accent-primary)'}"
                stroke-width="10" stroke-linecap="round"
                stroke-dasharray="${2 * Math.PI * 34}" stroke-dashoffset="${ringOffset}" />
            </svg>
            <span class="safe-ring-label">${Math.round(Math.min(safe.percent, 100))}%</span>
          </div>
          <div class="safe-copy">
            <p class="card-title" id="safe-title">Safe to spend</p>
            <p class="safe-amount">${fmtMoney(Math.max(safe.daily, 0))}<span class="field-hint"> / day</span></p>
            <p class="safe-hint ${safeTone}">${safeCopy(safe, isCurrent)}</p>
          </div>
        </div>
        ${safe.plan > 0 ? `
          <div class="progress" style="margin-top:16px" role="img" aria-label="${Math.round(safe.percent)} percent of the plan used">
            <div class="progress-bar ${safeTone}" style="transform:scaleX(${Math.min(safe.percent, 100) / 100})"></div>
          </div>
          <p class="budget-values" style="margin-top:8px">${fmtMoney(safe.spent)} of ${fmtMoney(safe.plan)} ${safe.planSource === 'budget' ? 'budget' : 'expected income'} used</p>
        ` : `<a class="btn sm block" href="/settings" data-route="/settings" style="margin-top:16px">Set monthly income</a>`}
      </section>

      <section class="card" style="margin-top:16px">
        <p class="card-title">Where the money sits</p>
        <div style="margin-top:12px" class="stack-sm">
          ${walletLines(data)}
        </div>
        <a class="link-btn" href="/settings" data-route="/settings" style="margin-top:4px">Manage wallets ${icon('chevronRight', 14)}</a>
      </section>

      <div class="card" style="margin-top:16px">
        <p class="card-title">This month at a glance</p>
        <ul style="margin-top:12px" class="stack-xs">
          <li class="budget-line"><span class="setting-title">Entries</span><span class="setting-value">${monthTx.length}</span></li>
          <li class="budget-line"><span class="setting-title">Average day</span><span class="setting-value">${fmtMoney(monthTx.length ? Math.round(stats.expense / Math.max(new Date(month.year, month.month, 0).getDate(), 1)) : 0)}</span></li>
          <li class="budget-line"><span class="setting-title">Largest expense</span><span class="setting-value">${fmtMoney(sumBy(monthTx.filter((t) => t.type === 'expense'), (t) => t.amount_minor) ? Math.max(...monthTx.filter((t) => t.type === 'expense').map((t) => t.amount_minor)) : 0)}</span></li>
        </ul>
      </div>
    </aside>`;

  root.querySelectorAll('[data-month]').forEach((button) => {
    button.addEventListener('click', () => {
      month = shiftMonth(month, Number(button.dataset.month));
      render(root);
    });
  });
  root.querySelectorAll('[data-add]').forEach((button) => {
    button.addEventListener('click', () => openEntrySheet({ type: button.dataset.add }));
  });
  root.querySelectorAll('[data-route]').forEach((link) => {
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      import('../router.js').then(({ navigate }) => navigate(link.getAttribute('data-route')));
    });
  });
  root.querySelectorAll('[data-tx]').forEach((button) => {
    button.addEventListener('click', async () => {
      const tx = data.transactions.find((row) => row.id === button.dataset.tx);
      if (tx) await openTransactionDetail(tx);
    });
  });
  root.querySelector('[data-install]')?.addEventListener('click', async () => {
    const prompt = window.__wpInstallPrompt;
    if (!prompt) return;
    prompt.prompt();
    await prompt.userChoice;
    window.__wpInstallPrompt = null;
    render(root);
  });
  root.querySelector('[data-install-dismiss]')?.addEventListener('click', () => {
    localStorage.setItem('wp_install_dismissed', '1');
    render(root);
  });
}

function safeCopy(safe, isCurrent) {
  if (safe.plan <= 0) return 'Add income or a budget to see a daily figure.';
  if (safe.over) return `Over the plan by ${fmtMoney(-safe.remaining)}.`;
  if (!isCurrent) return `${fmtMoney(safe.remaining)} was left at the end of the month.`;
  return `${fmtMoney(safe.remaining)} left for ${safe.daysLeft} ${safe.daysLeft === 1 ? 'day' : 'days'}.`;
}

function walletLines(data) {
  const byWallet = new Map(data.wallets.map((wallet) => [wallet.id, { wallet, total: Number(wallet.opening_balance_minor) || 0 }]));
  for (const tx of data.transactions) {
    const bucket = byWallet.get(tx.wallet_id);
    if (!bucket) continue;
    bucket.total += (tx.type === 'income' ? 1 : -1) * (Number(tx.amount_minor) || 0);
  }
  return [...byWallet.values()].map(({ wallet, total }) => `
    <div class="budget-line">
      <span class="budget-name"><span class="dot" style="background:${escapeHtml(wallet.color_hex)}"></span>${escapeHtml(wallet.name)}</span>
      <span class="setting-value">${fmtMoney(total)}</span>
    </div>`).join('');
}

function transactionRow(tx, categories) {
  const category = categories.get(tx.category_id);
  return `
    <button class="tx-row" type="button" data-tx="${escapeHtml(tx.id)}">
      <span class="avatar" style="background:${escapeHtml(category?.color_hex || '#7b857f')}22;color:${escapeHtml(category?.color_hex || '#7b857f')}">
        ${icon(category?.icon_key || 'tag', 20)}
      </span>
      <span class="tx-main">
        <span class="tx-title">${escapeHtml(tx.note || category?.name || 'Transaction')}</span>
        <span class="tx-meta">${escapeHtml(category?.name || 'Uncategorised')} · ${escapeHtml(fmtDate(tx.transaction_at))}</span>
      </span>
      <span class="tx-amount ${tx.type}">${tx.type === 'income' ? '+' : '−'}${fmtMoney(tx.amount_minor)}</span>
    </button>`;
}

function firstRunCard() {
  return `
    <div class="section-head"><h2 class="section-title">Start here</h2><span class="field-hint">Takes 20 seconds</span></div>
    <div class="card" style="display:grid;gap:16px">
      <div class="empty" style="border:0;padding:8px 0;background:none;text-align:left">
        <div class="empty-icon" style="margin:0 0 12px">${icon('sparkles', 24)}</div>
        <h3>One entry is enough to begin</h3>
        <p style="margin:4px 0 16px">Record what you spent today. WalletPlanner keeps it on this device and shows where the month is heading.</p>
        <button class="btn primary" type="button" data-add="expense">Add your first expense</button>
      </div>
      <div class="tx-meta">Tips: set a monthly income in Settings, then a budget, and the daily figure appears here.</div>
    </div>`;
}

```

## `public/js/views/entry-sheet.js`

```js
/**
 * Quick add / edit sheet.
 * A custom keypad keeps amount entry one-handed; everything else is optional
 * except the amount itself. Receipts are stored locally first and uploaded to
 * R2 by the sync engine.
 */

import {
  getAll, putRow, softDeleteRow, saveLocalFile, getLocalFile, getSettings,
} from '../db-offline.js';
import {
  escapeHtml, fmtMoney, fmtDate, icon, openSheet, closeSheet, toast, setBusy,
  todayInputValue, inputValueToMs, parseAmountToMinor, currencySymbol,
} from '../ui.js';
import { deleteReceipt, receiptUrl } from '../api.js';

let openEntry = null;
export function isEntryOpen() {
  return Boolean(openEntry);
}

function currentAmountText(transaction) {
  if (!transaction) return '';
  const settings = getSettings();
  const decimals = settings.currency === 'JPY' || settings.currency === 'IDR' ? 0 : 2;
  return (Number(transaction.amount_minor) / 10 ** decimals).toFixed(decimals);
}

function categoryChips(categories, activeId) {
  return categories.map((category) => `
    <button class="chip" type="button" data-category="${escapeHtml(category.id)}"
      aria-pressed="${category.id === activeId}">
      ${icon(category.icon_key, 16)}${escapeHtml(category.name)}
    </button>`).join('');
}

function receiptPreview(url, label) {
  return `<div class="receipt-preview">
    <img src="${escapeHtml(url)}" alt="${escapeHtml(label)}" />
    <button class="btn sm" type="button" data-act="remove-receipt">Remove</button>
  </div>`;
}

export function openEntrySheet({ transaction = null, type = 'expense', defaults = {} } = {}) {
  return new Promise((resolve) => {
    let categories = [];
    let wallets = [];
    let selectedType = transaction?.type || type;
    let selectedCategory = transaction?.category_id || defaults.category_id || '';
    let amount = currentAmountText(transaction);
    let receiptKey = transaction?.receipt_key || '';
    let objectUrl = null;
    let pendingBlob = null;

    openSheet({
      title: transaction ? 'Edit transaction' : 'Add transaction',
      render: () => `
        <div class="sheet-head">
          <div>
            <h2 class="sheet-title">${transaction ? 'Edit transaction' : 'Add transaction'}</h2>
            <p class="field-hint">${transaction ? 'Saved changes apply straight away.' : 'Amount is the only required field.'}</p>
          </div>
          <button class="icon-btn" type="button" data-act="close" aria-label="Close">
            ${icon('close')}
          </button>
        </div>
        <div class="sheet-body">
          <div class="segmented" role="group" aria-label="Transaction type" style="width:100%">
            <button type="button" data-type="expense" aria-pressed="${selectedType === 'expense'}" style="flex:1">Expense</button>
            <button type="button" data-type="income" aria-pressed="${selectedType === 'income'}" style="flex:1">Income</button>
          </div>

          <div class="amount-box">
            <div class="amount-type">
              <span>${selectedType === 'expense' ? 'Expense' : 'Income'}</span>
              <span>${escapeHtml(getSettings().currency)}</span>
            </div>
            <div class="amount-value ${selectedType}" id="amount-value" aria-live="polite">${escapeHtml(currencySymbol())}${amount || '0'}</div>
          </div>
          <p class="field-error" id="amount-error" hidden>Enter an amount greater than zero.</p>

          <div class="keypad" role="group" aria-label="Amount keypad">
            ${['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'].map((key) => `
              <button class="key" type="button" data-key="${key}" aria-label="${key === '.' ? 'decimal point' : key}">${key}</button>`).join('')}
            <button class="key" type="button" data-key="del" aria-label="Delete last digit">⌫</button>
          </div>

          <div class="field">
            <label class="label" for="tx-title">Title <span class="field-hint">(optional)</span></label>
            <input class="input" id="tx-title" maxlength="80" autocomplete="off"
              placeholder="e.g. Lunch with Ana" value="${escapeHtml(transaction?.note || defaults.note || '')}" />
          </div>

          <div class="field">
            <span class="label">Category</span>
            <div class="chips" id="category-chips" role="group" aria-label="Category"></div>
            <p class="field-error" id="category-error" hidden>Pick a category.</p>
          </div>

          <div class="form-row">
            <div class="field">
              <label class="label" for="tx-wallet">Wallet</label>
              <select class="select" id="tx-wallet"></select>
            </div>
            <div class="field">
              <label class="label" for="tx-date">Date</label>
              <input class="input" id="tx-date" type="date" max="2999-12-31"
                value="${transaction ? todayInputValue(transaction.transaction_at) : todayInputValue()}" />
            </div>
          </div>

          <div class="field">
            <span class="label">Receipt <span class="field-hint">(image, optional)</span></span>
            <div id="receipt-slot"></div>
            <input type="file" id="receipt-input" accept="image/*" class="sr-only" />
            <label class="btn" for="receipt-input" data-act="receipt-label">${icon('image', 18)} Attach a photo</label>
          </div>

          <div class="sheet-actions">
            ${transaction ? `<button class="btn danger" type="button" data-act="delete">${icon('trash', 18)} Delete</button>` : ''}
            <button class="btn primary" type="button" data-act="save">${transaction ? 'Save changes' : 'Add transaction'}</button>
          </div>
        </div>`,
      mount: async (sheet, close) => {
        categories = (await getAll('categories')).filter((row) => !row.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
        wallets = (await getAll('wallets')).filter((row) => !row.deleted_at);

        const chips = sheet.querySelector('#category-chips');
        const walletSelect = sheet.querySelector('#tx-wallet');
        const amountEl = sheet.querySelector('#amount-value');
        const errorEl = sheet.querySelector('#amount-error');
        const categoryError = sheet.querySelector('#category-error');
        const receiptSlot = sheet.querySelector('#receipt-slot');

        if (!selectedCategory) {
          selectedCategory = categories.find((c) => c.type === selectedType)?.id || '';
        }

        function paintCategories() {
          const list = categories.filter((category) => category.type === selectedType);
          if (!list.some((category) => category.id === selectedCategory)) {
            selectedCategory = list[0]?.id || '';
          }
          chips.innerHTML = categoryChips(list, selectedCategory);
        }

        function paintWallets() {
          const preferred = transaction?.wallet_id || wallets.find((w) => w.is_default)?.id || wallets[0]?.id || '';
          walletSelect.innerHTML = wallets.length
            ? wallets.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${wallet.id === preferred ? 'selected' : ''}>${escapeHtml(wallet.name)}</option>`).join('')
            : '<option value="">No wallet yet</option>';
        }

        function paintAmount() {
          amountEl.textContent = `${currencySymbol()}${amount || '0'}`;
          amountEl.classList.toggle('income', selectedType === 'income');
          amountEl.classList.toggle('expense', selectedType === 'expense');
        }

        async function paintReceipt() {
          if (objectUrl) {
            URL.revokeObjectURL(objectUrl);
            objectUrl = null;
          }
          if (pendingBlob) {
            objectUrl = URL.createObjectURL(pendingBlob);
            receiptSlot.innerHTML = receiptPreview(objectUrl, 'Selected receipt');
          } else if (receiptKey && !receiptKey.startsWith('loc_')) {
            receiptSlot.innerHTML = receiptPreview(receiptUrl(receiptKey), 'Saved receipt');
          } else if (receiptKey) {
            const local = await getLocalFile(receiptKey);
            if (local) {
              objectUrl = URL.createObjectURL(local.blob);
              receiptSlot.innerHTML = receiptPreview(objectUrl, 'Saved receipt');
            } else {
              receiptSlot.innerHTML = '<p class="field-hint">Receipt stored on this device.</p>';
            }
          } else {
            receiptSlot.innerHTML = '';
          }
        }

        paintCategories();
        paintWallets();
        paintAmount();
        await paintReceipt();

        sheet.querySelectorAll('[data-type]').forEach((button) => {
          button.addEventListener('click', () => {
            selectedType = button.dataset.type;
            sheet.querySelectorAll('[data-type]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
            paintCategories();
            paintAmount();
          });
        });

        chips.addEventListener('click', (event) => {
          const button = event.target.closest('[data-category]');
          if (!button) return;
          selectedCategory = button.dataset.category;
          chips.querySelectorAll('[data-category]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
          categoryError.hidden = true;
        });

        sheet.querySelector('.keypad').addEventListener('click', (event) => {
          const key = event.target.closest('[data-key]')?.dataset.key;
          if (!key) return;
          errorEl.hidden = true;
          if (key === 'del') amount = amount.slice(0, -1);
          else if (key === 'clear') amount = '';
          else if (key === '.') {
            if (!amount.includes('.')) amount = amount ? `${amount}.` : '0.';
          } else {
            if (amount.includes('.') && amount.split('.')[1].length >= 2) return;
            if (amount === '0') amount = key;
            else if (amount.replace(/\D/g, '').length < 9) amount += key;
          }
          paintAmount();
        });

        sheet.querySelector('#receipt-input').addEventListener('change', async (event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          if (!file.type.startsWith('image/')) {
            toast('That file is not an image. Use a JPG or PNG.', 'error');
            return;
          }
          if (file.size > 8 * 1024 * 1024) {
            toast('Upload failed. The photo is over 8 MB.', 'error');
            return;
          }
          pendingBlob = file;
          await paintReceipt();
        });

        receiptSlot.addEventListener('click', (event) => {
          if (!event.target.closest('[data-act="remove-receipt"]')) return;
          pendingBlob = null;
          receiptKey = '';
          paintReceipt();
        });

        sheet.querySelector('[data-act="close"]').addEventListener('click', close);

        sheet.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
          const saveBtn = event.currentTarget;
          const minor = parseAmountToMinor(amount);
          if (!minor || minor <= 0) {
            errorEl.hidden = false;
            amountEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
            return;
          }
          if (!selectedCategory) {
            categoryError.hidden = false;
            return;
          }
          setBusy(saveBtn, true, transaction ? 'Saving' : 'Adding');
          try {
            if (pendingBlob) {
              receiptKey = await saveLocalFile(pendingBlob);
            }
            const dateValue = sheet.querySelector('#tx-date').value;
            const row = {
              ...(transaction || {}),
              type: selectedType,
              category_id: selectedCategory,
              wallet_id: walletSelect.value || null,
              amount_minor: minor,
              note: sheet.querySelector('#tx-title').value.trim() || null,
              receipt_key: receiptKey || null,
              transaction_at: dateValue ? inputValueToMs(dateValue, transaction?.transaction_at) : Date.now(),
              is_pending: 0,
            };
            await putRow('transactions', row);
            window.dispatchEvent(new Event('wp:changed'));
            close();
            toast(transaction ? 'Transaction updated.' : 'Transaction added.');
            resolve(row);
          } catch (error) {
            setBusy(saveBtn, false);
            toast(`Could not save. ${error.message}`, 'error');
          }
        });

        sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
          if (!transaction) return;
          const { confirmSheet } = await import('../ui.js');
          const ok = await confirmSheet({
            title: 'Delete transaction?',
            message: 'It disappears from your totals on every device. This cannot be undone.',
            confirmLabel: 'Delete',
            danger: true,
          });
          if (!ok) return;
          await softDeleteRow('transactions', transaction.id);
          if (transaction.receipt_key) await deleteReceipt(transaction.receipt_key);
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Deleted. The totals are updated.');
          resolve(null);
        });
      },
    }).then(() => {
      openEntry = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve();
    });
    openEntry = true;
  });
}

/** Read-only detail, reached by tapping a row in Activity. */
export async function openTransactionDetail(transaction) {
  const [categories, wallets] = await Promise.all([getAll('categories'), getAll('wallets')]);
  const category = categories.find((row) => row.id === transaction.category_id);
  const wallet = wallets.find((row) => row.id === transaction.wallet_id);
  let receiptHtml = '';
  if (transaction.receipt_key) {
    if (transaction.receipt_key.startsWith('loc_')) {
      const local = await getLocalFile(transaction.receipt_key);
      if (local) {
        const url = URL.createObjectURL(local.blob);
        receiptHtml = `<img class="receipt-image" src="${url}" alt="Receipt for this transaction" />`;
      }
    } else {
      receiptHtml = `<img class="receipt-image" src="${escapeHtml(receiptUrl(transaction.receipt_key))}" alt="Receipt for this transaction" loading="lazy" />`;
    }
  }

  return openSheet({
    title: 'Transaction details',
    render: (close) => `
      <div class="sheet-head">
        <div>
          <p class="field-hint">${escapeHtml(fmtDate(transaction.transaction_at, 'long'))}${wallet ? ` · ${escapeHtml(wallet.name)}` : ''}</p>
          <h2 class="sheet-title" style="font-size:var(--fs-2xl)">${escapeHtml(category?.name || 'Transaction')}</h2>
        </div>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="amount-box">
          <div class="amount-type"><span>${transaction.type === 'income' ? 'Income' : 'Expense'}</span><span>${escapeHtml(fmtDate(transaction.transaction_at))}</span></div>
          <div class="amount-value ${transaction.type}">${fmtMoney(transaction.amount_minor)}</div>
        </div>
        ${transaction.note ? `<div class="field"><span class="label">Title</span><p>${escapeHtml(transaction.note)}</p></div>` : ''}
        ${receiptHtml}
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">Close</button>
          <button class="btn primary" type="button" data-act="edit">Edit</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      sheet.querySelector('[data-act="edit"]').addEventListener('click', () => {
        close();
        openEntrySheet({ transaction });
      });
    },
  });
}

```

## `public/js/views/not-found.js`

```js
import { icon } from '../ui.js';

export async function render(root) {
  root.className = 'view';
  root.innerHTML = `
    <div class="empty" style="margin-top:12vh">
      <div class="empty-icon">${icon('search', 24)}</div>
      <h1 style="font-size:22px;font-weight:800;letter-spacing:-0.01em">Page not found</h1>
      <p>That address is not part of WalletPlanner. The ledger itself is one tap away.</p>
      <a class="btn primary" href="/" data-route="/">Back to home</a>
    </div>`;
  root.querySelector('[data-route]').addEventListener('click', (event) => {
    event.preventDefault();
    import('../router.js').then(({ navigate }) => navigate('/'));
  });
}

```

## `public/js/views/onboarding.js`

```js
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
    body: 'Set a monthly cap or just your expected income. WalletPlanner divides what is left by the days remaining.',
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
          <span class="brand"><span class="brand-mark">${icon('ledger', 22)}</span> WalletPlanner</span>
          ${index < SLIDES.length - 1 ? '<button class="onboard-skip" type="button" data-skip>Skip</button>' : ''}
        </div>

        <div class="slides">
          <section class="slide active">
            <div class="slide-art">${slide.art()}</div>
            <p class="onboarding-step">Step ${index + 1} of ${SLIDES.length}</p>
            <h1>${slide.title}</h1>
            <p>${slide.body}</p>
            ${index === SLIDES.length - 1 ? `
              <div class="field" style="margin-top:20px;max-width:280px">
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
          <button class="btn primary lg" type="button" data-next style="width:100%">
            ${index === SLIDES.length - 1 ? 'Start tracking' : 'Continue'} ${icon('arrowRight', 18)}
          </button>
          ${index > 0 ? '<button class="btn ghost" type="button" data-back style="width:100%">Back</button>' : '<p class="field-hint" style="text-align:center">No account. No ads. Your data stays yours.</p>'}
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
    localStorage.setItem('wp_onboarded', '1');
    document.body.classList.remove('is-onboarding');
    window.dispatchEvent(new Event('wp:changed'));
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

```

## `public/js/views/settings.js`

```js
/**
 * Settings: money defaults, appearance, wallets, categories, recurring bills,
 * local data, and the optional server connection.
 */

import {
  loadAll, walletBalances, defaultWallet,
} from '../store.js';
import {
  escapeHtml, fmtMoney, fmtDate, icon, openSheet, closeSheet, toast, setBusy,
  parseAmountToMinor, currencyInfo, CURRENCIES, todayInputValue,
} from '../ui.js';
import {
  getSettings, saveSettings, putRow, softDeleteRow, exportAll, importAll,
  getAll, outboxCount, getMeta,
} from '../db-offline.js';
import { syncNow } from '../api.js';

const ACCENTS = [
  { id: 'teal', label: 'Teal', color: '#0f6f5c' },
  { id: 'blue', label: 'Blue', color: '#1c5fa8' },
  { id: 'clay', label: 'Clay', color: '#a1502f' },
  { id: 'plum', label: 'Plum', color: '#6d4a7c' },
];

const ICON_CHOICES = ['tag', 'coin', 'briefcase', 'cutlery', 'basket', 'bus', 'book', 'gamepad', 'heart', 'bag', 'piggy', 'gift', 'wallet', 'home', 'flag', 'sparkles'];
const COLORS = ['#0f6f5c', '#1c6fa8', '#1f7a5a', '#9a6a12', '#c2410c', '#a16207', '#b23a48', '#b35c44', '#7c5c2e', '#2f9e6e'];

export function applyTheme() {
  const settings = getSettings();
  const dark = settings.theme === 'dark'
    || (settings.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.accent = settings.accent || 'teal';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#131614' : '#f4f6f4');
}

export async function render(root) {
  const data = await loadAll();
  const settings = data.settings;
  const balances = walletBalances(data);
  const preferred = defaultWallet(data);
  const pending = await outboxCount();
  const lastSync = await getMeta('last_sync', 0);
  const recurring = data.recurring.slice().sort((a, b) => a.note?.localeCompare(b.note || '') || 0);

  root.className = 'view';
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Settings</h1>
        <p class="page-sub">Stored on this device. Sync is optional.</p>
      </div>
    </div>

    <p class="settings-section-title">Money</p>
    <div class="list-card">
      <button class="setting-row" type="button" data-income>
        <span class="setting-icon">${icon('wallet', 18)}</span>
        <span class="setting-main">
          <span class="setting-title">Monthly income</span>
          <span class="setting-sub">Used for safe to spend when no budget is set</span>
        </span>
        <span class="setting-value">${settings.monthly_income_minor ? fmtMoney(settings.monthly_income_minor) : 'Not set'}</span>
        ${icon('chevronRight', 18)}
      </button>
      <label class="setting-row">
        <span class="setting-icon">${icon('coin', 18)}</span>
        <span class="setting-main">
          <span class="setting-title">Currency</span>
          <span class="setting-sub">Applies to every amount</span>
        </span>
        <select class="select" id="currency" style="width:auto;min-height:44px;max-width:130px" aria-label="Currency">
          ${CURRENCIES.map((item) => `<option value="${item.code}" ${settings.currency === item.code ? 'selected' : ''}>${item.code} ${item.symbol}</option>`).join('')}
        </select>
      </label>
    </div>

    <p class="settings-section-title">Appearance</p>
    <div class="list-card">
      <div class="setting-row stack">
        <span class="setting-icon">${icon('sun', 18)}</span>
        <span class="setting-main"><span class="setting-title">Theme</span><span class="setting-sub">Follows your system by default</span></span>
        <div class="segmented" role="group" aria-label="Theme">
          ${['auto', 'light', 'dark'].map((value) => `<button type="button" data-theme="${value}" aria-pressed="${settings.theme === value}">${value[0].toUpperCase()}${value.slice(1)}</button>`).join('')}
        </div>
      </div>
      <div class="setting-row stack">
        <span class="setting-icon">${icon('sparkles', 18)}</span>
        <span class="setting-main"><span class="setting-title">Accent</span><span class="setting-sub">Buttons, links and highlights</span></span>
        <div class="swatches" role="group" aria-label="Accent colour">
          ${ACCENTS.map((accent) => `<button class="swatch" type="button" data-accent="${accent.id}"
            style="background:${accent.color}" aria-label="${accent.label}" aria-pressed="${settings.accent === accent.id}"></button>`).join('')}
        </div>
      </div>
    </div>

    <p class="settings-section-title">Wallets</p>
    <div class="list-card">
      ${balances.map(({ wallet, balance }) => `
        <button class="setting-row" type="button" data-wallet="${escapeHtml(wallet.id)}">
          <span class="setting-icon" style="background:${escapeHtml(wallet.color_hex)}22;color:${escapeHtml(wallet.color_hex)}">${icon('wallet', 18)}</span>
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(wallet.name)}</span>
            <span class="setting-sub">${escapeHtml(wallet.type)}${wallet.is_default ? ' · default' : ''}</span>
          </span>
          <span class="setting-value">${fmtMoney(balance)}</span>
          ${icon('chevronRight', 18)}
        </button>`).join('')}
      <button class="setting-row" type="button" data-add-wallet>
        <span class="setting-icon">${icon('plus', 18)}</span>
        <span class="setting-main"><span class="setting-title">Add wallet</span><span class="setting-sub">Cash, bank, card or savings</span></span>
      </button>
    </div>

    <p class="settings-section-title">Categories</p>
    <div class="list-card">
      ${data.categories.map((category) => `
        <button class="setting-row" type="button" data-category="${escapeHtml(category.id)}">
          <span class="setting-icon" style="background:${escapeHtml(category.color_hex)}22;color:${escapeHtml(category.color_hex)}">${icon(category.icon_key, 18)}</span>
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(category.name)}</span>
            <span class="setting-sub">${category.type === 'income' ? 'Income' : 'Expense'}${category.is_default ? ' · built in' : ''}</span>
          </span>
          ${icon('chevronRight', 18)}
        </button>`).join('')}
      <button class="setting-row" type="button" data-add-category>
        <span class="setting-icon">${icon('plus', 18)}</span>
        <span class="setting-main"><span class="setting-title">Add category</span><span class="setting-sub">Name it, pick a colour and icon</span></span>
      </button>
    </div>

    <p class="settings-section-title">Recurring</p>
    <div class="list-card">
      ${recurring.length ? recurring.map((row) => `
        <button class="setting-row" type="button" data-recurring="${escapeHtml(row.id)}">
          <span class="setting-icon">${icon('repeat', 18)}</span>
          <span class="setting-main">
            <span class="setting-title">${escapeHtml(row.note || 'Recurring entry')}</span>
            <span class="setting-sub">${escapeHtml(repeatLabel(row))}</span>
          </span>
          <span class="setting-value">${row.type === 'income' ? '+' : '−'}${fmtMoney(row.amount_minor)}</span>
        </button>`).join('') : `
        <div class="setting-row"><span class="setting-main"><span class="setting-sub">No recurring entries yet. Add rent, a subscription or an allowance.</span></span></div>`}
      <button class="setting-row" type="button" data-add-recurring>
        <span class="setting-icon">${icon('plus', 18)}</span>
        <span class="setting-main"><span class="setting-title">Add recurring entry</span><span class="setting-sub">A bill or income that repeats</span></span>
      </button>
    </div>

    <p class="settings-section-title">Data</p>
    <div class="list-card">
      <button class="setting-row" type="button" data-export-json>
        <span class="setting-icon">${icon('download', 18)}</span>
        <span class="setting-main"><span class="setting-title">Export backup</span><span class="setting-sub">All records as a JSON file</span></span>
      </button>
      <label class="setting-row" style="cursor:pointer">
        <span class="setting-icon">${icon('upload', 18)}</span>
        <span class="setting-main"><span class="setting-title">Import backup</span><span class="setting-sub">Merges records by id</span></span>
        <input type="file" id="import-file" accept="application/json,.json" class="sr-only" />
      </label>
      <button class="setting-row" type="button" data-export-csv>
        <span class="setting-icon">${icon('file', 18)}</span>
        <span class="setting-main"><span class="setting-title">Export CSV</span><span class="setting-sub">For a spreadsheet</span></span>
      </button>
      <button class="setting-row" type="button" data-clear>
        <span class="setting-icon" style="color:var(--danger-color)">${icon('trash', 18)}</span>
        <span class="setting-main"><span class="setting-title" style="color:var(--danger-color)">Delete all data</span><span class="setting-sub">Removes records and settings from this device</span></span>
      </button>
    </div>

    <p class="settings-section-title">Sync (optional)</p>
    <div class="list-card">
      <div class="setting-row" style="flex-wrap:wrap">
        <span class="setting-icon">${icon('cloud', 18)}</span>
        <span class="setting-main">
          <span class="setting-title">Backup server</span>
          <span class="setting-sub">${pending ? `${pending} change${pending === 1 ? '' : 's'} waiting` : 'All changes saved locally'} · last sync ${lastSync ? escapeHtml(fmtDate(lastSync)) : 'never'}</span>
        </span>
        <button class="btn sm" type="button" data-sync-now>${icon('refresh', 14)} Sync now</button>
      </div>
      <div class="setting-row" style="display:grid;gap:12px;align-items:stretch">
        <div class="field" style="width:100%">
          <label class="label" for="api-base">Server URL</label>
          <input class="input" id="api-base" type="url" inputmode="url" placeholder="https://wallet-planner.example.workers.dev"
            value="${escapeHtml(settings.api_base)}" autocomplete="off" />
        </div>
        <div class="field" style="width:100%">
          <label class="label" for="api-token">Access token <span class="field-hint">only if the server sets API_TOKEN</span></label>
          <input class="input" id="api-token" type="password" placeholder="Optional bearer token"
            value="${escapeHtml(settings.api_token)}" autocomplete="off" />
        </div>
        <button class="btn" type="button" data-save-sync>Save connection</button>
      </div>
    </div>

    <p class="settings-section-title">About</p>
    <div class="list-card">
      <div class="setting-row">
        <span class="setting-icon">${icon('info', 18)}</span>
        <span class="setting-main">
          <span class="setting-title">WalletPlanner 1.0</span>
          <span class="setting-sub">Offline first. No account needed. Data stays in this browser until you sync or export it.</span>
        </span>
      </div>
      <div class="setting-row">
        <span class="setting-main"><span class="setting-sub">Built on the data model of the Budget Planner Android app. Money is kept in ${escapeHtml(currencyInfo(settings.currency).label.toLowerCase())} minor units.</span></span>
      </div>
    </div>`;

  /* Money */
  root.querySelector('[data-income]').addEventListener('click', () => openIncomeSheet(settings.monthly_income_minor, root));
  root.querySelector('#currency').addEventListener('change', (event) => {
    saveSettings({ currency: event.target.value, locale: currencyInfo(event.target.value).locale });
    toast('Currency updated.');
    render(root);
  });

  /* Appearance */
  root.querySelectorAll('[data-theme]').forEach((button) => {
    button.addEventListener('click', () => {
      saveSettings({ theme: button.dataset.theme });
      applyTheme();
      render(root);
    });
  });
  root.querySelectorAll('[data-accent]').forEach((button) => {
    button.addEventListener('click', () => {
      saveSettings({ accent: button.dataset.accent });
      applyTheme();
      render(root);
    });
  });

  /* Wallets */
  root.querySelectorAll('[data-wallet]').forEach((button) => {
    button.addEventListener('click', () => {
      const wallet = data.wallets.find((row) => row.id === button.dataset.wallet);
      if (wallet) openWalletSheet(wallet, data.wallets.length, root);
    });
  });
  root.querySelector('[data-add-wallet]').addEventListener('click', () => openWalletSheet(null, data.wallets.length, root));

  /* Categories */
  root.querySelectorAll('[data-category]').forEach((button) => {
    button.addEventListener('click', () => {
      const category = data.categories.find((row) => row.id === button.dataset.category);
      if (category) openCategorySheet(category, root);
    });
  });
  root.querySelector('[data-add-category]').addEventListener('click', () => openCategorySheet(null, root));

  /* Recurring */
  root.querySelectorAll('[data-recurring]').forEach((button) => {
    button.addEventListener('click', () => {
      const row = data.recurring.find((item) => item.id === button.dataset.recurring);
      if (row) openRecurringSheet(row, data, root);
    });
  });
  root.querySelector('[data-add-recurring]').addEventListener('click', () => openRecurringSheet(null, data, root));

  /* Data */
  root.querySelector('[data-export-json]').addEventListener('click', exportJson);
  root.querySelector('[data-export-csv]').addEventListener('click', () => exportCsv(data));
  root.querySelector('#import-file').addEventListener('change', (event) => importJson(event, root));
  root.querySelector('[data-clear]').addEventListener('click', () => clearData(root));

  /* Sync */
  root.querySelector('[data-save-sync]').addEventListener('click', () => {
    saveSettings({
      api_base: root.querySelector('#api-base').value.trim(),
      api_token: root.querySelector('#api-token').value.trim(),
    });
    toast('Connection saved. Syncing now.');
    syncNow();
  });
  root.querySelector('[data-sync-now]').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    setBusy(button, true, 'Syncing');
    const result = await syncNow();
    setBusy(button, false);
    if (result.skipped) toast('You are offline. Changes stay queued.', 'error');
    else if (result.ok) toast('Everything is up to date.');
    else toast(`Sync failed. ${result.error}`, 'error');
    render(root);
  });
}

/* --------------------------------- Sheets -------------------------------- */

function openIncomeSheet(currentMinor, root) {
  const decimals = 10 ** currencyInfo(getSettings().currency).decimals;
  openSheet({
    title: 'Monthly income',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">Monthly income</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="i-amount">Expected income each month</label>
          <input class="input" id="i-amount" inputmode="decimal" autocomplete="off"
            value="${currentMinor ? (currentMinor / decimals).toFixed(2) : ''}" placeholder="0.00" />
          <p class="field-hint">Safe to spend uses this when the month has no budget cap.</p>
          <p class="field-error" id="i-error" hidden>Enter a number, or 0 to clear it.</p>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">Cancel</button>
          <button class="btn primary" type="button" data-act="save">Save</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelectorAll('[data-act="close"]').forEach((b) => b.addEventListener('click', close));
      sheet.querySelector('[data-act="save"]').addEventListener('click', (event) => {
        const raw = sheet.querySelector('#i-amount').value.trim();
        const minor = raw ? parseAmountToMinor(raw) : 0;
        if (raw && (minor <= 0 || !Number.isFinite(minor))) {
          sheet.querySelector('#i-error').hidden = false;
          return;
        }
        saveSettings({ monthly_income_minor: minor });
        closeSheet();
        toast(minor ? 'Monthly income saved.' : 'Monthly income cleared.');
        render(root);
      });
    },
  });
}

function openWalletSheet(wallet, walletCount, root) {
  openSheet({
    title: wallet ? 'Edit wallet' : 'Add wallet',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${wallet ? 'Edit wallet' : 'Add wallet'}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field"><label class="label" for="w-name">Name</label>
          <input class="input" id="w-name" maxlength="40" placeholder="e.g. Bank account" value="${escapeHtml(wallet?.name || '')}" required />
          <p class="field-error" id="w-error" hidden>Give the wallet a name.</p>
        </div>
        <div class="form-row">
          <div class="field"><label class="label" for="w-type">Type</label>
            <select class="select" id="w-type">
              ${['cash', 'bank', 'card', 'savings'].map((type) => `<option value="${type}" ${wallet?.type === type ? 'selected' : ''}>${type[0].toUpperCase()}${type.slice(1)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="label" for="w-opening">Opening balance</label>
            <input class="input" id="w-opening" inputmode="decimal"
              value="${wallet ? (wallet.opening_balance_minor / 10 ** currencyInfo(getSettings().currency).decimals).toFixed(2) : '0.00'}" />
          </div>
        </div>
        <label class="setting-row" style="border:0;padding:4px 0;gap:12px">
          <span class="setting-main"><span class="setting-title">Use as default</span><span class="setting-sub">Pre-selected for new entries</span></span>
          <button class="switch" type="button" role="switch" aria-checked="${wallet?.is_default ? 'true' : 'false'}" data-default></button>
        </label>
        <div class="sheet-actions">
          ${wallet && walletCount > 1 ? '<button class="btn danger" type="button" data-act="delete">Delete</button>' : ''}
          <button class="btn primary" type="button" data-act="save">Save wallet</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const toggle = sheet.querySelector('[data-default]');
      toggle.addEventListener('click', () => toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true')));
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const name = sheet.querySelector('#w-name').value.trim();
        if (!name) {
          sheet.querySelector('#w-error').hidden = false;
          return;
        }
        setBusy(save, true);
        try {
          const makeDefault = toggle.getAttribute('aria-checked') === 'true';
          if (makeDefault) {
            for (const other of (await getAll('wallets')).filter((row) => row.is_default && row.id !== wallet?.id)) {
              await putRow('wallets', { ...other, is_default: 0 });
            }
          }
          await putRow('wallets', {
            ...(wallet || {}),
            name,
            type: sheet.querySelector('#w-type').value,
            opening_balance_minor: parseAmountToMinor(sheet.querySelector('#w-opening').value || '0'),
            is_default: makeDefault ? 1 : (wallet?.is_default ? 1 : 0),
            color_hex: wallet?.color_hex || '#0f6f5c',
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Wallet saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('wallets', wallet.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast('Wallet deleted. Its transactions stay in the ledger.');
        render(root);
      });
    },
  });
}

function openCategorySheet(category, root) {
  openSheet({
    title: category ? 'Edit category' : 'Add category',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${category ? 'Edit category' : 'Add category'}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field"><label class="label" for="cat-name">Name</label>
          <input class="input" id="cat-name" maxlength="32" placeholder="e.g. Pet care" value="${escapeHtml(category?.name || '')}" />
          <p class="field-error" id="cat-error" hidden>Give the category a name.</p>
        </div>
        <div class="field"><span class="label">Type</span>
          <div class="segmented" style="width:100%" role="group" aria-label="Category type">
            <button type="button" data-cat-type="expense" aria-pressed="${(category?.type || 'expense') === 'expense'}" style="flex:1">Expense</button>
            <button type="button" data-cat-type="income" aria-pressed="${category?.type === 'income'}" style="flex:1">Income</button>
          </div>
        </div>
        <div class="field"><span class="label">Colour</span>
          <div class="swatches" id="cat-colors">
            ${COLORS.map((color) => `<button class="swatch" type="button" data-color="${color}" style="background:${color}"
              aria-label="Colour ${color}" aria-pressed="${(category?.color_hex || COLORS[0]) === color}"></button>`).join('')}
          </div>
        </div>
        <div class="field"><span class="label">Icon</span>
          <div class="chips" id="cat-icons">
            ${ICON_CHOICES.map((key) => `<button class="chip" type="button" data-icon="${key}" aria-pressed="${(category?.icon_key || 'tag') === key}" aria-label="${key}">${icon(key, 18)}</button>`).join('')}
          </div>
        </div>
        <div class="sheet-actions">
          ${category && !category.is_default ? '<button class="btn danger" type="button" data-act="delete">Delete</button>' : ''}
          <button class="btn primary" type="button" data-act="save">Save category</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      let type = category?.type || 'expense';
      let color = category?.color_hex || COLORS[0];
      let iconKey = category?.icon_key || 'tag';
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelectorAll('[data-cat-type]').forEach((button) => {
        button.addEventListener('click', () => {
          type = button.dataset.catType;
          sheet.querySelectorAll('[data-cat-type]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
        });
      });
      sheet.querySelector('#cat-colors').addEventListener('click', (event) => {
        const button = event.target.closest('[data-color]');
        if (!button) return;
        color = button.dataset.color;
        sheet.querySelectorAll('[data-color]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
      });
      sheet.querySelector('#cat-icons').addEventListener('click', (event) => {
        const button = event.target.closest('[data-icon]');
        if (!button) return;
        iconKey = button.dataset.icon;
        sheet.querySelectorAll('[data-icon]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
      });
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const name = sheet.querySelector('#cat-name').value.trim();
        if (!name) {
          sheet.querySelector('#cat-error').hidden = false;
          return;
        }
        setBusy(save, true);
        try {
          await putRow('categories', {
            ...(category || {}),
            name,
            type,
            color_hex: color,
            icon_key: iconKey,
            is_default: category?.is_default || 0,
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Category saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('categories', category.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast('Category removed. Past entries keep their totals.');
        render(root);
      });
    },
  });
}

function repeatLabel(row) {
  const day = row.repeat_month_days ? ` on day ${row.repeat_month_days}` : '';
  if (row.repeat_type === 'monthly') return `Every month${day}`;
  if (row.repeat_type === 'weekly') return 'Every week';
  if (row.repeat_type === 'yearly') return 'Every year';
  return 'Every day';
}

function openRecurringSheet(existing, data, root) {
  openSheet({
    title: existing ? 'Recurring entry' : 'Add recurring entry',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">${existing ? 'Recurring entry' : 'Add recurring entry'}</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field"><label class="label" for="r-note">Title</label>
          <input class="input" id="r-note" maxlength="60" placeholder="e.g. Phone plan" value="${escapeHtml(existing?.note || '')}" />
        </div>
        <div class="form-row">
          <div class="field"><label class="label" for="r-amount">Amount</label>
            <input class="input" id="r-amount" inputmode="decimal" value="${existing ? (existing.amount_minor / 10 ** currencyInfo(getSettings().currency).decimals).toFixed(2) : ''}" placeholder="0.00" />
          </div>
          <div class="field"><label class="label" for="r-type">Type</label>
            <select class="select" id="r-type">
              <option value="expense" ${existing?.type !== 'income' ? 'selected' : ''}>Expense</option>
              <option value="income" ${existing?.type === 'income' ? 'selected' : ''}>Income</option>
            </select>
          </div>
        </div>
        <div class="field"><label class="label" for="r-category">Category</label>
          <select class="select" id="r-category">
            ${data.categories.map((category) => `<option value="${escapeHtml(category.id)}" ${existing?.category_id === category.id ? 'selected' : ''}>${escapeHtml(category.name)}</option>`).join('')}
          </select>
        </div>
        <div class="form-row">
          <div class="field"><label class="label" for="r-repeat">Repeat</label>
            <select class="select" id="r-repeat">
              ${['monthly', 'weekly', 'yearly', 'daily'].map((type) => `<option value="${type}" ${existing?.repeat_type === type ? 'selected' : ''}>${type[0].toUpperCase()}${type.slice(1)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="label" for="r-day">Day of month</label>
            <input class="input" id="r-day" type="number" min="1" max="31" value="${escapeHtml(existing?.repeat_month_days || '1')}" />
          </div>
        </div>
        <p class="field-error" id="r-error" hidden>Enter an amount greater than zero.</p>
        <div class="sheet-actions">
          ${existing ? '<button class="btn danger" type="button" data-act="delete">Delete</button>' : ''}
          <button class="btn primary" type="button" data-act="save">Save</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      const save = sheet.querySelector('[data-act="save"]');
      save.addEventListener('click', async () => {
        const minor = parseAmountToMinor(sheet.querySelector('#r-amount').value);
        if (!minor || minor <= 0) {
          sheet.querySelector('#r-error').hidden = false;
          return;
        }
        setBusy(save, true);
        try {
          await putRow('recurring_transactions', {
            ...(existing || {}),
            note: sheet.querySelector('#r-note').value.trim() || null,
            amount_minor: minor,
            type: sheet.querySelector('#r-type').value,
            category_id: sheet.querySelector('#r-category').value,
            repeat_type: sheet.querySelector('#r-repeat').value,
            repeat_month_days: sheet.querySelector('#r-day').value || '',
            repeat_start_date_millis: existing?.repeat_start_date_millis || Date.now(),
            repeat_end_type: existing?.repeat_end_type || 'never',
            repeat_interval: existing?.repeat_interval || 1,
            repeat_week_days: existing?.repeat_week_days || '',
          });
          window.dispatchEvent(new Event('wp:changed'));
          closeSheet();
          toast('Recurring entry saved.');
          render(root);
        } catch (error) {
          setBusy(save, false);
          toast(`Could not save. ${error.message}`, 'error');
        }
      });
      sheet.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
        await softDeleteRow('recurring_transactions', existing.id);
        window.dispatchEvent(new Event('wp:changed'));
        closeSheet();
        toast('Recurring entry removed.');
        render(root);
      });
    },
  });
}

/* ---------------------------------- Data --------------------------------- */

function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportJson() {
  const data = await exportAll();
  download(`wallet-planner-backup-${todayInputValue()}.json`, JSON.stringify(data, null, 2), 'application/json');
  toast('Backup downloaded.');
}

function exportCsv(data) {
  const categories = new Map(data.categories.map((row) => [row.id, row.name]));
  const wallets = new Map(data.wallets.map((row) => [row.id, row.name]));
  const header = ['date', 'type', 'category', 'wallet', 'amount_minor', 'amount', 'title'];
  const lines = [header.join(',')];
  for (const tx of data.transactions.slice().sort((a, b) => a.transaction_at - b.transaction_at)) {
    const cells = [
      new Date(tx.transaction_at).toISOString().slice(0, 10),
      tx.type,
      categories.get(tx.category_id) || '',
      wallets.get(tx.wallet_id) || '',
      tx.amount_minor,
      (tx.amount_minor / 100).toFixed(2),
      tx.note || '',
    ];
    lines.push(cells.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','));
  }
  download(`wallet-planner-${todayInputValue()}.csv`, lines.join('\n'), 'text/csv');
  toast('CSV downloaded.');
}

async function importJson(event, root) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.transactions)) {
      toast('Import failed. That file is not a WalletPlanner backup.', 'error');
      return;
    }
    await importAll(parsed);
    window.dispatchEvent(new Event('wp:changed'));
    toast('Backup merged. Your ledger is up to date.');
    render(root);
  } catch {
    toast('Import failed. The file is not valid JSON.', 'error');
  } finally {
    event.target.value = '';
  }
}

async function clearData(root) {
  const { confirmSheet } = await import('../ui.js');
  const ok = await confirmSheet({
    title: 'Delete all data?',
    message: 'Transactions, budgets, wallets and settings on this device are removed. Export a backup first if you might need them.',
    confirmLabel: 'Delete everything',
    danger: true,
  });
  if (!ok) return;
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase('wallet-planner');
    request.onsuccess = resolve;
    request.onerror = resolve;
    request.onblocked = resolve;
  });
  localStorage.removeItem('wp_settings');
  localStorage.removeItem('wp_api_token');
  localStorage.removeItem('wp_api_base');
  localStorage.removeItem('wp_onboarded');
  toast('All local data deleted.');
  setTimeout(() => window.location.assign('/?reset=1'), 600);
}

```

## `public/js/views/transactions.js`

```js
/**
 * Activity: searchable, filterable history grouped by day.
 */

import { loadAll } from '../store.js';
import {
  escapeHtml, fmtMoney, fmtDate, fmtDayLabel, icon, openSheet, closeSheet, toast, sumBy,
} from '../ui.js';
import { openEntrySheet, openTransactionDetail } from './entry-sheet.js';

const state = {
  query: '',
  type: 'all',
  wallet: 'all',
  category: 'all',
  from: '',
  to: '',
};

export async function render(root) {
  const data = await loadAll();
  const categories = new Map(data.categories.map((category) => [category.id, category]));
  const wallets = new Map(data.wallets.map((wallet) => [wallet.id, wallet]));
  const filtered = filterRows(data.transactions, state);
  const groups = groupByDay(filtered);
  const income = sumBy(filtered.filter((tx) => tx.type === 'income'), (tx) => tx.amount_minor);
  const expense = sumBy(filtered.filter((tx) => tx.type === 'expense'), (tx) => tx.amount_minor);
  const activeFilters = [state.wallet !== 'all', state.category !== 'all', Boolean(state.from || state.to)].filter(Boolean).length;

  root.className = 'view';
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Activity</h1>
        <p class="page-sub">${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'} · ${fmtMoney(income)} in · ${fmtMoney(expense)} out</p>
      </div>
      <button class="btn primary" type="button" data-add>${icon('plus', 18)} Add</button>
    </div>

    <div class="search-wrap" style="margin-bottom:12px">
      ${icon('search', 18)}
      <input class="input" type="search" id="tx-search" placeholder="Search titles and notes"
        value="${escapeHtml(state.query)}" aria-label="Search transactions" autocomplete="off" />
    </div>

    <div class="chips" role="group" aria-label="Filter by type">
      ${[['all', 'All'], ['expense', 'Expenses'], ['income', 'Income']].map(([value, label]) => `
        <button class="chip" type="button" data-type="${value}" aria-pressed="${state.type === value}">${label}</button>`).join('')}
      <button class="chip" type="button" data-filters aria-pressed="${activeFilters > 0}">
        ${icon('filter', 16)} Filters${activeFilters ? ` (${activeFilters})` : ''}
      </button>
    </div>

    <div id="tx-results" style="margin-top:12px">
      ${filtered.length ? groups : emptyState(data.transactions.length === 0)}
    </div>`;

  const search = root.querySelector('#tx-search');
  search.addEventListener('input', () => {
    state.query = search.value;
    const position = search.selectionStart;
    render(root).then(() => {
      const next = root.querySelector('#tx-search');
      next.focus({ preventScroll: true });
      next.setSelectionRange(position, position);
    });
  });

  root.querySelectorAll('[data-type]').forEach((button) => {
    button.addEventListener('click', () => {
      state.type = button.dataset.type;
      render(root);
    });
  });

  root.querySelector('[data-add]').addEventListener('click', () => openEntrySheet({ type: 'expense' }));

  root.querySelector('[data-filters]').addEventListener('click', () => openFilters(data, root));

  root.querySelectorAll('[data-tx]').forEach((button) => {
    button.addEventListener('click', async () => {
      const tx = data.transactions.find((row) => row.id === button.dataset.tx);
      if (tx) await openTransactionDetail(tx);
    });
  });

  root.querySelectorAll('[data-route]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      import('../router.js').then(({ navigate }) => navigate(link.getAttribute('data-route')));
    });
  });

  function emptyState(noData) {
    return `<div class="empty">
      <div class="empty-icon">${icon(noData ? 'inbox' : 'search', 24)}</div>
      <h3>${noData ? 'No transactions yet' : 'No matches'}</h3>
      <p>${noData
        ? 'Add an expense or income entry and it appears here, newest first.'
        : 'Try a shorter search, another wallet, or clear the filters.'}</p>
      ${noData
        ? '<button class="btn primary" type="button" data-add>Add an expense</button>'
        : '<button class="btn" type="button" data-clear>Clear filters</button>'}
    </div>`;
  }

  root.querySelectorAll('[data-clear]').forEach((button) => {
    button.addEventListener('click', () => {
      Object.assign(state, { query: '', type: 'all', wallet: 'all', category: 'all', from: '', to: '' });
      render(root);
    });
  });

  function groupByDay(rows) {
    const sorted = rows.slice().sort((a, b) => b.transaction_at - a.transaction_at);
    const map = new Map();
    for (const tx of sorted) {
      const key = new Date(tx.transaction_at).toDateString();
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(tx);
    }
    return [...map.entries()].map(([key, list]) => {
      const net = sumBy(list, (tx) => (tx.type === 'income' ? tx.amount_minor : -tx.amount_minor));
      return `
        <div>
          <div class="tx-group-label">
            <span>${escapeHtml(fmtDayLabel(list[0].transaction_at))}</span>
            <span>${net >= 0 ? '+' : '−'}${fmtMoney(Math.abs(net))}</span>
          </div>
          <div class="tx-list">
            ${list.map((tx) => row(tx)).join('')}
          </div>
        </div>`;
    }).join('');
  }

  function row(tx) {
    const category = categories.get(tx.category_id);
    const wallet = wallets.get(tx.wallet_id);
    return `
      <button class="tx-row" type="button" data-tx="${escapeHtml(tx.id)}">
        <span class="avatar" style="background:${escapeHtml(category?.color_hex || '#7b857f')}22;color:${escapeHtml(category?.color_hex || '#7b857f')}">
          ${icon(category?.icon_key || 'tag', 20)}
        </span>
        <span class="tx-main">
          <span class="tx-title">${escapeHtml(tx.note || category?.name || 'Transaction')}</span>
          <span class="tx-meta">${escapeHtml(category?.name || 'Uncategorised')}${wallet ? ` · ${escapeHtml(wallet.name)}` : ''}${tx.receipt_key ? ` · ${icon('receipt', 12)}` : ''}</span>
        </span>
        <span class="tx-amount ${tx.type}">${tx.type === 'income' ? '+' : '−'}${fmtMoney(tx.amount_minor)}</span>
      </button>`;
  }
}

function filterRows(rows, filters) {
  const query = filters.query.trim().toLowerCase();
  const from = filters.from ? new Date(`${filters.from}T00:00:00`).getTime() : null;
  const to = filters.to ? new Date(`${filters.to}T23:59:59`).getTime() : null;
  return rows.filter((tx) => {
    if (filters.type !== 'all' && tx.type !== filters.type) return false;
    if (filters.wallet !== 'all' && tx.wallet_id !== filters.wallet) return false;
    if (filters.category !== 'all' && tx.category_id !== filters.category) return false;
    if (from && tx.transaction_at < from) return false;
    if (to && tx.transaction_at > to) return false;
    if (query) {
      const haystack = `${tx.note || ''}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function openFilters(data, root) {
  const draft = { ...state };
  openSheet({
    title: 'Filter activity',
    render: () => `
      <div class="sheet-head"><h2 class="sheet-title">Filter activity</h2>
        <button class="icon-btn" type="button" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="sheet-body">
        <div class="field">
          <label class="label" for="f-wallet">Wallet</label>
          <select class="select" id="f-wallet">
            <option value="all">All wallets</option>
            ${data.wallets.map((wallet) => `<option value="${escapeHtml(wallet.id)}" ${draft.wallet === wallet.id ? 'selected' : ''}>${escapeHtml(wallet.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="label" for="f-category">Category</label>
          <select class="select" id="f-category">
            <option value="all">All categories</option>
            ${data.categories.map((category) => `<option value="${escapeHtml(category.id)}" ${draft.category === category.id ? 'selected' : ''}>${escapeHtml(category.name)}</option>`).join('')}
          </select>
        </div>
        <div class="form-row">
          <div class="field">
            <label class="label" for="f-from">From</label>
            <input class="input" id="f-from" type="date" value="${escapeHtml(draft.from)}" />
          </div>
          <div class="field">
            <label class="label" for="f-to">To</label>
            <input class="input" id="f-to" type="date" value="${escapeHtml(draft.to)}" />
          </div>
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="reset">Reset</button>
          <button class="btn primary" type="button" data-act="apply">Apply filters</button>
        </div>
      </div>`,
    mount: (sheet, close) => {
      sheet.querySelector('[data-act="close"]').addEventListener('click', close);
      sheet.querySelector('[data-act="apply"]').addEventListener('click', () => {
        const from = sheet.querySelector('#f-from').value;
        const to = sheet.querySelector('#f-to').value;
        if (from && to && from > to) {
          toast('The start date is after the end date.', 'error');
          return;
        }
        state.wallet = sheet.querySelector('#f-wallet').value;
        state.category = sheet.querySelector('#f-category').value;
        state.from = from;
        state.to = to;
        closeSheet();
        render(root);
      });
      sheet.querySelector('[data-act="reset"]').addEventListener('click', () => {
        Object.assign(state, { wallet: 'all', category: 'all', from: '', to: '' });
        closeSheet();
        render(root);
      });
    },
  });
}

```

## `public/manifest.webmanifest`

```json
{
  "name": "WalletPlanner",
  "short_name": "WalletPlanner",
  "description": "Offline budget tracker with wallets, budgets and a daily safe-to-spend figure.",
  "id": "/",
  "start_url": "/?source=pwa",
  "scope": "/",
  "display": "standalone",
  "display_override": ["standalone", "minimal-ui"],
  "orientation": "portrait-primary",
  "background_color": "#f4f6f4",
  "theme_color": "#0f6f5c",
  "lang": "en",
  "dir": "ltr",
  "categories": ["finance", "productivity", "utilities"],
  "icons": [
    { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/icons/maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ],
  "shortcuts": [
    { "name": "Add expense", "short_name": "Add", "url": "/transactions?new=1", "icons": [{ "src": "/icons/icon-192.png", "sizes": "192x192" }] },
    { "name": "Budgets", "short_name": "Budgets", "url": "/budgets" }
  ]
}

```

## `public/sw.js`

```js
/* WalletPlanner service worker.
   Static shell: cache first, refresh in the background.
   API: network first, cached response when offline. */

const VERSION = 'wallet-planner-v8';
const SHELL_CACHE = `${VERSION}-shell`;
const DATA_CACHE = `${VERSION}-data`;

const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/css/theme.css',
  '/css/app.css',
  '/js/app.js',
  '/js/router.js',
  '/js/ui.js',
  '/js/api.js',
  '/js/db-offline.js',
  '/js/store.js',
  '/js/views/onboarding.js',
  '/js/views/dashboard.js',
  '/js/views/transactions.js',
  '/js/views/entry-sheet.js',
  '/js/views/budgets.js',
  '/js/views/analytics.js',
  '/js/views/settings.js',
  '/js/views/not-found.js',
  '/fonts/manrope-latin.woff2',
  '/fonts/manrope-latin-ext.woff2',
  '/icons/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

function isStatic(request) {
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  return ['style', 'script', 'font', 'image', 'manifest'].includes(request.destination)
    || url.pathname === '/' || url.pathname.endsWith('.html')
    || url.pathname === '/manifest.webmanifest';
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  const network = fetch(request).then((response) => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
    }
    return response;
  }).catch(() => null);
  return cached || (await network) || Response.error();
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      caches.open(DATA_CACHE).then((cache) => cache.put(request, copy));
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    if (cached) return cached;
    return new Response(JSON.stringify({ ok: false, error: { code: 'offline', message: 'No connection' } }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirst(request));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
        }
        return response;
      } catch {
        return (await caches.match('/index.html')) || (await caches.match('/')) || Response.error();
      }
    })());
    return;
  }

  if (isStatic(request)) event.respondWith(cacheFirst(request));
});

```

## `src/worker.js`

```js
/**
 * WalletPlanner API — Cloudflare Worker
 *
 * Routes (all under /api):
 *   GET    /api/health
 *   GET    /api/categories              POST /api/categories
 *   PUT    /api/categories/:id          DELETE /api/categories/:id
 *   GET    /api/transactions            POST /api/transactions
 *   PUT    /api/transactions/:id        DELETE /api/transactions/:id
 *   GET    /api/budgets                 POST /api/budgets
 *   PUT    /api/budgets/:id             DELETE /api/budgets/:id
 *   GET    /api/budget-details          POST /api/budget-details
 *   PUT    /api/budget-details/:id      DELETE /api/budget-details/:id
 *   GET    /api/goals                   POST /api/goals
 *   PUT    /api/goals/:id               DELETE /api/goals/:id
 *   GET    /api/goal-details            POST /api/goal-details
 *   GET    /api/wallets                 POST /api/wallets
 *   PUT    /api/wallets/:id             DELETE /api/wallets/:id
 *   GET    /api/recurring               (alias of /api/recurring-transactions)
 *   GET    /api/summary?year=&month=
 *   GET    /api/sync?since=             POST /api/sync   (batch offline mutations)
 *   POST   /api/files/upload            GET /api/files/:key   DELETE /api/files/:key
 *
 * Storage: D1 binding DB, R2 binding BUCKET, static assets binding ASSETS.
 * Deletes are soft (deleted_at) so that offline clients can pull tombstones.
 */

const TABLES = {
  categories: {
    columns: ['id', 'name', 'type', 'icon_key', 'color_hex', 'is_default', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'name', 'type'],
  },
  wallets: {
    columns: ['id', 'name', 'type', 'opening_balance_minor', 'color_hex', 'is_default', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'name', 'type'],
  },
  transactions: {
    columns: ['id', 'type', 'category_id', 'wallet_id', 'amount_minor', 'note', 'receipt_key', 'recurrence_template_id',
      'recurrence_occurrence_date_millis', 'transaction_at', 'is_pending', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'type', 'category_id', 'amount_minor', 'transaction_at'],
  },
  recurring_transactions: {
    columns: ['id', 'type', 'category_id', 'amount_minor', 'note', 'repeat_type', 'repeat_start_date_millis',
      'repeat_end_type', 'repeat_end_date_millis', 'repeat_interval', 'repeat_week_days', 'repeat_month_days',
      'last_processed_date_millis', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'type', 'category_id', 'amount_minor', 'repeat_type'],
  },
  budgets: {
    columns: ['id', 'amount_minor', 'month', 'year', 'is_every_month', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'amount_minor', 'month', 'year'],
  },
  budget_details: {
    columns: ['id', 'category_id', 'amount_minor', 'month', 'year', 'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'category_id', 'amount_minor', 'month', 'year'],
  },
  goals: {
    columns: ['id', 'name', 'target_amount_minor', 'saved_amount_minor', 'start_date_millis', 'target_date_millis',
      'icon_key', 'color_key', 'funding_type', 'funding_amount_minor',
      'auto_contribution_last_processed_year_month_key', 'is_force_completed', 'is_completed',
      'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'name', 'target_amount_minor', 'target_date_millis'],
  },
  goal_details: {
    columns: ['id', 'goal_id', 'amount_minor', 'type', 'contribution_year_month_key', 'is_pending',
      'created_at', 'updated_at', 'deleted_at'],
    required: ['id', 'goal_id', 'amount_minor', 'type'],
  },
};

const MAX_BODY_BYTES = 1_000_000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

const fail = (status, message, code = 'bad_request') =>
  json({ error: { code, message } }, status);

const nowMs = () => Date.now();

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

/** Coerce an incoming JSON value into the storage shape for a table column. */
function coerce(column, value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return column === 'icon_key' ? String(value) : Number(value);
  switch (column) {
    case 'amount_minor':
    case 'opening_balance_minor':
    case 'saved_amount_minor':
    case 'target_amount_minor':
    case 'funding_amount_minor':
    case 'transaction_at':
    case 'created_at':
    case 'updated_at':
    case 'deleted_at':
    case 'month':
    case 'year':
    case 'is_default':
    case 'is_pending':
    case 'is_every_month':
    case 'is_completed':
    case 'is_force_completed':
    case 'repeat_interval':
    case 'last_processed_date_millis':
    case 'repeat_start_date_millis':
    case 'repeat_end_date_millis':
    case 'recurrence_occurrence_date_millis':
    case 'start_date_millis':
    case 'target_date_millis':
    case 'contribution_year_month_key':
    case 'auto_contribution_last_processed_year_month_key':
      return Number(value);
    default:
      return typeof value === 'string' ? value : JSON.stringify(value);
  }
}

/**
 * Build and run an upsert for one validation-approved row.
 * `now` is the server timestamp written to updated_at.
 */
async function upsertRow(env, table, input, now) {
  const spec = TABLES[table];
  if (!spec) throw Object.assign(new Error(`Unknown table "${table}"`), { status: 404 });

  const row = {};
  for (const column of spec.columns) {
    if (column in input) row[column] = coerce(column, input[column]);
  }
  if (row.id === undefined || row.id === null || row.id === '') row.id = newId(table.slice(0, 3));
  for (const field of spec.required) {
    if (row[field] === undefined || row[field] === null || row[field] === '') {
      throw Object.assign(new Error(`Missing required field "${field}" for ${table}`), { status: 422 });
    }
  }
  if (table === 'transactions' && !row.transaction_at) row.transaction_at = now;
  if (row.created_at === undefined || row.created_at === null) row.created_at = now;
  row.updated_at = now;
  if (table === 'categories' && (row.icon_key == null || row.icon_key === '')) row.icon_key = 'tag';
  if (table === 'categories' && !row.color_hex) row.color_hex = '#2f9e6e';
  if (table === 'wallets' && !row.color_hex) row.color_hex = '#0f6f5c';
  if (table === 'wallets' && row.opening_balance_minor == null) row.opening_balance_minor = 0;
  if (table === 'recurring_transactions') {
    if (row.repeat_week_days == null) row.repeat_week_days = '';
    if (row.repeat_month_days == null) row.repeat_month_days = '';
  }
  if (table === 'goals' && row.saved_amount_minor == null) row.saved_amount_minor = 0;

  const columns = Object.keys(row).filter((c) => spec.columns.includes(c));
  const placeholders = columns.map(() => '?').join(', ');
  const updates = columns.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');
  const sql =
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders}) ` +
    `ON CONFLICT(id) DO UPDATE SET ${updates}`;
  const statement = env.DB.prepare(sql).bind(...columns.map((c) => row[c]));
  await statement.run();

  const saved = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(row.id).first();
  return saved;
}

/** Business rules enforced on the server, mirroring the Android app. */
async function checkRules(env, table, row, previous) {
  if (table === 'transactions') {
    if (!['income', 'expense'].includes(row.type)) {
      throw Object.assign(new Error('Transaction type must be income or expense'), { status: 422 });
    }
    if (Number(row.amount_minor) <= 0) {
      throw Object.assign(new Error('Amount must be greater than zero.'), { status: 422 });
    }
    const category = await env.DB.prepare('SELECT id FROM categories WHERE id = ? AND deleted_at IS NULL')
      .bind(row.category_id).first();
    if (!category) throw Object.assign(new Error('Unknown category'), { status: 422 });
    if (row.wallet_id) {
      const wallet = await env.DB.prepare('SELECT id FROM wallets WHERE id = ? AND deleted_at IS NULL')
        .bind(row.wallet_id).first();
      if (!wallet) throw Object.assign(new Error('Unknown wallet'), { status: 422 });
    }
  }
  if (table === 'wallets' && !row.name) {
    throw Object.assign(new Error('A wallet needs a name'), { status: 422 });
  }
  if (table === 'goals') {
    if (Number(row.target_amount_minor) <= 0) {
      throw Object.assign(new Error('Target amount must be greater than zero.'), { status: 422 });
    }
    if (Number(row.saved_amount_minor) > Number(row.target_amount_minor)) {
      throw Object.assign(new Error('Saved amount cannot exceed target amount.'), { status: 422 });
    }
    if (previous && Number(previous.saved_amount_minor) !== Number(row.saved_amount_minor)) {
      // Keep the ledger in step with the goal balance.
      const delta = Number(row.saved_amount_minor) - Number(previous.saved_amount_minor);
      const now = nowMs();
      await env.DB.prepare(
        'INSERT INTO goal_details (id, goal_id, amount_minor, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(newId('gdt'), row.id, Math.abs(delta), delta >= 0 ? 'contribution' : 'withdrawal', now, now).run();
    }
  }
  if (table === 'categories') {
    if (!['income', 'expense'].includes(row.type)) {
      throw Object.assign(new Error('Category type must be income or expense'), { status: 422 });
    }
  }
}

async function listRows(request, env, table) {
  const url = new URL(request.url);
  const spec = TABLES[table];
  const where = [];
  const binds = [];

  const filters = {
    transactions: ['type', 'category_id', 'wallet_id'],
    categories: ['type'],
    wallets: ['type', 'is_default'],
    goals: ['is_completed'],
    goal_details: ['goal_id'],
  }[table] || [];
  for (const key of filters) {
    const value = url.searchParams.get(key);
    if (value !== null && value !== '') {
      where.push(`${key} = ?`);
      binds.push(value);
    }
  }
  if (['budgets', 'budget_details'].includes(table)) {
    const year = url.searchParams.get('year');
    const month = url.searchParams.get('month');
    if (year) { where.push('year = ?'); binds.push(Number(year)); }
    if (month) { where.push('month = ?'); binds.push(Number(month)); }
  }
  if (table === 'transactions') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if (from) { where.push('transaction_at >= ?'); binds.push(Number(from)); }
    if (to) { where.push('transaction_at <= ?'); binds.push(Number(to)); }
  }
  if (url.searchParams.get('include_deleted') !== '1') where.push('deleted_at IS NULL');

  const order = table === 'transactions' ? 'transaction_at DESC' : 'updated_at DESC';
  const limit = Math.min(Number(url.searchParams.get('limit')) || 500, 1000);
  const sql =
    `SELECT * FROM ${table} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ` +
    `ORDER BY ${order} LIMIT ${limit}`;
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  return json({ data: results || [] });
}

/**
 * Budget rows carry live figures so a client can render progress without a
 * second query: spent, remaining and percentage used for the row's month.
 */
async function budgetList(request, env, table) {
  const url = new URL(request.url);
  const now = new Date();
  const year = Number(url.searchParams.get('year')) || now.getUTCFullYear();
  const month = Number(url.searchParams.get('month')) || now.getUTCMonth() + 1;
  const start = Date.UTC(year, month - 1, 1);
  const end = month === 12 ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);
  const isDetails = table === 'budget_details';
  const sql = isDetails
    ? `SELECT * FROM budget_details WHERE deleted_at IS NULL AND year = ? AND month = ? ORDER BY updated_at DESC`
    : `SELECT * FROM budgets WHERE deleted_at IS NULL AND (is_every_month = 1 OR (year = ? AND month = ?)) ORDER BY updated_at DESC`;
  const { results } = await env.DB.prepare(sql).bind(year, month).all();

  const rows = [];
  for (const row of results || []) {
    const query = isDetails
      ? `SELECT COALESCE(SUM(amount_minor), 0) AS total FROM transactions
          WHERE deleted_at IS NULL AND type = 'expense' AND category_id = ?
            AND transaction_at >= ? AND transaction_at < ?`
      : `SELECT COALESCE(SUM(amount_minor), 0) AS total FROM transactions
          WHERE deleted_at IS NULL AND type = 'expense'
            AND transaction_at >= ? AND transaction_at < ?`;
    const binds = isDetails ? [row.category_id, start, end] : [start, end];
    const spent = Number((await env.DB.prepare(query).bind(...binds).first())?.total || 0);
    const amount = Number(row.amount_minor || 0);
    rows.push({
      ...row,
      spent_minor: spent,
      remaining_minor: amount - spent,
      percentage_used: amount ? Math.round((spent / amount) * 100) : 0,
      over_budget: spent > amount,
    });
  }
  return json({ data: rows });
}

async function monthlySummary(env, year, month, incomeParam = 0) {
  const start = Date.UTC(year, month - 1, 1);
  const end = month === 12 ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);

  const totals = await env.DB.prepare(
    `SELECT type, SUM(amount_minor) AS total, COUNT(*) AS count
       FROM transactions
      WHERE deleted_at IS NULL AND transaction_at >= ? AND transaction_at < ?
      GROUP BY type`
  ).bind(start, end).all();

  const byCategory = await env.DB.prepare(
    `SELECT t.category_id, c.name, c.color_hex, c.icon_key, SUM(t.amount_minor) AS total
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.deleted_at IS NULL AND t.transaction_at >= ? AND t.transaction_at < ?
      GROUP BY t.category_id`
  ).bind(start, end).all();

  const budget = await env.DB.prepare(
    `SELECT SUM(amount_minor) AS total FROM budget_details
      WHERE deleted_at IS NULL AND year = ? AND month = ?`
  ).bind(year, month).first();
  const overall = await env.DB.prepare(
    `SELECT SUM(amount_minor) AS total FROM budgets
      WHERE deleted_at IS NULL AND (is_every_month = 1 OR (year = ? AND month = ?))`
  ).bind(year, month).first();

  const income = Number(totals.results?.find((r) => r.type === 'income')?.total || 0);
  const expense = Number(totals.results?.find((r) => r.type === 'expense')?.total || 0);
  const opening = await env.DB.prepare(
    `SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount_minor ELSE -amount_minor END), 0) AS total
       FROM transactions WHERE deleted_at IS NULL AND transaction_at < ?`
  ).bind(start).first();

  const walletOpening = await env.DB.prepare(
    'SELECT COALESCE(SUM(opening_balance_minor), 0) AS total FROM wallets WHERE deleted_at IS NULL'
  ).first();

  const walletRows = await env.DB.prepare(
    `SELECT w.id, w.name, w.type, w.color_hex, w.opening_balance_minor,
            COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount_minor ELSE -t.amount_minor END), 0) AS movement
       FROM wallets w
       LEFT JOIN transactions t ON t.wallet_id = w.id AND t.deleted_at IS NULL
      WHERE w.deleted_at IS NULL
      GROUP BY w.id
      ORDER BY w.is_default DESC, w.created_at ASC`
  ).all();

  const budgetTotal = Number(budget?.total || overall?.total || 0);
  const incomeTarget = Number(incomeParam) > 0 ? Number(incomeParam) : 0;
  const spendTarget = budgetTotal || incomeTarget;
  const remaining = spendTarget ? spendTarget - expense : 0;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const today = new Date();
  const isCurrentMonth = today.getUTCFullYear() === year && today.getUTCMonth() + 1 === month;
  const daysLeft = isCurrentMonth
    ? Math.max(daysInMonth - today.getUTCDate() + 1, 1)
    : start > today.getTime() ? daysInMonth : 0;
  const daily = spendTarget && daysLeft > 0 ? Math.floor(Math.max(remaining, 0) / daysLeft) : 0;

  return {
    year,
    month,
    currency: null,
    income_minor: income,
    expense_minor: expense,
    net_minor: income - expense,
    balance_minor: Number(opening?.total || 0) + income - expense + Number(walletOpening?.total || 0),
    opening_balance_minor: Number(opening?.total || 0) + Number(walletOpening?.total || 0),
    budget_minor: budgetTotal,
    category_budget_minor: Number(budget?.total || 0),
    budget_spent_minor: budgetTotal ? expense : 0,
    budget_remaining_minor: budgetTotal ? spendTarget - expense : 0,
    budget_percent_used: budgetTotal ? Math.round((expense / budgetTotal) * 100) : 0,
    safe_to_spend_source: budgetTotal ? 'budget' : incomeTarget ? 'income' : 'none',
    safe_to_spend_minor: spendTarget ? remaining : 0,
    safe_to_spend_daily_minor: daily,
    days_left: daysLeft,
    spent_by_category: byCategory.results || [],
    wallets: (walletRows.results || []).map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      color_hex: row.color_hex,
      balance_minor: Number(row.opening_balance_minor || 0) + Number(row.movement || 0),
    })),
  };
}

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;

  if (path === '/api/health') {
    return json({ status: 'ok', service: 'wallet-planner', time: nowMs() });
  }

  // Optional shared-secret guard. Set with: wrangler secret put API_TOKEN
  if (env.API_TOKEN) {
    const auth = request.headers.get('authorization') || '';
    if (auth !== `Bearer ${env.API_TOKEN}`) {
      return fail(401, 'Unauthorized', 'unauthorized');
    }
  }

  if (path.startsWith('/api/files')) {
    return handleFiles(request, env, path);
  }

  if (path === '/api/summary' && method === 'GET') {
    const year = Number(url.searchParams.get('year')) || new Date().getUTCFullYear();
    const month = Number(url.searchParams.get('month')) || new Date().getUTCMonth() + 1;
    const income = Number(url.searchParams.get('income')) || 0;
    return json({ data: await monthlySummary(env, year, month, income) });
  }

  if (path === '/api/sync') return handleSync(request, env, url);

  // ---- Generic CRUD for the seven ledger tables -----------------------------
  const match = path.match(/^\/api\/([a-z-]+)(?:\/([^/]+))?$/);
  if (!match) return fail(404, 'Not found', 'not_found');
  const table = match[1].replace(/-/g, '_') === 'recurring'
    ? 'recurring_transactions'
    : match[1].replace(/-/g, '_');
  const id = match[2] ? decodeURIComponent(match[2]) : null;
  const spec = TABLES[table];
  if (!spec) return fail(404, `Unknown resource "${match[1]}"`, 'not_found');

  if (method === 'GET' && !id) {
    if (['budgets', 'budget_details'].includes(table)) return budgetList(request, env, table);
    return listRows(request, env, table);
  }

  let body = null;
  if (method === 'POST' || method === 'PUT') {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return fail(413, 'Body too large', 'too_large');
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      return fail(400, 'Invalid JSON body', 'invalid_json');
    }
    if (id) body.id = id;
  }

  if (method === 'POST') {
    if (table !== 'wallets') body.is_default = 0;
    if (table === 'wallets' && Number(body.is_default) === 1) {
      await env.DB.prepare('UPDATE wallets SET is_default = 0, updated_at = ? WHERE is_default = 1')
        .bind(nowMs()).run();
    }
    body.created_at = nowMs();
    const saved = await upsertRow(env, table, body, nowMs());
    await checkRules(env, table, saved, null);
    return json({ data: saved }, 201);
  }

  if (method === 'PUT' && id) {
    const previous = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
    if (!previous) return fail(404, 'Record not found', 'not_found');
    const saved = await upsertRow(env, table, { ...previous, ...body }, nowMs());
    await checkRules(env, table, saved, previous);
    return json({ data: saved });
  }

  if (method === 'DELETE' && id) {
    const now = nowMs();
    const result = await env.DB.prepare(
      `UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`
    ).bind(now, now, id).run();
    if (!result.meta?.changes) return fail(404, 'Record not found', 'not_found');
    return json({ data: { id, deleted_at: now } });
  }

  return fail(405, 'Method not allowed', 'method_not_allowed');
}

/** Delta sync: everything changed since a server timestamp. */
async function handleSyncGet(env, url) {
  const since = Number(url.searchParams.get('since')) || 0;
  const payload = {};
  for (const table of Object.keys(TABLES)) {
    const { results } = await env.DB.prepare(
      `SELECT * FROM ${table} WHERE updated_at >= ? ORDER BY updated_at ASC LIMIT 2000`
    ).bind(since).all();
    payload[table] = results || [];
  }
  payload.server_time = nowMs();
  return json({ data: payload });
}

/** Batch push of queued offline mutations: { changes: [{ table, op, data }] }. */
async function handleSyncPost(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'Invalid JSON body', 'invalid_json');
  }
  const changes = Array.isArray(body?.changes) ? body.changes : [];
  if (changes.length > 500) return fail(413, 'Too many changes in one batch', 'too_large');

  const applied = [];
  const rejected = [];
  for (const change of changes) {
    try {
      const table = String(change.table || '').replace(/-/g, '_');
      if (!TABLES[table]) throw Object.assign(new Error(`Unknown table "${table}"`), { status: 404 });
      const data = change.data || {};
      const now = nowMs();
      if (change.op === 'delete') {
        const id = data.id || change.id;
        if (!id) throw Object.assign(new Error('Missing id for delete'), { status: 422 });
        await env.DB.prepare(
          `UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE id = ?`
        ).bind(now, now, id).run();
        applied.push({ table, op: 'delete', id });
      } else {
        const previous = data.id
          ? await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(data.id).first()
          : null;
        const saved = await upsertRow(env, table, data, now);
        await checkRules(env, table, saved, previous);
        applied.push({ table, op: 'upsert', id: saved.id });
      }
    } catch (error) {
      rejected.push({ table: change?.table, op: change?.op, id: change?.data?.id || change?.id, error: error.message });
    }
  }
  return json({ data: { applied, rejected, server_time: nowMs() } },
    rejected.length ? 207 : 200);
}

function handleSync(request, env, url) {
  if (request.method === 'GET') return handleSyncGet(env, url);
  if (request.method === 'POST') return handleSyncPost(request, env);
  return fail(405, 'Method not allowed', 'method_not_allowed');
}

async function handleFiles(request, env, path) {
  const bucket = env.BUCKET || env.FILES;
  if (!bucket) return fail(503, 'R2 bucket is not configured. Bind it as BUCKET.', 'no_storage');
  if (path === '/api/files/upload' && request.method === 'POST') {
    const contentType = request.headers.get('content-type') || '';
    let bytes;
    let name = 'attachment';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!file || typeof file === 'string') return fail(422, 'Missing "file" field', 'invalid_upload');
      if (file.size > MAX_FILE_BYTES) return fail(413, 'File is larger than 10 MB', 'too_large');
      bytes = await file.arrayBuffer();
      name = file.name || name;
    } else {
      bytes = await request.arrayBuffer();
      if (bytes.byteLength > MAX_FILE_BYTES) return fail(413, 'File is larger than 10 MB', 'too_large');
      name = new URL(request.url).searchParams.get('name') || name;
    }
    if (!bytes.byteLength) return fail(422, 'Empty upload', 'invalid_upload');
    const safeName = name.replace(/[^\w.\-]/g, '_').slice(0, 80);
    const key = `receipts/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${safeName}`;
    await bucket.put(key, bytes, {
      httpMetadata: { contentType: contentType.includes('multipart') ? 'application/octet-stream' : contentType },
    });
    return json({ data: { key, name: safeName, size: bytes.byteLength, url: `/api/files/${key}` } }, 201);
  }

  if (path.startsWith('/api/files/') && request.method === 'GET') {
    const key = decodeURIComponent(path.slice('/api/files/'.length));
    if (!key) return fail(400, 'Missing file key', 'bad_request');
    const object = await bucket.get(key);
    if (!object) return fail(404, 'File not found', 'not_found');
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    headers.set('cache-control', 'private, max-age=86400');
    return new Response(object.body, { headers });
  }

  if (path.startsWith('/api/files/') && request.method === 'DELETE') {
    const key = decodeURIComponent(path.slice('/api/files/'.length));
    if (!key) return fail(400, 'Missing file key', 'bad_request');
    if (!key.startsWith('receipts/')) {
      return fail(403, 'Only receipt files can be deleted', 'forbidden');
    }
    await bucket.delete(key);
    return json({ data: { key, deleted: true } });
  }
  return fail(405, 'Method not allowed', 'method_not_allowed');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response('Not found', { status: 404 });
    }
    try {
      return await handle(request, env, ctx);
    } catch (error) {
      const status = error && error.status ? error.status : 500;
      if (status === 500) console.error('WalletPlanner API error:', error && error.stack ? error.stack : error);
      return fail(status, status === 500 ? 'Something went wrong' : error.message);
    }
  },
};

```
