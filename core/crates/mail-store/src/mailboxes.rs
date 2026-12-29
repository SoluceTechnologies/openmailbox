use std::collections::HashMap;

use mail_model::{Error, Mailbox, MailboxRole, RemoteMailbox, Result, now_millis};
use rusqlite::{OptionalExtension, Row, params};

use crate::{StorageResult, Store};

const MAILBOX_COLUMNS: &str = "m.id, m.account_id, m.remote_name, m.name, m.depth, m.role, m.selectable, m.total_count, m.unread_count, m.in_unified, \
     (SELECT p.id FROM mailbox p WHERE p.account_id = m.account_id AND p.depth + 1 = m.depth \
        AND length(m.remote_name) > length(p.remote_name) + 1 \
        AND substr(m.remote_name, 1, length(p.remote_name)) = p.remote_name \
        AND substr(m.remote_name, length(p.remote_name) + 1, 1) NOT GLOB '[A-Za-z0-9]' \
      ORDER BY length(p.remote_name) DESC LIMIT 1)";

const ROLE_ORDER: &str = "CASE m.role WHEN 'inbox' THEN 0 WHEN 'drafts' THEN 1 WHEN 'sent' THEN 2 \
     WHEN 'archive' THEN 3 WHEN 'junk' THEN 4 WHEN 'trash' THEN 5 ELSE 6 END";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MailboxSyncState {
    pub uidvalidity: Option<u32>,
    pub uidnext: Option<u32>,
    pub highest_modseq: Option<u64>,
    pub sync_since: Option<i64>,
    pub synced_at: Option<i64>,
}

fn mailbox_from_row(row: &Row) -> rusqlite::Result<Mailbox> {
    Ok(Mailbox {
        id: row.get(0)?,
        account_id: row.get(1)?,
        remote_name: row.get(2)?,
        name: row.get(3)?,
        depth: row.get(4)?,
        parent_id: row.get(10)?,
        role: row
            .get::<_, Option<String>>(5)?
            .as_deref()
            .and_then(MailboxRole::parse),
        selectable: row.get(6)?,
        total_count: row.get(7)?,
        unread_count: row.get(8)?,
        in_unified: row.get(9)?,
    })
}

fn in_tree_order(mailboxes: Vec<Mailbox>) -> Vec<Mailbox> {
    let position_of_id: HashMap<i64, usize> = mailboxes
        .iter()
        .enumerate()
        .map(|(position, mailbox)| (mailbox.id, position))
        .collect();
    let mut children = vec![Vec::new(); mailboxes.len()];
    let mut roots = Vec::new();
    for (position, mailbox) in mailboxes.iter().enumerate() {
        match mailbox
            .parent_id
            .and_then(|parent| position_of_id.get(&parent))
        {
            Some(&parent_position) if parent_position != position => {
                children[parent_position].push(position)
            }
            _ => roots.push(position),
        }
    }
    let mut visited = vec![false; mailboxes.len()];
    let mut order = Vec::with_capacity(mailboxes.len());
    let mut stack = Vec::new();
    let leftovers: Vec<usize> = (0..mailboxes.len()).collect();
    for start in roots.into_iter().chain(leftovers) {
        stack.push(start);
        while let Some(position) = stack.pop() {
            if std::mem::replace(&mut visited[position], true) {
                continue;
            }
            order.push(position);
            stack.extend(children[position].iter().rev());
        }
    }
    let mut slots: Vec<Option<Mailbox>> = mailboxes.into_iter().map(Some).collect();
    order
        .into_iter()
        .filter_map(|position| slots[position].take())
        .collect()
}

impl Store {
    pub fn replace_mailboxes(
        &self,
        account_id: &str,
        remote_mailboxes: &[RemoteMailbox],
    ) -> Result<()> {
        if !remote_mailboxes
            .iter()
            .any(|mailbox| mailbox.role == Some(MailboxRole::Inbox))
        {
            return Err(Error::Server("the server listed no INBOX".into()));
        }
        self.write(|transaction| {
            transaction
                .execute("CREATE TEMP TABLE IF NOT EXISTS seen_mailbox (remote_name TEXT PRIMARY KEY)", [])
                .storage()?;
            transaction.execute("DELETE FROM temp.seen_mailbox", []).storage()?;
            let mut upsert = transaction
                .prepare_cached(
                    "INSERT INTO mailbox (account_id, remote_name, name, depth, role, selectable)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT (account_id, remote_name) DO UPDATE SET
                       name = excluded.name, depth = excluded.depth,
                       role = excluded.role, selectable = excluded.selectable,
                       in_unified = CASE WHEN excluded.role IS NULL AND excluded.selectable
                         THEN mailbox.in_unified ELSE 0 END",
                )
                .storage()?;
            let mut remember = transaction
                .prepare_cached("INSERT OR IGNORE INTO temp.seen_mailbox (remote_name) VALUES (?1)")
                .storage()?;
            for mailbox in remote_mailboxes {
                upsert
                    .execute(params![
                        account_id,
                        mailbox.remote_name,
                        mailbox.name,
                        mailbox.depth,
                        mailbox.role.map(MailboxRole::as_str),
                        mailbox.selectable,
                    ])
                    .storage()?;
                remember.execute([&mailbox.remote_name]).storage()?;
            }
            transaction
                .execute(
                    "UPDATE mailbox_thread SET unified = 0
                     WHERE account_id = ?1 AND unified = 1 AND mailbox_id IN (
                       SELECT id FROM mailbox
                       WHERE account_id = ?1 AND role IS NOT 'inbox' AND in_unified = 0)",
                    [account_id],
                )
                .storage()?;
            transaction
                .execute(
                    "DELETE FROM mailbox WHERE account_id = ?1
                       AND remote_name NOT IN (SELECT remote_name FROM temp.seen_mailbox)",
                    [account_id],
                )
                .storage()?;
            transaction.execute("DELETE FROM email WHERE account_id = ?1 AND id NOT IN (SELECT email_id FROM email_mailbox)", [account_id]).storage()?;
            Ok(())
        })
    }

    pub fn list_mailboxes(&self, account_id: Option<&str>) -> Result<Vec<Mailbox>> {
        let connection = self.read();
        let mut statement = connection
            .prepare_cached(&format!(
                "SELECT {MAILBOX_COLUMNS} FROM mailbox m JOIN account a ON a.id = m.account_id
                 WHERE ?1 IS NULL OR m.account_id = ?1
                 ORDER BY a.created_at, {ROLE_ORDER}, m.remote_name"
            ))
            .storage()?;
        let mailboxes: Vec<Mailbox> = statement
            .query_map([account_id], mailbox_from_row)
            .storage()?
            .collect::<rusqlite::Result<_>>()
            .storage()?;
        Ok(in_tree_order(mailboxes))
    }

    pub fn mailbox(&self, mailbox_id: i64) -> Result<Mailbox> {
        let connection = self.read();
        connection
            .query_row(
                &format!("SELECT {MAILBOX_COLUMNS} FROM mailbox m WHERE m.id = ?1"),
                [mailbox_id],
                mailbox_from_row,
            )
            .optional()
            .storage()?
            .ok_or(Error::NotFound)
    }

    pub fn mailbox_by_role(&self, account_id: &str, role: MailboxRole) -> Result<Option<Mailbox>> {
        let connection = self.read();
        connection
            .query_row(
                &format!("SELECT {MAILBOX_COLUMNS} FROM mailbox m WHERE m.account_id = ?1 AND m.role = ?2 LIMIT 1"),
                params![account_id, role.as_str()],
                mailbox_from_row,
            )
            .optional()
            .storage()
    }

    pub fn mailbox_sync_state(&self, mailbox_id: i64) -> Result<MailboxSyncState> {
        let connection = self.read();
        connection
            .query_row(
                "SELECT uidvalidity, uidnext, highest_modseq, sync_since, synced_at FROM mailbox WHERE id = ?1",
                [mailbox_id],
                |row| {
                    Ok(MailboxSyncState {
                        uidvalidity: row.get(0)?,
                        uidnext: row.get(1)?,
                        highest_modseq: row.get::<_, Option<i64>>(2)?.map(|value| value as u64),
                        sync_since: row.get(3)?,
                        synced_at: row.get(4)?,
                    })
                },
            )
            .optional()
            .storage()?
            .ok_or(Error::NotFound)
    }

    pub fn save_mailbox_sync_state(&self, mailbox_id: i64, state: &MailboxSyncState) -> Result<()> {
        self.write(|transaction| {
            transaction
                .execute(
                    "UPDATE mailbox SET uidvalidity = ?2, uidnext = ?3, highest_modseq = ?4,
                       sync_since = ?5, synced_at = ?6 WHERE id = ?1",
                    params![
                        mailbox_id,
                        state.uidvalidity,
                        state.uidnext,
                        state.highest_modseq.map(|value| value as i64),
                        state.sync_since,
                        state.synced_at,
                    ],
                )
                .storage()?;
            Ok(())
        })
    }

    pub fn set_mailbox_in_unified(&self, mailbox_id: i64, in_unified: bool) -> Result<()> {
        self.write(|transaction| {
            let (role, selectable): (Option<String>, bool) = transaction
                .query_row(
                    "SELECT role, selectable FROM mailbox WHERE id = ?1",
                    [mailbox_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .storage()?
                .ok_or(Error::NotFound)?;
            if role.is_some() || !selectable {
                return Err(Error::InvalidInput(
                    "only a custom folder can be shown in All Inboxes".into(),
                ));
            }
            if in_unified {
                transaction
                    .execute(
                        "UPDATE mailbox SET notified_until = ?2,
                           notified_email_id = coalesce((SELECT max(id) FROM email), 0)
                         WHERE id = ?1 AND in_unified = 0",
                        params![mailbox_id, now_millis()],
                    )
                    .storage()?;
            }
            transaction
                .execute(
                    "UPDATE mailbox SET in_unified = ?2 WHERE id = ?1",
                    params![mailbox_id, in_unified],
                )
                .storage()?;
            transaction
                .execute(
                    "UPDATE mailbox_thread SET unified = ?2 WHERE mailbox_id = ?1",
                    params![mailbox_id, in_unified],
                )
                .storage()?;
            Ok(())
        })
    }

    pub fn set_mailbox_counts(
        &self,
        mailbox_id: i64,
        total_count: u32,
        unread_count: u32,
        known_unread_count: u32,
    ) -> Result<bool> {
        self.write(|transaction| {
            let changed = transaction
                .execute(
                    "UPDATE mailbox SET total_count = ?2, unread_count = ?3
                     WHERE id = ?1 AND unread_count = ?4 AND (total_count != ?2 OR unread_count != ?3)",
                    params![mailbox_id, total_count, unread_count, known_unread_count],
                )
                .storage()?;
            Ok(changed > 0)
        })
    }
}

#[cfg(test)]
#[path = "../../../tests/mail_store/mailboxes.rs"]
mod tests;
