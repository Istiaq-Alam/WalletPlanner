-- Edits to built-in (shared) categories are stored per account. The shared
-- category row stays the same for every account; an override replaces its
-- name, type, icon and colour for one account on every device.
CREATE TABLE IF NOT EXISTS category_overrides (
  user_id     TEXT    NOT NULL,
  category_id TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  type        TEXT    NOT NULL,
  icon_key    TEXT    NOT NULL DEFAULT 'tag',
  color_hex   TEXT    NOT NULL DEFAULT '#2f9e6e',
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, category_id)
);

CREATE INDEX IF NOT EXISTS idx_category_overrides_user ON category_overrides (user_id, updated_at);
