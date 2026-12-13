-- WalletPlanner migration 0002: multi-user authentication and row ownership.
-- Every ledger row now belongs to a user. Default categories stay global
-- (user_id IS NULL AND is_default = 1) and are shared read-only templates.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  name          TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  is_active     INTEGER NOT NULL DEFAULT 1,
  currency      TEXT    NOT NULL DEFAULT 'USD',
  locale        TEXT    NOT NULL DEFAULT 'en-US',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT    NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- Ownership columns. SQLite has no "ADD COLUMN IF NOT EXISTS", so each run
-- after the first reports "duplicate column name" for these seven statements;
-- the apply script tolerates that (see webapp/README.md).
ALTER TABLE categories             ADD COLUMN user_id TEXT;
ALTER TABLE wallets                ADD COLUMN user_id TEXT;
ALTER TABLE transactions           ADD COLUMN user_id TEXT;
ALTER TABLE budgets                ADD COLUMN user_id TEXT;
ALTER TABLE budget_details         ADD COLUMN user_id TEXT;
ALTER TABLE goals                  ADD COLUMN user_id TEXT;
ALTER TABLE goal_details           ADD COLUMN user_id TEXT;
ALTER TABLE recurring_transactions ADD COLUMN user_id TEXT;

CREATE INDEX IF NOT EXISTS idx_categories_user        ON categories (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_wallets_user           ON wallets (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_transactions_user      ON transactions (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_budgets_user           ON budgets (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_budget_details_user    ON budget_details (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_goals_user             ON goals (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_goal_details_user      ON goal_details (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_recurring_user         ON recurring_transactions (user_id, updated_at);
