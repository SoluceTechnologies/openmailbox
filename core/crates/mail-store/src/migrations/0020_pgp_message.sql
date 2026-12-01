-- Signed and encrypted messages as received, so that checking and decrypting them needs no download.
-- Encrypted ones are kept encrypted.
CREATE TABLE pgp_message (
  email_id INTEGER PRIMARY KEY REFERENCES email(id) ON DELETE CASCADE,
  raw      BLOB NOT NULL
);
