-- Family health records. Every signed-in account of this instance shares
-- them (one family per server). Timestamps are Unix milliseconds; calendar
-- dates are TEXT 'YYYY-MM-DD' and clock times TEXT 'HH:MM'. Never edit a
-- migration that has shipped: add the next number.

CREATE TABLE members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    relationship TEXT NOT NULL DEFAULT 'self',
    birth_date TEXT,
    sex TEXT,
    blood_group TEXT,
    phone TEXT,
    address TEXT,
    notes TEXT,
    medical_history TEXT,
    family_medical_history TEXT,
    emergency_contact_name TEXT,
    emergency_contact_phone TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    specialty TEXT,
    hospital TEXT,
    phone TEXT,
    notes TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

-- A member's care team; uhid is the hospital's patient id for that member.
CREATE TABLE member_providers (
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    uhid TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (member_id, provider_id)
);

CREATE TABLE conditions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    icd10_code TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    onset_date TEXT,
    resolution_date TEXT,
    notes TEXT,
    -- JSON array of lab test names charted on the condition page.
    tracked_labs TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX conditions_member ON conditions(member_id);

-- A visit or other dated record (doctor visit, eye checkup, lab test…).
CREATE TABLE records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    record_type TEXT NOT NULL DEFAULT 'doctor_visit',
    record_date TEXT NOT NULL,
    record_time TEXT,
    title TEXT,
    provider_id INTEGER REFERENCES providers(id) ON DELETE SET NULL,
    condition_id INTEGER REFERENCES conditions(id) ON DELETE SET NULL,
    doctor_name TEXT,
    diagnosis TEXT,
    clinical_data TEXT,
    investigations TEXT,
    prescription_text TEXT,
    summary TEXT,
    tags TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX records_member_date ON records(member_id, record_date);

-- A file attached to a record. The bytes live in groot storage under
-- storage_key (records/<record id>/<uuid>-<name>).
CREATE TABLE attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    record_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX attachments_record ON attachments(record_id);

CREATE TABLE allergies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    substance TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'mild',
    reaction TEXT,
    verified INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX allergies_member ON allergies(member_id);

-- schedule_type: daily | prn | taper | cycle. schedule is a JSON object:
-- {slots: [...], slotTimes: {slot: "HH:MM"}, dosesStart, step, stepEveryDays,
-- floor, onDays, offDays}; see dosing.go.
CREATE TABLE medications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    record_id INTEGER REFERENCES records(id) ON DELETE SET NULL,
    condition_id INTEGER REFERENCES conditions(id) ON DELETE SET NULL,
    medicine TEXT NOT NULL,
    dose_form TEXT,
    dosage TEXT,
    timing TEXT,
    duration_days INTEGER,
    start_date TEXT,
    end_date TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    schedule_type TEXT NOT NULL DEFAULT 'daily',
    schedule TEXT NOT NULL DEFAULT '{}',
    prescriber TEXT,
    notes TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX medications_member ON medications(member_id, status);

CREATE TABLE lab_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    record_id INTEGER REFERENCES records(id) ON DELETE SET NULL,
    test_name TEXT NOT NULL,
    result TEXT,
    value_num REAL,
    units TEXT,
    ref_range TEXT,
    ref_low REAL,
    ref_high REAL,
    flag TEXT,
    result_date TEXT,
    note TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX lab_results_member ON lab_results(member_id, test_name, result_date);

CREATE TABLE vitals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    record_id INTEGER REFERENCES records(id) ON DELETE SET NULL,
    vital_type TEXT NOT NULL,
    value REAL NOT NULL,
    value_secondary REAL,
    unit TEXT,
    glucose_context TEXT,
    measured_at INTEGER NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX vitals_member ON vitals(member_id, vital_type, measured_at);

CREATE TABLE appointments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    provider_id INTEGER REFERENCES providers(id) ON DELETE SET NULL,
    record_id INTEGER REFERENCES records(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL,
    location TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'scheduled',
    -- The scheduled_at the day-before notification was sent for; a moved
    -- appointment no longer matches it and is notified again.
    notified_for INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX appointments_time ON appointments(status, scheduled_at);

-- repeat: none | daily | weekly | monthly | yearly. A repeating reminder
-- moves remind_at forward when it fires; a one-off one sets notified_at.
CREATE TABLE reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    notes TEXT,
    remind_at INTEGER NOT NULL,
    repeat TEXT NOT NULL DEFAULT 'none',
    done INTEGER NOT NULL DEFAULT 0,
    notified_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX reminders_due ON reminders(done, remind_at);

-- In-app notifications, shared by every account of the instance.
CREATE TABLE notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT,
    link TEXT,
    read_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX notifications_unread ON notifications(read_at, created_at);
