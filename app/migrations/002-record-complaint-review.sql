-- A record's presenting complaint and its follow-up review date.
ALTER TABLE records ADD COLUMN complaint TEXT;
ALTER TABLE records ADD COLUMN review_date TEXT;
