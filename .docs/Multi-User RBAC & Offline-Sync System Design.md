## Part 1: Multi-User RBAC & Offline-Sync System Design Architecture

To support **Admin + User roles**, **strict per-user ledger isolation**, **automatic online/offline sync**, and **multiple accounts on the same device**, PocketLedger upgrades from a single-device store to a **user-partitioned offline-first architecture**.

### 1. Authentication & Offline Multi-Account Flow

| Scenario | How It Works |
| --- | --- |
| **First Visit (Unauthenticated)** | App opens directly to `/auth` (Sign In / Create Account) before onboarding or dashboard access. |
| **First Account Bootstrap** | The first user registered when the D1 `users` table is empty automatically receives `role = 'admin'` (or any email matching `env.ADMIN_EMAIL`); subsequent signups default to `role = 'user'`. |
| **Online Sign Up / Login** | Worker validates credentials via Web Crypto **PBKDF2-SHA256** (100,000 iterations + 16-byte random salt) and issues an **HMAC-SHA256 signed JWT** (`{ sub, email, name, role, exp }`) backed by a D1 `sessions` record. |
| **Offline Login & Account Switching** | On successful online login, the client caches a local PBKDF2 verifier in `localStorage.pl_accounts` for that user. If the user logs out or switches accounts while **offline**, they can unlock any previously signed-in account on that device locally and keep working. |
| **Per-User IndexedDB Isolation** | Instead of one shared `pocketledger` database, each account gets its own isolated IndexedDB instance: **`pocketledger_u_<user_id>`**. Switching accounts swaps the active database handle immediately with zero data leakage between users.

 |

---

### 2. Database & R2 Storage Isolation (`migrations/0002_auth_rbac.sql`)

Every user-owned record in Cloudflare D1 and R2 is scoped by `user_id`:

* **`users` Table**:
* `id TEXT PRIMARY KEY`, `name TEXT NOT NULL`, `email TEXT NOT NULL UNIQUE`, `password_hash TEXT NOT NULL`
* `role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user'))`
* `is_active INTEGER NOT NULL DEFAULT 1` (allows admins to suspend access immediately)
* `currency TEXT DEFAULT 'USD'`, `locale TEXT DEFAULT 'en-US'`, `created_at INTEGER`, `updated_at INTEGER`, `deleted_at INTEGER`


* **User-Scoped Ledger Tables**:
* Add `user_id TEXT` and composite index `(user_id, updated_at)` to `wallets`, `transactions`, `budgets`, `budget_details`, `goals`, `goal_details`, `recurring_transactions`, and custom `categories`.
* Built-in default categories (`is_default = 1 AND user_id IS NULL`) remain shared read-only templates across all accounts, while custom categories and all wallets (`wal_<user_id>_cash`) belong strictly to `user_id`.


* **R2 Receipt Object Scoping**:
* Store uploaded receipts under `receipts/<user_id>/YYYY-MM-DD/<uuid>-<filename>` instead of a flat `receipts/` prefix.


* `GET /api/files/:key` and `DELETE /api/files/:key` verify that the path starts with `receipts/<auth.userId>/` unless `auth.role === 'admin'`.



---

### 3. Role-Based Access Control (RBAC) Matrix

| Capability | Regular User (`role = 'user'`) | Administrator (`role = 'admin'`) |
| --- | --- | --- |
| **Own Personal Ledger** | Full offline/online CRUD (wallets, transactions, budgets, goals, receipts) | Full offline/online CRUD (own personal ledger works identically) |
| **`/api/sync` Push & Pull** | Pushes and pulls **only** rows where `user_id = auth.userId` (+ global default categories) | Pushes and pulls **only** their own rows during normal ledger sync |
| **Admin Console (`/admin`)** | Blocked (`403 Forbidden` on `/api/admin/*`, route hidden in UI) | Full access via topbar Admin Shield icon and Settings |
| **User Directory & Metrics** | Cannot view other users | View all registered accounts, roles, active status, transaction counts, and total balances |
| **Inspect User Ledgers** | Cannot view other users' data | Open any user's ledger in **Admin Audit Mode** (`/admin/users/:id`) to inspect their summary, wallets, budgets, goals, transactions, and receipts |
| **Account Administration** | Can only edit own profile/password | Promote/demote roles (`user` ↔ `admin`), activate/suspend accounts, or reset user passwords |

---

### 4. Race-Safe Offline Sync Engine (`api.js` + `db-offline.js`)

1. **Offline Writes**: Creating/editing/deleting any transaction, budget, wallet, or goal writes to `pocketledger_u_<user_id>` and appends `{ table, op, data }` to that user's local `outbox`.


2. **Automatic Reconnect Flush**: Listening to `window` `online`, `visibilitychange`, and a 60-second timer, `syncNow()` attaches `Authorization: Bearer <user_jwt>` to `POST /api/sync` and `GET /api/sync?since=<user_sync_cursor>`.


3. **Server-Side Ownership Enforcement**: In `src/worker.js`, `handleSyncPost` forcibly overwrites `row.user_id = auth.userId` (and rejects any attempt to overwrite another user's existing row ID), ensuring a modified client can never inject data into another account.
4. **Mid-Sync Account Switch Guard**: `syncNow()` snapshots `const targetUserId = getActiveUserId()` before network calls and aborts IndexedDB writes if the user switched accounts while a request was in flight.

---

## Part 2 : Instructions

You are a Senior Full-Stack Security & Offline-First PWA Engineer working on **PocketLedger** (`webapp/`).

Your task is to design and implement **Role-Based Access Control (Admin & User)**, **Authentication (Sign Up / Login / Multi-Account Switcher)**, **Per-User Data Isolation**, and **Offline-to-Online Automatic Sync** across the Vanilla HTML/CSS/JS frontend (`public/`), IndexedDB layer (`public/js/db-offline.js`), Cloudflare Worker API (`src/worker.js`), Cloudflare D1 (`migrations/`), and Cloudflare R2 (`BUCKET`).

Preserve the existing zero-framework Vanilla ES6+ architecture (`type="module"`), integer minor-unit currency math (`amount_minor`), and the Mint-Emerald fintech visual theme defined in `./DESIGN.md` and `public/css/theme.css`.

---

### STEP 1: D1 Database Migration (`migrations/0002_auth_rbac.sql`)
Create `./migrations/0002_auth_rbac.sql` to add multi-user authentication and row-level ownership:
1. Create `users` table:
   ```sql
   CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     password_hash TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user')),
     is_active INTEGER NOT NULL DEFAULT 1,
     currency TEXT NOT NULL DEFAULT 'USD',
     locale TEXT NOT NULL DEFAULT 'en-US',
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     deleted_at INTEGER
   );
   CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

```

2. Create `sessions` table for revocable session tracking:
```sql
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

```


3. Add `user_id TEXT` column and composite indexes `(user_id, updated_at)` to all 8 ledger tables:
* `categories`, `wallets`, `transactions`, `budgets`, `budget_details`, `goals`, `goal_details`, `recurring_transactions`.
* Keep existing global default categories (`is_default = 1 AND user_id IS NULL`) accessible to all users, while custom categories and all other records are strictly owned by `user_id`.



---

### STEP 2: Cloudflare Worker Auth, RBAC & Data Isolation (`src/worker.js`)

Update `./src/worker.js` using native Web Crypto API (`crypto.subtle` — zero external npm packages):

1. **Password Hashing & Verification**:
* Implement PBKDF2-SHA256 (`100000` iterations, 16-byte random salt, 32-byte derived key) formatted as `pbkdf2$100000$<saltHex>$<hashHex>`.


2. **Stateless + Revocable Session Tokens**:
* Sign HMAC-SHA256 JWTs using `env.JWT_SECRET` (fallback to a derived secret from `env.API_TOKEN` or a deterministic dev fallback with a console warning if unset) containing `{ sub: user.id, sid: session.id, email: user.email, name: user.name, role: user.role, exp }`.
* Auth middleware verifies the JWT signature/expiry AND confirms the user still has `is_active = 1` in D1.


3. **Auth Endpoints (Public)**:
* `POST /api/auth/signup`: Validates `name`, `email`, `password` (min 6 chars). If `SELECT COUNT(*) FROM users` is `0` (or email matches `env.ADMIN_EMAIL`), assigns `role = 'admin'`; otherwise `role = 'user'`. Creates default personal wallet `wal_<userId>_cash`, creates session, and returns `{ data: { user, token } }`.
* `POST /api/auth/login`: Verifies email + password, rejects suspended users (`is_active = 0`) with `403`, creates session, and returns `{ data: { user, token } }`.
* `POST /api/auth/logout`: Deletes current session row from `sessions`.
* `GET /api/auth/me`: Returns current authenticated user profile and role.


4. **Strict User Data Isolation on All Ledger & Sync Routes**:
* Require valid Bearer token on all `/api/*` routes except `/api/health` and `/api/auth/{signup,login}`.
* Scope `GET`, `POST`, `PUT`, `DELETE` on `/api/transactions`, `/api/budgets`, `/api/budget-details`, `/api/wallets`, `/api/goals`, `/api/goal-details`, `/api/recurring`, `/api/summary`, and custom `/api/categories` strictly by `WHERE user_id = ?`.
* In `GET /api/sync?since=`: Return rows where `(user_id = ? OR (table = 'categories' AND user_id IS NULL AND is_default = 1)) AND updated_at >= ?`.
* In `POST /api/sync`: Force `data.user_id = auth.userId` on every upsert and verify ownership before updating or deleting any existing record ID so one user can never overwrite or delete another user's record.
* **R2 File Scoping**: Save uploads to `receipts/${auth.userId}/${yyyy-mm-dd}/${uuid}-${safeName}`. On `GET /api/files/:key` and `DELETE /api/files/:key`, allow access ONLY if `key.startsWith(\`receipts/${auth.userId}/`)`OR`auth.role === 'admin'`.


5. **Admin-Only Endpoints (`requireAdmin` middleware -> `403` for non-admins)**:
* `GET /api/admin/overview`: Returns total users, active users, total transactions, total income/expense volume across users, and recent signups.
* `GET /api/admin/users`: Lists all users with aggregated stats (`wallet_count`, `transaction_count`, `income_minor`, `expense_minor`, `balance_minor`, `last_activity_at`).
* `GET /api/admin/users/:id/ledger`: Returns full read-only audit snapshot of a specific user's profile, wallets, categories, budgets, goals, and transactions (with `receipt_key` URLs).
* `PATCH /api/admin/users/:id`: Allows an admin to update `role` (`'admin' | 'user'`), toggle `is_active` (`0 | 1`), or reset `password` (preventing the last active admin from demoting/disabling themselves).



---

### STEP 3: Per-User Offline IndexedDB & Multi-Account Manager (`public/js/db-offline.js` & `public/js/api.js`)

Upgrade the client storage layer so multiple accounts can use the same browser/device offline and online without ever mixing data:

1. **Per-User IndexedDB Partitioning**:
* Change `openDb()` to open a user-scoped database: `pocketledger_u_${activeUserId}` (closing any previous connection cleanly when `setActiveUser(user)` is called).
* Seed default categories and a user-specific default wallet (`wal_${userId}_cash`) inside that user's database on first run.


2. **Device Account Vault (`localStorage.pl_accounts`)**:
* Store saved device accounts (`[{ id, name, email, role, token, offline_salt, offline_verifier, currency, last_active_at }]`) and `pl_active_user_id`.
* On online signup/login, derive a local PBKDF2 verifier (`offline_salt` + `offline_verifier`) using `window.crypto.subtle` so if the user logs out or switches accounts while **offline**, they can still authenticate locally against their saved verifier and open their local `pocketledger_u_${userId}` database!
* Provide `switchAccount(userId)`, `removeDeviceAccount(userId)` (optionally wiping `pocketledger_u_${userId}`), and `logoutCurrentUser()`.


3. **Race-Safe Auto-Sync (`public/js/api.js`)**:
* Attach `Authorization: Bearer <activeUser.token>` automatically to all `/api/*` requests and R2 receipt `<img>` fetches (or fetch receipt blobs with the Bearer header and render via `URL.createObjectURL` so private R2 receipts load securely).
* Snapshot `const syncUserId = getActiveUserId()` at the start of `syncNow()` and verify `getActiveUserId() === syncUserId` before removing outbox items or merging server rows into IndexedDB.
* On `401 Unauthorized`, emit `pl:auth-expired` so the UI prompts re-authentication without deleting queued offline data.



---

### STEP 4: Auth Screens, Account Switcher & Admin Audit Console (`public/js/views/`)

Match the Mint-Emerald fintech aesthetic in `./DESIGN.md` (`#F6F8F7` canvas, `#FFFFFF` hairline-bordered cards, `#078A6E` / `#00C698` gradient accents, `44px+` touch targets):

1. **Gate Unauthenticated Users (`public/js/router.js`)**:
* If no active authenticated user exists (`!getActiveUser()`), render `views/auth.js` and hide the bottom tabbar/FAB until signed in.


2. **Auth & Account Switcher View (`public/js/views/auth.js`)**:
* Sleek PocketLedger brand hero header with **Sign In** and **Create Account** segmented tabs.
* **"Saved Accounts on This Device"** quick-switch cards showing avatar initials, name, email, role badge (`Admin` / `User`), and offline readiness indicator—allowing instant switching or offline unlock.


3. **Topbar Account & Admin Controls (`public/index.html` & `public/js/app.js`)**:
* Add a user avatar/initial pill in the topbar opening an **Account Switcher & Profile Sheet** (shows current user, role badge, sync status, `"Switch Account"`, `"Add Another Account"`, and `"Sign Out"`).
* When `user.role === 'admin'`, display an **Admin Shield** button in the topbar (and an `"Admin Console"` row in `settings.js`) navigating to `/admin`.


4. **Admin Console & Ledger Inspector (`public/js/views/admin.js`)**:
* Route `/admin` (redirects non-admins to `/`):
* Platform overview stat cards (Total Users, Active Accounts, Total Transactions, Combined Volume).
* Searchable User Directory cards showing each user's role badge, status, transaction count, and net balance, with quick actions (`Inspect Ledger`, `Toggle Role`, `Suspend/Activate`).


* Route `/admin/users/:id`:
* Prominent mint/amber banner: `"Admin Audit Mode — Viewing <Name>'s Ledger (Read-Only)"` with `"← Back to Admin"`.
* Displays that user's balance summary, wallets, active budgets, goals, and filterable transaction list with receipt preview.




5. **Service Worker Update (`public/sw.js`)**:
* Bump `VERSION` (e.g., `'pocketledger-v10'`), add `/js/views/auth.js` and `/js/views/admin.js` to `SHELL`, and ensure `/api/*` responses are never served across different users from cache (`DATA_CACHE` skips caching authenticated `/api/` responses or clears on account switch).



---

### VERIFICATION CHECKLIST

1. Apply `migrations/0002_auth_rbac.sql` locally (`npx wrangler d1 migrations apply pocketledger-db --local`) and verify zero SQL errors.
2. Verify zero syntax or import errors across `src/worker.js` and all files in `public/js/**/*.js`.
3. Verify the full flow:
* First signup becomes `admin`; second signup becomes `user`.
* User A and User B create transactions offline -> go online -> both auto-sync to D1 under their respective `user_id`s.
* User A cannot see User B's transactions, budgets, goals, or R2 receipts; Admin can inspect both in `/admin`.
* Switching between User A and User B on the same browser isolates IndexedDB stores cleanly.



### Commands to Run After Your work Finishes

```bash
cd webapp

# 1. Set a strong JWT signing secret for Cloudflare Workers
npx wrangler secret put JWT_SECRET

# 2. Apply the new auth & RBAC migration locally and remotely
npx wrangler d1 migrations apply pocketledger-db --local
npx wrangler d1 migrations apply pocketledger-db --remote

# 3. Test locally and deploy
npx wrangler dev
npx wrangler deploy

```