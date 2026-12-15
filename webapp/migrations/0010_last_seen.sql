-- WalletPlanner migration 0010: last-seen time for the active-status dot.
-- The app sends a heartbeat while it is open; a user is shown as active when
-- the value is recent.

ALTER TABLE users ADD COLUMN last_seen_at INTEGER;
