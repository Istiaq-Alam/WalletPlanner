-- Bank and card details for a wallet, stored as a JSON text blob.
-- Example: {"bankName":"BRAC Bank","accountNumber":"0123456789"}
ALTER TABLE wallets ADD COLUMN details TEXT;
