-- Utility Bills: gas, internet, electricity and water bills under one category.
-- The client seed list in public/js/db-offline.js carries the same row.
INSERT OR IGNORE INTO categories
  (id, name, type, icon_key, color_hex, is_default, created_at, updated_at)
VALUES
  ('cat_utilities', 'Utility Bills', 'expense', 'bolt', '#0e7490', 1, 0, 0);
