-- 0012: automatic cleanup support.
--
-- Deleted ledger rows are removed from their table at once. A small tombstone
-- row stays here so offline devices can pull the delete, then expires.
-- app_meta stores the last automatic cleanup time.

CREATE TABLE IF NOT EXISTS deleted_rows (
  table_name TEXT NOT NULL,
  row_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (table_name, row_id)
);

CREATE INDEX IF NOT EXISTS idx_deleted_rows_user ON deleted_rows (user_id, deleted_at);

CREATE TABLE IF NOT EXISTS app_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_otp_expires ON otp_codes (expires_at);
