-- WalletTrip: isolated group trip ledger, chat, receipts and monthly creation quota.

INSERT OR REPLACE INTO subscription_plans
  (code, name_en, name_bn, price_minor, currency, billing_days, max_family_members, features_json, is_active, updated_at)
VALUES
  ('trip', 'WalletTrip', 'ওয়ালেটট্রিপ', 19900, 'BDT', 30, 0,
   '{"wallet_trip":true,"max_trips_per_month":2}', 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('bundle', 'WalletPremium Bundle', 'ওয়ালেটপ্রিমিয়াম বান্ডেল', 34900, 'BDT', 30, 6,
   '{"wallet_family":true,"wallet_trip":true,"max_trips_per_month":2,"family_members":6}', 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000);

CREATE TABLE IF NOT EXISTS trip_quota_log (
  id         TEXT    PRIMARY KEY,
  user_id    TEXT    NOT NULL,
  trip_id    TEXT    NOT NULL,
  period_key TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trip_quota_user_period ON trip_quota_log(user_id, period_key);

CREATE TABLE IF NOT EXISTS trips (
  id                     TEXT    PRIMARY KEY,
  name                   TEXT    NOT NULL,
  owner_user_id          TEXT    NOT NULL REFERENCES users(id),
  currency               TEXT    NOT NULL DEFAULT 'BDT',
  start_date             TEXT    NOT NULL,
  end_date               TEXT    NOT NULL,
  valid_until            INTEGER NOT NULL,
  planned_members        INTEGER NOT NULL DEFAULT 1,
  total_budget_minor     INTEGER NOT NULL DEFAULT 0,
  per_head_budget_minor  INTEGER NOT NULL DEFAULT 0,
  report_footer_note     TEXT    DEFAULT '* অবশিষ্ট টাকা ফেরত চাহিয়া',
  status                 TEXT    NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'chat_expired')),
  warned_72h_at          INTEGER,
  warned_24h_at          INTEGER,
  chat_deleted_at        INTEGER,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trips_owner ON trips(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_trips_valid_status ON trips(status, valid_until);

CREATE TABLE IF NOT EXISTS trip_category_budgets (
  id           TEXT    PRIMARY KEY,
  trip_id      TEXT    NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  category_key TEXT    NOT NULL,
  label        TEXT    NOT NULL,
  budget_minor INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL,
  UNIQUE(trip_id, category_key)
);

CREATE TABLE IF NOT EXISTS trip_members (
  id                  TEXT    PRIMARY KEY,
  trip_id             TEXT    NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  user_id             TEXT    REFERENCES users(id),
  display_name        TEXT    NOT NULL,
  role                TEXT    NOT NULL DEFAULT 'member' CHECK(role IN ('head', 'co_admin', 'member')),
  payment_status      TEXT    NOT NULL DEFAULT 'pending' CHECK(payment_status IN ('pending', 'claimed', 'done')),
  personal_cash_minor INTEGER NOT NULL DEFAULT 0,
  confirmed_at        INTEGER,
  last_seen_at        INTEGER,
  is_guest            INTEGER NOT NULL DEFAULT 0,
  joined_at           INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  UNIQUE(trip_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_trip_members_trip ON trip_members(trip_id);
CREATE INDEX IF NOT EXISTS idx_trip_members_user ON trip_members(user_id);

CREATE TABLE IF NOT EXISTS trip_invites (
  id                 TEXT    PRIMARY KEY,
  trip_id            TEXT    NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  created_by_user_id TEXT    NOT NULL,
  invite_code        TEXT    NOT NULL UNIQUE,
  target_email       TEXT COLLATE NOCASE,
  status             TEXT    NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
  expires_at         INTEGER NOT NULL,
  created_at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trip_transactions (
  id                   TEXT    PRIMARY KEY,
  trip_id              TEXT    NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  type                 TEXT    NOT NULL CHECK(type IN ('income', 'expense')),
  title                TEXT    NOT NULL,
  unit_amount_minor    INTEGER NOT NULL CHECK(unit_amount_minor > 0),
  quantity             REAL    NOT NULL DEFAULT 1 CHECK(quantity > 0),
  total_amount_minor   INTEGER NOT NULL CHECK(total_amount_minor > 0),
  category_key         TEXT    NOT NULL DEFAULT 'misc',
  category_label       TEXT    NOT NULL DEFAULT 'Miscellaneous',
  payment_mode         TEXT    NOT NULL DEFAULT 'cash' CHECK(payment_mode IN ('cash', 'card')),
  member_id            TEXT REFERENCES trip_members(id) ON DELETE SET NULL,
  member_name_snapshot TEXT,
  note                 TEXT,
  receipt_key          TEXT,
  tx_at                INTEGER NOT NULL,
  created_by_user_id   TEXT    NOT NULL,
  client_ref           TEXT,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  deleted_at           INTEGER
);
CREATE INDEX IF NOT EXISTS idx_trip_tx_trip_updated ON trip_transactions(trip_id, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_trip_tx_client_ref
  ON trip_transactions(trip_id, client_ref) WHERE client_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS trip_messages (
  id                    TEXT    PRIMARY KEY,
  trip_id               TEXT    NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  sender_user_id        TEXT    NOT NULL,
  sender_name_snapshot  TEXT    NOT NULL,
  body                  TEXT,
  reply_to_id           TEXT,
  reply_preview_snapshot TEXT,
  receipt_key           TEXT,
  client_ts             INTEGER NOT NULL,
  server_ts             INTEGER NOT NULL,
  created_at            INTEGER NOT NULL,
  deleted_at            INTEGER
);
CREATE INDEX IF NOT EXISTS idx_trip_msg_trip_time ON trip_messages(trip_id, client_ts, server_ts);

CREATE TABLE IF NOT EXISTS trip_notifications (
  id         TEXT    PRIMARY KEY,
  user_id    TEXT    NOT NULL,
  trip_id    TEXT,
  kind       TEXT    NOT NULL,
  title      TEXT    NOT NULL,
  body       TEXT    NOT NULL,
  read_at    INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trip_notif_user ON trip_notifications(user_id, created_at);

CREATE TABLE IF NOT EXISTS deleted_trips (
  trip_id    TEXT    PRIMARY KEY,
  deleted_at INTEGER NOT NULL
);
