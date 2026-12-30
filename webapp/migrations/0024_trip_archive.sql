-- WalletTrip expiry: PDF report delivery log, archive timestamp and auto-delete.
-- Trips stay in status 'chat_expired' after closure. archived_at marks the
-- read-only archive stage; the hourly cron removes the trip after 30 days.

ALTER TABLE trips ADD COLUMN report_mailed_at INTEGER;
ALTER TABLE trips ADD COLUMN archived_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_trips_archive ON trips(status, valid_until, archived_at);

CREATE TABLE IF NOT EXISTS trip_report_deliveries (
  trip_id TEXT    NOT NULL,
  user_id TEXT    NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (trip_id, user_id)
);
