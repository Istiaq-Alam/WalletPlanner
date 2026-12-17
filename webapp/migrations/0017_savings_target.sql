-- Monthly savings target that follows the account.
ALTER TABLE settings ADD COLUMN monthly_savings_target_minor INTEGER NOT NULL DEFAULT 0;
