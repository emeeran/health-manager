CREATE TABLE sync_meta (
	key VARCHAR(64) NOT NULL, 
	value TEXT, 
	PRIMARY KEY (key)
);
CREATE TABLE sync_tombstones (
	table_name VARCHAR(64) NOT NULL, 
	row_id VARCHAR(64) NOT NULL, 
	deleted_at VARCHAR(32) NOT NULL, 
	PRIMARY KEY (table_name, row_id)
);
CREATE INDEX ix_sync_tombstones_deleted_at ON sync_tombstones (deleted_at);
CREATE TABLE sync_peers (
	id CHAR(32) NOT NULL, 
	device_id VARCHAR(64), 
	name VARCHAR(100) NOT NULL, 
	sync_key TEXT NOT NULL, 
	urls TEXT, 
	household_id CHAR(32) NOT NULL, 
	recv_mark VARCHAR(32), 
	sent_ack VARCHAR(32), 
	last_sync_at DATETIME, 
	last_error TEXT, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_sync_peers_device_id ON sync_peers (device_id);
ALTER TABLE family_members ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE family_members SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_family_members;
CREATE TRIGGER sync_ins_family_members AFTER INSERT ON family_members WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE family_members SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_family_members;
CREATE TRIGGER sync_upd_family_members AFTER UPDATE ON family_members WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE family_members SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_family_members;
CREATE TRIGGER sync_del_family_members AFTER DELETE ON family_members BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('family_members', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE providers ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE providers SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_providers;
CREATE TRIGGER sync_ins_providers AFTER INSERT ON providers WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE providers SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_providers;
CREATE TRIGGER sync_upd_providers AFTER UPDATE ON providers WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE providers SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_providers;
CREATE TRIGGER sync_del_providers AFTER DELETE ON providers BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('providers', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE provider_assignments ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE provider_assignments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_provider_assignments;
CREATE TRIGGER sync_ins_provider_assignments AFTER INSERT ON provider_assignments WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE provider_assignments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_provider_assignments;
CREATE TRIGGER sync_upd_provider_assignments AFTER UPDATE ON provider_assignments WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE provider_assignments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_provider_assignments;
CREATE TRIGGER sync_del_provider_assignments AFTER DELETE ON provider_assignments BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('provider_assignments', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE health_records ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE health_records SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_health_records;
CREATE TRIGGER sync_ins_health_records AFTER INSERT ON health_records WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE health_records SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_health_records;
CREATE TRIGGER sync_upd_health_records AFTER UPDATE ON health_records WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE health_records SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_health_records;
CREATE TRIGGER sync_del_health_records AFTER DELETE ON health_records BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('health_records', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE attachments ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE attachments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_attachments;
CREATE TRIGGER sync_ins_attachments AFTER INSERT ON attachments WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE attachments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_attachments;
CREATE TRIGGER sync_upd_attachments AFTER UPDATE ON attachments WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE attachments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_attachments;
CREATE TRIGGER sync_del_attachments AFTER DELETE ON attachments BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('attachments', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE lab_results ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE lab_results SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_lab_results;
CREATE TRIGGER sync_ins_lab_results AFTER INSERT ON lab_results WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE lab_results SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_lab_results;
CREATE TRIGGER sync_upd_lab_results AFTER UPDATE ON lab_results WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE lab_results SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_lab_results;
CREATE TRIGGER sync_del_lab_results AFTER DELETE ON lab_results BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('lab_results', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE vital_measurements ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE vital_measurements SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_vital_measurements;
CREATE TRIGGER sync_ins_vital_measurements AFTER INSERT ON vital_measurements WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE vital_measurements SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_vital_measurements;
CREATE TRIGGER sync_upd_vital_measurements AFTER UPDATE ON vital_measurements WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE vital_measurements SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_vital_measurements;
CREATE TRIGGER sync_del_vital_measurements AFTER DELETE ON vital_measurements BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('vital_measurements', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE medications ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE medications SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_medications;
CREATE TRIGGER sync_ins_medications AFTER INSERT ON medications WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE medications SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_medications;
CREATE TRIGGER sync_upd_medications AFTER UPDATE ON medications WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE medications SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_medications;
CREATE TRIGGER sync_del_medications AFTER DELETE ON medications BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('medications', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE allergies ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE allergies SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_allergies;
CREATE TRIGGER sync_ins_allergies AFTER INSERT ON allergies WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE allergies SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_allergies;
CREATE TRIGGER sync_upd_allergies AFTER UPDATE ON allergies WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE allergies SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_allergies;
CREATE TRIGGER sync_del_allergies AFTER DELETE ON allergies BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('allergies', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE condition_episodes ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE condition_episodes SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_condition_episodes;
CREATE TRIGGER sync_ins_condition_episodes AFTER INSERT ON condition_episodes WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE condition_episodes SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_condition_episodes;
CREATE TRIGGER sync_upd_condition_episodes AFTER UPDATE ON condition_episodes WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE condition_episodes SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_condition_episodes;
CREATE TRIGGER sync_del_condition_episodes AFTER DELETE ON condition_episodes BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('condition_episodes', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE appointments ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE appointments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_appointments;
CREATE TRIGGER sync_ins_appointments AFTER INSERT ON appointments WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE appointments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_appointments;
CREATE TRIGGER sync_upd_appointments AFTER UPDATE ON appointments WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE appointments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_appointments;
CREATE TRIGGER sync_del_appointments AFTER DELETE ON appointments BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('appointments', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
ALTER TABLE reminders ADD COLUMN sync_updated_at VARCHAR(32);
UPDATE reminders SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now');
DROP TRIGGER IF EXISTS sync_ins_reminders;
CREATE TRIGGER sync_ins_reminders AFTER INSERT ON reminders WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE reminders SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_upd_reminders;
CREATE TRIGGER sync_upd_reminders AFTER UPDATE ON reminders WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE reminders SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
DROP TRIGGER IF EXISTS sync_del_reminders;
CREATE TRIGGER sync_del_reminders AFTER DELETE ON reminders BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('reminders', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE INDEX IF NOT EXISTS ix_sync_tombstones_deleted_at ON sync_tombstones (deleted_at);
