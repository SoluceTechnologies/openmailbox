CREATE TABLE reminder (
  email_id    INTEGER PRIMARY KEY REFERENCES email(id) ON DELETE CASCADE,
  remind_at   INTEGER NOT NULL,
  surfaced_at INTEGER
);

CREATE INDEX reminder_pending ON reminder(surfaced_at, remind_at);

ALTER TABLE mailbox_thread ADD COLUMN remind_at INTEGER;
ALTER TABLE mailbox_thread ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0;
