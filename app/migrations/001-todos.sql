-- The example feature (groot's todos table). Replace it with your own
-- tables; never edit a migration that has shipped: add the next number.
-- Timestamps are Unix milliseconds, as in groot's tables.
CREATE TABLE todos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0,
    completed_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
