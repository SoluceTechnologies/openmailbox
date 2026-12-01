ALTER TABLE email_body ADD COLUMN pgp_signed INTEGER NOT NULL DEFAULT 0;
DELETE FROM email_body WHERE attachments_json LIKE '%application/pgp-signature%';
UPDATE email SET body_state = 0 WHERE body_state = 2 AND id NOT IN (SELECT email_id FROM email_body);
