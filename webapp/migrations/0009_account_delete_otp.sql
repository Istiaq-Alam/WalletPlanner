-- 0009: a signed-in user can delete their own account with a code mailed to
-- their own address. The code shares otp_codes, so the purpose list grows
-- again. SQLite cannot change a CHECK constraint in place: rebuild the table.

CREATE TABLE otp_codes_next (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  email      TEXT NOT NULL,
  purpose    TEXT NOT NULL CHECK (purpose IN ('signup_verify', 'password_reset', 'admin_delete_user', 'account_delete')),
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);

INSERT INTO otp_codes_next (id, user_id, email, purpose, code_hash, attempts, expires_at, used_at, created_at)
SELECT id, user_id, email, purpose, code_hash, attempts, expires_at, used_at, created_at FROM otp_codes;

DROP TABLE otp_codes;

ALTER TABLE otp_codes_next RENAME TO otp_codes;

CREATE INDEX IF NOT EXISTS idx_otp_email ON otp_codes (email, purpose, created_at DESC);
