-- The scope changes independently of the measurement and replay history.
ALTER TABLE devices ADD COLUMN control_generation TEXT NOT NULL DEFAULT '00000000000000000000000000000000';

UPDATE devices SET control_generation=lower(hex(randomblob(16)));

CREATE TRIGGER devices_control_generation_insert AFTER INSERT ON devices
BEGIN
 UPDATE devices SET control_generation=lower(hex(randomblob(16))) WHERE id=NEW.id;
END;

CREATE TRIGGER devices_control_generation_scope AFTER UPDATE OF cafe_id, token_hash, enabled, revoked_at, kind, is_test ON devices
WHEN OLD.cafe_id IS NOT NEW.cafe_id OR OLD.token_hash IS NOT NEW.token_hash
 OR OLD.enabled IS NOT NEW.enabled OR OLD.revoked_at IS NOT NEW.revoked_at
 OR OLD.kind IS NOT NEW.kind OR OLD.is_test IS NOT NEW.is_test
BEGIN
 UPDATE devices SET control_generation=lower(hex(randomblob(16))) WHERE id=NEW.id;
END;

-- Audit rows outlive enrollment and café deletion. No credentials are recorded.
CREATE TABLE sensor_control_revisions (
 device_id TEXT NOT NULL,
 generation TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision > 0),
 cafe_id TEXT NOT NULL,
 actor_id TEXT NOT NULL,
 command_id TEXT NOT NULL,
 idempotency_key TEXT NOT NULL,
 request_hash TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('START','STOP','RESUME_SCHEDULE','SET_SCHEDULE')),
 at TEXT NOT NULL,
 schedule TEXT NOT NULL CHECK(json_valid(schedule)),
 override TEXT CHECK(override IS NULL OR json_valid(override)),
 PRIMARY KEY(device_id,generation,revision),
 UNIQUE(device_id,generation,idempotency_key)
) WITHOUT ROWID;

CREATE TRIGGER sensor_control_revisions_no_update BEFORE UPDATE ON sensor_control_revisions
BEGIN SELECT RAISE(ABORT,'sensor_control_revision_immutable'); END;

CREATE TRIGGER sensor_control_revisions_no_delete BEFORE DELETE ON sensor_control_revisions
BEGIN SELECT RAISE(ABORT,'sensor_control_revision_immutable'); END;
