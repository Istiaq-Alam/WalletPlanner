-- WalletFamily: premium plans, family groups, shared ledger and mirror links.

CREATE TABLE IF NOT EXISTS subscription_plans (
  code               TEXT PRIMARY KEY,
  name_en            TEXT    NOT NULL,
  name_bn            TEXT    NOT NULL,
  price_minor        INTEGER NOT NULL DEFAULT 0,
  currency           TEXT    NOT NULL DEFAULT 'BDT',
  billing_days       INTEGER NOT NULL DEFAULT 30,
  max_family_members INTEGER NOT NULL DEFAULT 0,
  features_json      TEXT    NOT NULL DEFAULT '{}',
  is_active          INTEGER NOT NULL DEFAULT 1,
  updated_at         INTEGER NOT NULL
);

INSERT OR IGNORE INTO subscription_plans
  (code, name_en, name_bn, price_minor, currency, billing_days, max_family_members, features_json, is_active, updated_at)
VALUES
  ('free', 'Free', 'ফ্রি', 0, 'BDT', 30, 0, '{}', 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('family', 'WalletFamily', 'ওয়ালেটফ্যামিলি', 0, 'BDT', 30, 6, '{"wallet_family":true}', 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('plan_2', 'Plan 2', 'প্ল্যান ২', 0, 'BDT', 30, 0, '{"plan_2":true}', 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000);

CREATE TABLE IF NOT EXISTS user_subscriptions (
  id                  TEXT    PRIMARY KEY,
  user_id             TEXT    NOT NULL REFERENCES users(id),
  plan_code           TEXT    NOT NULL REFERENCES subscription_plans(code),
  status              TEXT    NOT NULL CHECK(status IN ('active', 'grace', 'expired', 'cancelled')),
  started_at          INTEGER NOT NULL,
  expires_at          INTEGER,
  grace_until         INTEGER,
  payment_ref         TEXT,
  granted_by_admin_id TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_subs_user_status ON user_subscriptions (user_id, status);

CREATE TABLE IF NOT EXISTS families (
  id                   TEXT    PRIMARY KEY,
  name                 TEXT    NOT NULL,
  owner_user_id        TEXT    NOT NULL REFERENCES users(id),
  currency             TEXT    NOT NULL DEFAULT 'BDT',
  monthly_budget_minor INTEGER NOT NULL DEFAULT 0,
  status               TEXT    NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'readonly', 'archived')),
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  deleted_at           INTEGER
);
CREATE INDEX IF NOT EXISTS idx_families_owner ON families (owner_user_id);

CREATE TABLE IF NOT EXISTS family_members (
  id                   TEXT    PRIMARY KEY,
  family_id            TEXT    NOT NULL REFERENCES families(id),
  user_id              TEXT    NOT NULL REFERENCES users(id),
  role                 TEXT    NOT NULL DEFAULT 'member' CHECK(role IN ('owner', 'admin', 'member')),
  nickname             TEXT,
  default_wallet_id    TEXT,
  allow_delegate_entry INTEGER NOT NULL DEFAULT 0,
  status               TEXT    NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'left', 'removed')),
  joined_at            INTEGER NOT NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  deleted_at           INTEGER,
  UNIQUE(family_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_family_members_user_status ON family_members (user_id, status);
CREATE INDEX IF NOT EXISTS idx_family_members_family_updated ON family_members (family_id, updated_at);

CREATE TABLE IF NOT EXISTS family_invites (
  id                 TEXT PRIMARY KEY,
  family_id          TEXT NOT NULL REFERENCES families(id),
  invited_by_user_id TEXT NOT NULL REFERENCES users(id),
  target_email       TEXT COLLATE NOCASE,
  invite_code        TEXT NOT NULL UNIQUE,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'revoked', 'expired')),
  expires_at         INTEGER NOT NULL,
  accepted_by_user_id TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_family_invites_email ON family_invites (target_email, status);
CREATE INDEX IF NOT EXISTS idx_family_invites_family ON family_invites (family_id, status);

CREATE TABLE IF NOT EXISTS family_transactions (
  id                         TEXT    PRIMARY KEY,
  family_id                  TEXT    NOT NULL REFERENCES families(id),
  kind                       TEXT    NOT NULL CHECK(kind IN ('income', 'expense', 'transfer')),
  amount_minor               INTEGER NOT NULL CHECK(amount_minor > 0),
  currency                   TEXT    NOT NULL DEFAULT 'BDT',
  category_id                TEXT,
  category_name_snapshot     TEXT,
  note                       TEXT,
  receipt_key                TEXT,
  transaction_at             INTEGER NOT NULL,
  created_by_user_id         TEXT    NOT NULL REFERENCES users(id),
  actor_user_id              TEXT    NOT NULL REFERENCES users(id),
  counterparty_user_id       TEXT    REFERENCES users(id),
  actor_wallet_id            TEXT,
  counterparty_wallet_id     TEXT,
  actor_name_snapshot        TEXT,
  counterparty_name_snapshot TEXT,
  status                     TEXT    NOT NULL DEFAULT 'confirmed' CHECK(status IN ('pending', 'confirmed')),
  client_ref                 TEXT,
  created_at                 INTEGER NOT NULL,
  updated_at                 INTEGER NOT NULL,
  deleted_at                 INTEGER
);
CREATE INDEX IF NOT EXISTS idx_fam_tx_family_updated ON family_transactions (family_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_fam_tx_family_time ON family_transactions (family_id, transaction_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fam_tx_client_ref
  ON family_transactions (family_id, client_ref)
  WHERE client_ref IS NOT NULL;

ALTER TABLE transactions ADD COLUMN family_id TEXT;
ALTER TABLE transactions ADD COLUMN family_tx_id TEXT;
ALTER TABLE transactions ADD COLUMN family_kind TEXT;
CREATE INDEX IF NOT EXISTS idx_tx_user_family_tx ON transactions (user_id, family_tx_id);

INSERT OR IGNORE INTO categories (id, user_id, name, type, icon_key, color_hex, is_default, created_at, updated_at)
VALUES
  ('cat_family_transfer_out', NULL, 'Family Transfer Sent', 'expense', 'walletArrow', '#0f766e', 1, 0, 0),
  ('cat_family_transfer_in', NULL, 'Family Transfer Received', 'income', 'walletArrow', '#078a6e', 1, 0, 0);
