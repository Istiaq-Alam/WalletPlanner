-- 0003: Google Sign-In, email verification and one-time codes.

ALTER TABLE users ADD COLUMN google_sub TEXT;
ALTER TABLE users ADD COLUMN avatar_url TEXT;
ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_users_google_sub ON users (google_sub);

CREATE TABLE IF NOT EXISTS otp_codes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  email      TEXT NOT NULL,
  purpose    TEXT NOT NULL CHECK (purpose IN ('signup_verify', 'password_reset')),
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_otp_email ON otp_codes (email, purpose, created_at DESC);

-- Accounts that existed before Google Sign-In already prove ownership by
-- password and were created before codes shipped, so keep them usable.
UPDATE users SET email_verified = 1 WHERE email_verified = 0;

-- Bangladesh Taka is the default money for new ledgers; old rows follow it.
UPDATE users SET currency = 'BDT' WHERE currency IS NULL OR currency = 'USD';
