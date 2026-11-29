-- Phase 12. Preserve legacy rows and blobs for the gated copy and cutover.
CREATE TABLE r2_media_settings (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 upload_bytes INTEGER NOT NULL CHECK(upload_bytes BETWEEN 1 AND 10000000),
 cafe_bytes INTEGER NOT NULL CHECK(cafe_bytes BETWEEN 1 AND 8000000000),
 global_bytes INTEGER NOT NULL CHECK(global_bytes BETWEEN 1 AND 8000000000),
 warning_percent INTEGER NOT NULL CHECK(warning_percent BETWEEN 1 AND 100)
);
INSERT INTO r2_media_settings VALUES (1,10000000,100000000,8000000000,80);

CREATE TABLE r2_media_usage (
 scope TEXT PRIMARY KEY NOT NULL,
 bytes INTEGER NOT NULL CHECK(bytes>=0)
);
INSERT INTO r2_media_usage VALUES ('',0);

CREATE TABLE r2_media_objects (
 object_key TEXT PRIMARY KEY NOT NULL,
 cafe_id TEXT NOT NULL,
 size INTEGER NOT NULL CHECK(size>0),
 sha256 TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('staged','active','retired')),
 created_at TEXT NOT NULL
);
CREATE INDEX r2_media_state ON r2_media_objects(state,created_at,object_key);
CREATE INDEX r2_media_cafe ON r2_media_objects(cafe_id,object_key);

CREATE TRIGGER r2_media_reserve BEFORE INSERT ON r2_media_objects
WHEN EXISTS (
 SELECT 1 FROM r2_media_settings s WHERE s.singleton=1 AND (
   NEW.size+COALESCE((SELECT bytes FROM r2_media_usage WHERE scope=NEW.cafe_id),0)>s.cafe_bytes
   OR NEW.size+(SELECT bytes FROM r2_media_usage WHERE scope='')>s.global_bytes
 )
)
BEGIN SELECT RAISE(ABORT,'r2_media_capacity'); END;

CREATE TRIGGER r2_media_account_insert AFTER INSERT ON r2_media_objects BEGIN
 UPDATE r2_media_usage SET bytes=bytes+NEW.size WHERE scope='';
 INSERT INTO r2_media_usage(scope,bytes) VALUES(NEW.cafe_id,NEW.size)
 ON CONFLICT(scope) DO UPDATE SET bytes=bytes+excluded.bytes;
END;

CREATE TRIGGER r2_media_account_delete AFTER DELETE ON r2_media_objects BEGIN
 UPDATE r2_media_usage SET bytes=bytes-OLD.size WHERE scope IN ('',OLD.cafe_id);
 DELETE FROM r2_media_usage WHERE scope=OLD.cafe_id AND bytes=0;
END;

CREATE TABLE cafe_images (
 id TEXT PRIMARY KEY NOT NULL,
 cafe_id TEXT NOT NULL REFERENCES cafes(id),
 kind TEXT NOT NULL CHECK(kind IN ('cover','gallery')),
 position INTEGER NOT NULL,
 mime TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE REFERENCES r2_media_objects(object_key),
 updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX cafe_image_cover ON cafe_images(cafe_id) WHERE kind='cover';
CREATE INDEX cafe_images_order ON cafe_images(cafe_id,kind,position,id);

CREATE TRIGGER cafe_image_retire_update AFTER UPDATE OF object_key ON cafe_images
WHEN OLD.object_key<>NEW.object_key
BEGIN UPDATE r2_media_objects SET state='retired' WHERE object_key=OLD.object_key; END;
CREATE TRIGGER cafe_image_retire_delete AFTER DELETE ON cafe_images
BEGIN UPDATE r2_media_objects SET state='retired' WHERE object_key=OLD.object_key; END;

CREATE TRIGGER application_image_retire_update AFTER UPDATE OF object_key ON media_objects
WHEN OLD.object_key<>NEW.object_key
BEGIN UPDATE r2_media_objects SET state='retired' WHERE object_key=OLD.object_key; END;
CREATE TRIGGER application_image_retire AFTER DELETE ON media_objects
BEGIN UPDATE r2_media_objects SET state='retired' WHERE object_key=OLD.object_key; END;
CREATE TRIGGER menu_image_retire AFTER DELETE ON menu_images
BEGIN UPDATE r2_media_objects SET state='retired' WHERE object_key=OLD.object_key; END;

-- New R2 rows use the ledger for exact size and quotas. Keep the 0009 size field
-- within its legacy range and leave legacy accounting intact for existing rows.
ALTER TABLE menu_images ADD COLUMN r2_size INTEGER CHECK(r2_size BETWEEN 1 AND 10000000);
DROP TRIGGER menu_images_quota_insert;
DROP TRIGGER menu_images_quota_delete;
CREATE TRIGGER menu_images_quota_insert AFTER INSERT ON menu_images WHEN NEW.r2_size IS NULL BEGIN
 INSERT INTO menu_tenant_usage(cafe_id,images,image_bytes) VALUES(NEW.cafe_id,1,NEW.size)
 ON CONFLICT(cafe_id) DO UPDATE SET images=images+1,image_bytes=image_bytes+excluded.image_bytes;
 UPDATE menu_media_usage SET images=images+1,bytes=bytes+NEW.size WHERE singleton=1;
END;
CREATE TRIGGER menu_images_quota_delete AFTER DELETE ON menu_images WHEN OLD.r2_size IS NULL BEGIN
 UPDATE menu_tenant_usage SET images=images-1,image_bytes=image_bytes-OLD.size WHERE cafe_id=OLD.cafe_id;
 UPDATE menu_media_usage SET images=images-1,bytes=bytes-OLD.size WHERE singleton=1;
END;
CREATE INDEX menu_images_object ON menu_images(object_key) WHERE object_key IS NOT NULL;

-- Preserve the original R2 location, if a pre-Phase-12 deployment used one.
CREATE TABLE r2_media_migration (
 kind TEXT NOT NULL CHECK(kind IN ('photo','menu')),
 image_id TEXT NOT NULL,
 source_key TEXT,
 destination_key TEXT NOT NULL,
 PRIMARY KEY(kind,image_id)
);
