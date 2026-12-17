-- Six daily notification times. Existing default rows get the new 08:00 slot.
UPDATE settings
   SET notification_times = '["08:00","11:00","12:00","16:00","19:00","22:00"]'
 WHERE notification_times = '["11:00","12:00","16:00","19:00","22:00"]';

UPDATE app_meta
   SET value = '["08:00","11:00","12:00","16:00","19:00","22:00"]'
 WHERE key = 'admin_notification_times'
   AND value = '["11:00","12:00","16:00","19:00","22:00"]';
