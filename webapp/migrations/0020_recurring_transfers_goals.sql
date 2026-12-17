-- Transfers between wallets, recurring auto-post wallet/pause, and wallet-linked goals.

CREATE TABLE IF NOT EXISTS transfers (
  id              TEXT PRIMARY KEY,
  user_id         TEXT,
  from_wallet_id  TEXT    NOT NULL,
  to_wallet_id    TEXT    NOT NULL,
  amount_minor    INTEGER NOT NULL,
  fee_minor       INTEGER NOT NULL DEFAULT 0,
  note            TEXT,
  transfer_at     INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);

CREATE INDEX IF NOT EXISTS idx_transfers_user ON transfers (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_transfers_from ON transfers (from_wallet_id, transfer_at);
CREATE INDEX IF NOT EXISTS idx_transfers_to ON transfers (to_wallet_id, transfer_at);

ALTER TABLE recurring_transactions ADD COLUMN wallet_id TEXT;
ALTER TABLE recurring_transactions ADD COLUMN is_paused INTEGER NOT NULL DEFAULT 0;

ALTER TABLE goals ADD COLUMN wallet_id TEXT;
ALTER TABLE goal_details ADD COLUMN wallet_id TEXT;
