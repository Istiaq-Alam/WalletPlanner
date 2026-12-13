-- Mail (Gmail) credentials that an admin can replace from the console.
--
-- The worker prefers the refresh token stored here. It falls back to the
-- GMAIL_REFRESH_TOKEN secret when this table has no live row, so existing
-- deployments keep sending mail after this migration runs.
--
-- One row per provider. The refresh token is a secret: never return it from
-- an API response, and never write it to the logs.

CREATE TABLE IF NOT EXISTS mail_credentials (
  provider       TEXT PRIMARY KEY,           -- 'gmail'
  refresh_token  TEXT,                       -- long-lived token from Google
  account_email  TEXT,                       -- who the mail is sent as
  scopes         TEXT,                       -- space-separated grant
  status         TEXT NOT NULL DEFAULT 'ok', -- 'ok' | 'invalid'
  last_error     TEXT,                       -- last failure, for the console
  last_error_at  INTEGER,
  connected_at   INTEGER,                    -- last successful reconnect
  connected_by   TEXT,                       -- admin user id
  updated_at     INTEGER NOT NULL
);
