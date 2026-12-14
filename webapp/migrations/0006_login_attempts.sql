-- Sign-in failure counter, one row per address.
-- The Worker writes a row on a wrong password and removes it on a good one.
-- 5 failures inside 15 minutes lock the address for 15 minutes (HTTP 429).
CREATE TABLE IF NOT EXISTS login_attempts (
  email        TEXT PRIMARY KEY,
  failures     INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL,
  locked_until INTEGER,
  updated_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_locked ON login_attempts (locked_until);
