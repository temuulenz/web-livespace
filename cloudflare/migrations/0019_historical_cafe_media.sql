-- The rolled-back 0016 schema exists in production and may be absent in clean local installs.
-- Retain its rows as the authority for public gallery order and cover selection.
CREATE TABLE r2_media_historical (
 photo_id TEXT PRIMARY KEY,
 destination_key TEXT NOT NULL UNIQUE REFERENCES r2_media_objects(object_key)
);
