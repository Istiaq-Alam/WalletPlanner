-- Recurring entries can pick an icon, like categories do.
ALTER TABLE recurring_transactions ADD COLUMN icon_key TEXT DEFAULT 'repeat';
