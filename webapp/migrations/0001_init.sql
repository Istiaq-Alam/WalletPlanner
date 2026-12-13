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
