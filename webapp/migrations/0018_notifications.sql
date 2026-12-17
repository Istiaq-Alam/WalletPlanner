-- Insight notifications that follow the account.
ALTER TABLE settings ADD COLUMN notifications_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN notification_times TEXT NOT NULL DEFAULT '["11:00","12:00","16:00","19:00","22:00"]';
ALTER TABLE settings ADD COLUMN notification_timezone TEXT NOT NULL DEFAULT '';

-- Browser Web Push subscriptions. One browser endpoint can belong to only one account.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'en',
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_success_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions (user_id);

-- Android FCM device tokens. Tokens are unique per app install.
CREATE TABLE IF NOT EXISTS push_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  token TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  device_name TEXT,
  lang TEXT NOT NULL DEFAULT 'en',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_success_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_push_devices_user ON push_devices (user_id);

-- One row per user and scheduled local time, so a cron retry cannot send twice.
CREATE TABLE IF NOT EXISTS notification_log (
  user_id TEXT NOT NULL,
  slot_key TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  channels INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, slot_key),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_notification_log_sent ON notification_log (sent_at);
