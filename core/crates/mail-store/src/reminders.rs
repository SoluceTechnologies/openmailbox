use std::collections::HashSet;

use mail_model::{Error, Result, ThreadReminder};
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

fn replace_reminder(
    transaction: &Transaction,
    email_id: i64,
    remind_at: i64,
    snoozed: bool,
) -> Result<Vec<i64>> {
    let threads = thread_ids_of(transaction, &[email_id])?;
    for thread_id in &threads {
        remove_thread_reminders(transaction, *thread_id)?;
    }
    transaction
        .execute(
            "INSERT INTO reminder (email_id, remind_at, snoozed) VALUES (?1, ?2, ?3)",
            params![email_id, remind_at, snoozed],
        )
        .storage()?;
    refresh_threads(transaction, &threads)?;
    mailboxes_of(transaction, &thread_email_ids(transaction, &threads)?)
}

impl Store {
    pub fn set_reminder(&self, email_id: i64, remind_at: i64) -> Result<Vec<i64>> {
        self.write(|transaction| replace_reminder(transaction, email_id, remind_at, false))
    }

    pub fn snooze_thread(
        &self,
        mailbox_id: i64,
        thread_id: i64,
        until: i64,
    ) -> Result<(i64, Vec<i64>)> {
        self.write(|transaction| {
            let email_id = transaction
                .query_row(
                    "SELECT e.id FROM email e JOIN email_mailbox em ON em.email_id = e.id
                     WHERE em.mailbox_id = ?1 AND e.thread_id = ?2
                     ORDER BY e.received_at DESC, e.id DESC LIMIT 1",
                    params![mailbox_id, thread_id],
                    |row| row.get(0),
                )
                .optional()
                .storage()?
                .ok_or_else(|| Error::InvalidInput("no such thread in the mailbox".into()))?;
            let mailboxes = replace_reminder(transaction, email_id, until, true)?;
            Ok((email_id, mailboxes))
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

    pub fn thread_reminder(&self, mailbox_id: i64, thread_id: i64) -> Result<ThreadReminder> {
        let connection = self.read();
        Ok(connection
            .query_row(
                "SELECT remind_at, reminded, snoozed FROM mailbox_thread WHERE mailbox_id = ?1 AND thread_id = ?2",
                params![mailbox_id, thread_id],
                |row| {
                    Ok(ThreadReminder {
                        remind_at: row.get(0)?,
                        reminded: row.get(1)?,
                        snoozed: row.get(2)?,
                    })
                },
            )
            .optional()
            .storage()?
            .unwrap_or_default())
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
