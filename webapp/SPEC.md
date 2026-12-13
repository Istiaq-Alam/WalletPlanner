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

`localStorage.pl_onboarded` gates the app. Until it is `1`, every route renders the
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
