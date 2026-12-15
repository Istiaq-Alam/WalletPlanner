-- Bank and card wallets can hold a currency other than the account base currency.
ALTER TABLE wallets ADD COLUMN currency TEXT;
