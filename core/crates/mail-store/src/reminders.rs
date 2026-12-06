use std::collections::HashSet;

use mail_model::Result;
use rusqlite::{OptionalExtension, Transaction, params};

use crate::emails::{mailboxes_of, thread_ids_of};
use crate::threads::refresh_threads;
use crate::{StorageResult, Store};

fn thread_email_ids(transaction: &Transaction, thread_ids: &HashSet<i64>) -> Result<Vec<i64>> {
    let mut statement = transaction
        .prepare_cached("SELECT id FROM email WHERE thread_id = ?1")
        .storage()?;
    let mut email_ids = Vec::new();
    for thread_id in thread_ids {
        email_ids.extend(
            statement
                .query_map([thread_id], |row| row.get::<_, i64>(0))
                .storage()?
                .collect::<rusqlite::Result<Vec<_>>>()
                .storage()?,
        );
    }
    Ok(email_ids)
}

fn remove_thread_reminders(transaction: &Transaction, thread_id: i64) -> Result<Vec<i64>> {
    transaction
        .prepare_cached(
            "DELETE FROM reminder WHERE email_id IN (SELECT id FROM email WHERE thread_id = ?1)
             RETURNING email_id",
        )
        .storage()?
        .query_map([thread_id], |row| row.get(0))
        .storage()?
        .collect::<rusqlite::Result<_>>()
        .storage()
}

impl Store {
    pub fn set_reminder(&self, email_id: i64, remind_at: i64) -> Result<Vec<i64>> {
        self.write(|transaction| {
            let threads = thread_ids_of(transaction, &[email_id])?;
            for thread_id in &threads {
                remove_thread_reminders(transaction, *thread_id)?;
            }
            transaction
                .execute(
                    "INSERT INTO reminder (email_id, remind_at) VALUES (?1, ?2)",
                    params![email_id, remind_at],
                )
                .storage()?;
            refresh_threads(transaction, &threads)?;
            mailboxes_of(transaction, &thread_email_ids(transaction, &threads)?)
        })
    }

    pub fn clear_thread_reminders(&self, thread_id: i64) -> Result<(Vec<i64>, Vec<i64>)> {
        self.write(|transaction| {
            let email_ids = remove_thread_reminders(transaction, thread_id)?;
            let threads = HashSet::from([thread_id]);
            refresh_threads(transaction, &threads)?;
            Ok((
                email_ids,
                mailboxes_of(transaction, &thread_email_ids(transaction, &threads)?)?,
            ))
        })
    }

    pub fn surface_due_reminders(&self, now: i64) -> Result<(Vec<i64>, Vec<i64>)> {
        self.write(|transaction| {
            let email_ids: Vec<i64> = transaction
                .prepare_cached(
                    "UPDATE reminder SET surfaced_at = ?1 WHERE surfaced_at IS NULL AND remind_at <= ?1
                     RETURNING email_id",
                )
                .storage()?
                .query_map([now], |row| row.get(0))
                .storage()?
                .collect::<rusqlite::Result<_>>()
                .storage()?;
            if email_ids.is_empty() {
                return Ok((email_ids, Vec::new()));
            }
            let threads = thread_ids_of(transaction, &email_ids)?;
            refresh_threads(transaction, &threads)?;
            let mailboxes = mailboxes_of(transaction, &thread_email_ids(transaction, &threads)?)?;
            Ok((email_ids, mailboxes))
        })
    }

    pub fn thread_reminder(&self, mailbox_id: i64, thread_id: i64) -> Result<(Option<i64>, bool)> {
        let connection = self.read();
        Ok(connection
            .query_row(
                "SELECT remind_at, reminded FROM mailbox_thread WHERE mailbox_id = ?1 AND thread_id = ?2",
                params![mailbox_id, thread_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .storage()?
            .unwrap_or((None, false)))
    }

    pub fn pending_reminders(&self) -> Result<Vec<i64>> {
        let connection = self.read();
        let mut statement = connection
            .prepare_cached("SELECT email_id FROM reminder WHERE surfaced_at IS NULL")
            .storage()?;
        statement
            .query_map([], |row| row.get(0))
            .storage()?
            .collect::<rusqlite::Result<_>>()
            .storage()
    }
}

#[cfg(test)]
#[path = "../../../tests/mail_store/reminders.rs"]
mod tests;
