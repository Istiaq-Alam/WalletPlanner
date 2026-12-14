-- Shared account preferences.
--
-- Monthly income, currency and the display options follow the account, so a
-- phone and a laptop show the same numbers and insights. One row per user,
-- with id "set_<user_id>". It travels through /api/sync like any other row.

CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  currency TEXT,
  locale TEXT,
  accent TEXT,
  skin TEXT,
  monthly_income_minor INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_settings_user_updated ON settings (user_id, updated_at);
