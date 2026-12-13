CREATE TABLE alembic_version (
	version_num VARCHAR(32) NOT NULL, 
	CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);
CREATE TABLE allergies (
	id CHAR(32) NOT NULL, 
	member_id CHAR(32) NOT NULL, 
	substance TEXT NOT NULL, 
	severity VARCHAR(16) NOT NULL, 
	reaction TEXT, 
	verified BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(member_id) REFERENCES family_members (id)
);
CREATE TABLE appointments (
	id CHAR(32) NOT NULL, 
	member_id CHAR(32) NOT NULL, 
	scheduled_at DATETIME NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	provider_id CHAR(32), 
	location TEXT, 
	notes TEXT, 
	status VARCHAR(16) NOT NULL, 
	record_id CHAR(32), 
	notified_at DATETIME, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(member_id) REFERENCES family_members (id), 
	FOREIGN KEY(provider_id) REFERENCES providers (id), 
	FOREIGN KEY(record_id) REFERENCES health_records (id)
);
CREATE TABLE attachments (
	id CHAR(32) NOT NULL, 
	record_id CHAR(32) NOT NULL, 
	file_path VARCHAR(200) NOT NULL, 
	content_hash VARCHAR(64) NOT NULL, 
	file_size BIGINT NOT NULL, 
	mime VARCHAR(100) NOT NULL, 
	original_name TEXT NOT NULL, 
	encrypted BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(record_id) REFERENCES health_records (id)
);
CREATE TABLE condition_episodes (
	id CHAR(32) NOT NULL, 
	member_id CHAR(32) NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	icd10_code VARCHAR(10), 
	status VARCHAR(16) NOT NULL, 
	onset_date DATE, 
	resolution_date DATE, 
	notes TEXT, 
	tracked_labs TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(member_id) REFERENCES family_members (id)
);
CREATE TABLE family_members (
	id CHAR(32) NOT NULL, 
	household_id CHAR(32) NOT NULL, 
	name VARCHAR(120) NOT NULL, 
	relationship VARCHAR(16) NOT NULL, 
	birth_date DATE, 
	sex VARCHAR(10), 
	notes VARCHAR(2000), 
	phone TEXT, 
	address TEXT, 
	medical_history TEXT, 
	family_medical_history TEXT, 
	current_medications TEXT, 
	blood_group VARCHAR(8), 
	emergency_contact_name TEXT, 
	emergency_contact_phone TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(household_id) REFERENCES households (id)
);
CREATE TABLE health_records (
	id CHAR(32) NOT NULL, 
	member_id CHAR(32) NOT NULL, 
	record_type VARCHAR(32) NOT NULL, 
	record_date DATE NOT NULL, 
	record_time TIME, 
	clinical_data TEXT, 
	diagnosis TEXT, 
	investigations TEXT, 
	prescription_text TEXT, 
	summary TEXT, 
	doctor_name TEXT, 
	provider_id CHAR(32), 
	tags VARCHAR(500), 
	condition_id CHAR(32), 
	content_hash VARCHAR(64), 
	merged_into_id CHAR(32), 
	is_deleted BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(member_id) REFERENCES family_members (id), 
	FOREIGN KEY(provider_id) REFERENCES providers (id), 
	FOREIGN KEY(condition_id) REFERENCES condition_episodes (id)
);
CREATE TABLE household_members (
	id CHAR(32) NOT NULL, 
	household_id CHAR(32) NOT NULL, 
	user_id CHAR(32) NOT NULL, 
	role VARCHAR(16) NOT NULL, 
	invited_by CHAR(32), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_household_members_user UNIQUE (user_id), 
	FOREIGN KEY(household_id) REFERENCES households (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);
CREATE TABLE households (
	id CHAR(32) NOT NULL, 
	name VARCHAR(120) NOT NULL, 
	primary_user_id CHAR(32) NOT NULL, 
	settings_json TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(primary_user_id) REFERENCES users (id)
);
CREATE TABLE lab_results (
	id CHAR(32) NOT NULL, 
	member_id CHAR(32) NOT NULL, 
	record_id CHAR(32), 
	test_name VARCHAR(200) NOT NULL, 
	result TEXT, 
	units VARCHAR(50), 
	ref_value TEXT, 
	note TEXT, 
	value_num FLOAT, 
	ref_low_num FLOAT, 
	ref_high_num FLOAT, 
	flag VARCHAR(10), 
	record_date DATE, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(member_id) REFERENCES family_members (id), 
	FOREIGN KEY(record_id) REFERENCES health_records (id)
);
CREATE TABLE medications (
	id CHAR(32) NOT NULL, 
	member_id CHAR(32) NOT NULL, 
	record_id CHAR(32), 
	medicine VARCHAR(200) NOT NULL, 
	medicine_key VARCHAR(200) NOT NULL, 
	dose_form VARCHAR(16), 
	dosage VARCHAR(120), 
	timing VARCHAR(200), 
	duration_days INTEGER, 
	start_date DATE, 
	end_date DATE, 
	status VARCHAR(16) NOT NULL, 
	schedule_type VARCHAR(16) NOT NULL, 
	schedule_json TEXT, 
	condition_id CHAR(32), 
	provider_name TEXT, 
	notes TEXT, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(member_id) REFERENCES family_members (id), 
	FOREIGN KEY(record_id) REFERENCES health_records (id), 
	FOREIGN KEY(condition_id) REFERENCES condition_episodes (id)
);
CREATE TABLE notifications (
	id CHAR(32) NOT NULL, 
	household_id CHAR(32) NOT NULL, 
	user_id CHAR(32), 
	title_encrypted VARCHAR(500) NOT NULL, 
	body_encrypted TEXT, 
	read_at DATETIME, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(household_id) REFERENCES households (id)
);
CREATE TABLE provider_assignments (
	id CHAR(32) NOT NULL, 
	member_id CHAR(32) NOT NULL, 
	provider_id CHAR(32) NOT NULL, 
	uhid VARCHAR(64), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	CONSTRAINT uq_member_provider UNIQUE (member_id, provider_id), 
	FOREIGN KEY(member_id) REFERENCES family_members (id), 
	FOREIGN KEY(provider_id) REFERENCES providers (id)
);
CREATE TABLE providers (
	id CHAR(32) NOT NULL, 
	household_id CHAR(32) NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	specialty VARCHAR(120), 
	hospital VARCHAR(200), 
	phone TEXT, 
	notes VARCHAR(1000), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(household_id) REFERENCES households (id)
);
CREATE TABLE refresh_tokens (
	id CHAR(32) NOT NULL, 
	user_id CHAR(32) NOT NULL, 
	family_id CHAR(32), 
	token_hash VARCHAR(64) NOT NULL, 
	expires_at DATETIME NOT NULL, 
	revoked_at DATETIME, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);
CREATE TABLE reminders (
	id CHAR(32) NOT NULL, 
	member_id CHAR(32), 
	title VARCHAR(200) NOT NULL, 
	notes TEXT, 
	remind_at DATETIME NOT NULL, 
	repeat VARCHAR(16) NOT NULL, 
	done BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(member_id) REFERENCES family_members (id)
);
CREATE TABLE sync_meta (
	"key" VARCHAR(64) NOT NULL, 
	value TEXT, 
	PRIMARY KEY ("key")
);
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
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id)
);
CREATE TABLE sync_tombstones (
	table_name VARCHAR(64) NOT NULL, 
	row_id VARCHAR(64) NOT NULL, 
	deleted_at VARCHAR(32) NOT NULL, 
	PRIMARY KEY (table_name, row_id)
);
CREATE TABLE users (
	id CHAR(32) NOT NULL, 
	username VARCHAR(64) NOT NULL, 
	password_hash VARCHAR(255) NOT NULL, 
	role VARCHAR(16) NOT NULL, 
	is_active BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, 
	PRIMARY KEY (id)
);
CREATE TABLE vital_measurements (
	id CHAR(32) NOT NULL, 
	member_id CHAR(32) NOT NULL, 
	record_id CHAR(32), 
	vital_type VARCHAR(32) NOT NULL, 
	value_num FLOAT NOT NULL, 
	value_secondary FLOAT, 
	unit VARCHAR(20), 
	glucose_context VARCHAR(20), 
	measured_at DATETIME NOT NULL, 
	source VARCHAR(50), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, sync_updated_at VARCHAR(32), 
	PRIMARY KEY (id), 
	FOREIGN KEY(member_id) REFERENCES family_members (id), 
	FOREIGN KEY(record_id) REFERENCES health_records (id)
);
CREATE INDEX ix_allergies_member_id ON allergies (member_id);
CREATE INDEX ix_appointments_member_id ON appointments (member_id);
CREATE INDEX ix_appointments_scheduled_at ON appointments (scheduled_at);
CREATE INDEX ix_appointments_status ON appointments (status);
CREATE INDEX ix_attachments_content_hash ON attachments (content_hash);
CREATE INDEX ix_attachments_record_id ON attachments (record_id);
CREATE INDEX ix_condition_episodes_member_id ON condition_episodes (member_id);
CREATE INDEX ix_condition_episodes_status ON condition_episodes (status);
CREATE INDEX ix_family_members_household_id ON family_members (household_id);
CREATE INDEX ix_health_records_content_hash ON health_records (content_hash);
CREATE INDEX ix_health_records_is_deleted ON health_records (is_deleted);
CREATE INDEX ix_health_records_member_id ON health_records (member_id);
CREATE INDEX ix_health_records_record_type ON health_records (record_type);
CREATE INDEX ix_household_members_household_id ON household_members (household_id);
CREATE INDEX ix_household_members_user_id ON household_members (user_id);
CREATE INDEX ix_households_primary_user_id ON households (primary_user_id);
CREATE INDEX ix_lab_results_flag ON lab_results (flag);
CREATE INDEX ix_lab_results_member_id ON lab_results (member_id);
CREATE INDEX ix_lab_results_record_date ON lab_results (record_date);
CREATE INDEX ix_lab_results_record_id ON lab_results (record_id);
CREATE INDEX ix_lab_results_value_num ON lab_results (value_num);
CREATE INDEX ix_medications_medicine_key ON medications (medicine_key);
CREATE INDEX ix_medications_member_id ON medications (member_id);
CREATE INDEX ix_medications_record_id ON medications (record_id);
CREATE INDEX ix_medications_status ON medications (status);
CREATE INDEX ix_notifications_household_id ON notifications (household_id);
CREATE INDEX ix_provider_assignments_member_id ON provider_assignments (member_id);
CREATE INDEX ix_provider_assignments_provider_id ON provider_assignments (provider_id);
CREATE INDEX ix_providers_household_id ON providers (household_id);
CREATE INDEX ix_refresh_tokens_family_id ON refresh_tokens (family_id);
CREATE UNIQUE INDEX ix_refresh_tokens_token_hash ON refresh_tokens (token_hash);
CREATE INDEX ix_refresh_tokens_user_id ON refresh_tokens (user_id);
CREATE INDEX ix_reminders_done ON reminders (done);
CREATE INDEX ix_reminders_member_id ON reminders (member_id);
CREATE INDEX ix_reminders_remind_at ON reminders (remind_at);
CREATE INDEX ix_sync_peers_device_id ON sync_peers (device_id);
CREATE INDEX ix_sync_tombstones_deleted_at ON sync_tombstones (deleted_at);
CREATE UNIQUE INDEX ix_users_username ON users (username);
CREATE INDEX ix_vital_measurements_measured_at ON vital_measurements (measured_at);
CREATE INDEX ix_vital_measurements_member_id ON vital_measurements (member_id);
CREATE INDEX ix_vital_measurements_record_id ON vital_measurements (record_id);
CREATE INDEX ix_vital_measurements_vital_type ON vital_measurements (vital_type);
CREATE TRIGGER sync_del_allergies AFTER DELETE ON allergies BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('allergies', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_appointments AFTER DELETE ON appointments BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('appointments', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_attachments AFTER DELETE ON attachments BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('attachments', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_condition_episodes AFTER DELETE ON condition_episodes BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('condition_episodes', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_family_members AFTER DELETE ON family_members BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('family_members', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_health_records AFTER DELETE ON health_records BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('health_records', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_lab_results AFTER DELETE ON lab_results BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('lab_results', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_medications AFTER DELETE ON medications BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('medications', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_provider_assignments AFTER DELETE ON provider_assignments BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('provider_assignments', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_providers AFTER DELETE ON providers BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('providers', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_reminders AFTER DELETE ON reminders BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('reminders', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_del_vital_measurements AFTER DELETE ON vital_measurements BEGIN INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) VALUES ('vital_measurements', OLD.id, strftime('%Y-%m-%d %H:%M:%f', 'now')); END;
CREATE TRIGGER sync_ins_allergies AFTER INSERT ON allergies WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE allergies SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_appointments AFTER INSERT ON appointments WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE appointments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_attachments AFTER INSERT ON attachments WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE attachments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_condition_episodes AFTER INSERT ON condition_episodes WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE condition_episodes SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_family_members AFTER INSERT ON family_members WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE family_members SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_health_records AFTER INSERT ON health_records WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE health_records SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_lab_results AFTER INSERT ON lab_results WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE lab_results SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_medications AFTER INSERT ON medications WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE medications SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_provider_assignments AFTER INSERT ON provider_assignments WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE provider_assignments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_providers AFTER INSERT ON providers WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE providers SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_reminders AFTER INSERT ON reminders WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE reminders SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_ins_vital_measurements AFTER INSERT ON vital_measurements WHEN NEW.sync_updated_at IS NULL BEGIN UPDATE vital_measurements SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_allergies AFTER UPDATE ON allergies WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE allergies SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_appointments AFTER UPDATE ON appointments WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE appointments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_attachments AFTER UPDATE ON attachments WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE attachments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_condition_episodes AFTER UPDATE ON condition_episodes WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE condition_episodes SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_family_members AFTER UPDATE ON family_members WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE family_members SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_health_records AFTER UPDATE ON health_records WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE health_records SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_lab_results AFTER UPDATE ON lab_results WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE lab_results SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_medications AFTER UPDATE ON medications WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE medications SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_provider_assignments AFTER UPDATE ON provider_assignments WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE provider_assignments SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_providers AFTER UPDATE ON providers WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE providers SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_reminders AFTER UPDATE ON reminders WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE reminders SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
CREATE TRIGGER sync_upd_vital_measurements AFTER UPDATE ON vital_measurements WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN UPDATE vital_measurements SET sync_updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE rowid = NEW.rowid; END;
