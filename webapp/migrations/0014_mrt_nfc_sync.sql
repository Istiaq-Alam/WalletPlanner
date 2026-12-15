-- Dhaka MRT / Rapid Pass: FeliCa card link on wallets and one row per card
-- trip on transactions, so repeated NFC scans across devices never duplicate.

ALTER TABLE wallets ADD COLUMN card_idm TEXT;
ALTER TABLE wallets ADD COLUMN last_nfc_sync_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_wallets_user_card_idm ON wallets(user_id, card_idm);

ALTER TABLE transactions ADD COLUMN external_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_user_external_ref
  ON transactions(user_id, external_ref)
  WHERE external_ref IS NOT NULL;
