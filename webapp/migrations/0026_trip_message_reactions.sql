-- Per-member like/dislike reactions on trip chat messages, stored as a
-- JSON map: {"user_id":"like"|"dislike"}.
ALTER TABLE trip_messages ADD COLUMN reactions TEXT;
