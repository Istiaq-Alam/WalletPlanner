-- Walletner AI: compact daily quota counters, cached alert briefs and bundle access.

CREATE TABLE IF NOT EXISTS walletner_user_daily (
  user_id TEXT NOT NULL REFERENCES users(id),
  period_key TEXT NOT NULL,
  msg_count INTEGER NOT NULL DEFAULT 0,
  neurons_est INTEGER NOT NULL DEFAULT 0,
  window_minute TEXT,
  window_count INTEGER NOT NULL DEFAULT 0,
  last_request_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, period_key)
);

CREATE TABLE IF NOT EXISTS walletner_global_daily (
  period_key TEXT PRIMARY KEY,
  total_calls INTEGER NOT NULL DEFAULT 0,
  neurons_est INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS walletner_alerts_cache (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  month_key TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'en',
  data_hash TEXT NOT NULL,
  summary_text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, month_key, lang, data_hash)
);

-- Walletner is part of WalletPremium Bundle only.
UPDATE subscription_plans
   SET features_json = '{"wallet_family":true,"wallet_trip":true,"max_trips_per_month":2,"family_members":6,"walletner_ai":true}',
       updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
 WHERE code = 'bundle';
