CREATE TABLE r2_media_transform_usage (
 month TEXT PRIMARY KEY NOT NULL,
 attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 4000)
);

ALTER TABLE r2_media_objects ADD COLUMN parent_key TEXT REFERENCES r2_media_objects(object_key);
CREATE UNIQUE INDEX r2_media_thumbnail ON r2_media_objects(parent_key) WHERE parent_key IS NOT NULL;

CREATE TRIGGER r2_media_retire_thumbnail
AFTER UPDATE OF state ON r2_media_objects
WHEN NEW.state='retired' AND OLD.state<>'retired' AND NEW.parent_key IS NULL
BEGIN
 UPDATE r2_media_objects SET state='retired' WHERE parent_key=NEW.object_key;
END;
