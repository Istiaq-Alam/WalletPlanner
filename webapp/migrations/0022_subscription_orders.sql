-- Premium pricing and manual subscription orders.
-- WalletFamily: BDT 199 per 30 days. Orders are reviewed and approved in /admin.

UPDATE subscription_plans
   SET name_en = 'WalletFamily',
       name_bn = 'ওয়ালেটফ্যামিলি',
       price_minor = 19900,
       currency = 'BDT',
       billing_days = 30,
       max_family_members = 6,
       features_json = '{"wallet_family":true,"family_members":6,"shared_transfers":true,"family_insights":true,"receipts":true}',
       is_active = 1,
       updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
 WHERE code = 'family';

CREATE TABLE IF NOT EXISTS subscription_orders (
  id                   TEXT    PRIMARY KEY,
  user_id              TEXT    NOT NULL REFERENCES users(id),
  plan_code            TEXT    NOT NULL REFERENCES subscription_plans(code),
  duration_days        INTEGER NOT NULL,
  amount_minor         INTEGER NOT NULL,
  currency             TEXT    NOT NULL,
  payment_method       TEXT    NOT NULL CHECK(payment_method IN ('bkash', 'nagad', 'bank')),
  sender_number        TEXT    NOT NULL,
  transaction_id       TEXT    NOT NULL,
  status               TEXT    NOT NULL DEFAULT 'pending'
                       CHECK(status IN ('pending', 'approved', 'rejected', 'cancelled')),
  admin_note           TEXT,
  reviewed_by_admin_id TEXT,
  reviewed_at          INTEGER,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sub_orders_user_created ON subscription_orders (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sub_orders_status_updated ON subscription_orders (status, updated_at);
