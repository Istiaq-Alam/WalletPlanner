-- MRT Recharge: money put on a Metro card. The client seed list in
-- public/js/db-offline.js carries the same row.
INSERT OR IGNORE INTO categories
  (id, name, type, icon_key, color_hex, is_default, created_at, updated_at)
VALUES
  ('cat_mrt_recharge', 'MRT Recharge', 'expense', 'train', '#0f766e', 1, 0, 0);
