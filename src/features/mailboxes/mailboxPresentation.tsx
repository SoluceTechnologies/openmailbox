import { Archive, File, Folder, Inbox, Mails, Send, ShieldAlert, Star, Trash2, type LucideIcon } from 'lucide-react-native';
import { MailboxRole, type Mailbox } from '@openmailbox/mail-core';
import type { TFunction } from 'i18next';

const ROLE_ICONS: Record<MailboxRole, LucideIcon> = {
  [MailboxRole.Inbox]: Inbox,
  [MailboxRole.Sent]: Send,
  [MailboxRole.Drafts]: File,
  [MailboxRole.Trash]: Trash2,
  [MailboxRole.Junk]: ShieldAlert,
  [MailboxRole.Archive]: Archive,
  [MailboxRole.All]: Mails,
  [MailboxRole.Flagged]: Star,
};

const ROLE_LABELS: Record<MailboxRole, string> = {
  [MailboxRole.Inbox]: 'mailboxes.roles.inbox',
  [MailboxRole.Sent]: 'mailboxes.roles.sent',
  [MailboxRole.Drafts]: 'mailboxes.roles.drafts',
  [MailboxRole.Trash]: 'mailboxes.roles.trash',
  [MailboxRole.Junk]: 'mailboxes.roles.junk',
  [MailboxRole.Archive]: 'mailboxes.roles.archive',
  [MailboxRole.All]: 'mailboxes.roles.all',
  [MailboxRole.Flagged]: 'mailboxes.roles.flagged',
};

export function mailboxIcon(mailbox: Mailbox): LucideIcon {
  return mailbox.role === undefined ? Folder : ROLE_ICONS[mailbox.role];
}

export function mailboxName(mailbox: Mailbox, t: TFunction): string {
  return mailbox.role === undefined ? mailbox.name : t(ROLE_LABELS[mailbox.role]);
}

export interface FolderRow {
  mailbox: Mailbox;
  parent: boolean;
}

export function visibleFolders(mailboxes: Mailbox[], collapsedIds: string[]): FolderRow[] {
  const byId = new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox]));
  const parentIds = new Set(mailboxes.flatMap((mailbox) => (mailbox.parentId ? [mailbox.parentId] : [])));
  const children = new Map<string, Mailbox[]>();
  for (const mailbox of mailboxes) {
    if (!mailbox.parentId) continue;
    const siblings = children.get(mailbox.parentId) ?? [];
    siblings.push(mailbox);
    children.set(mailbox.parentId, siblings);
  }
  const folded = (mailbox: Mailbox): boolean => {
    const parent = mailbox.parentId ? byId.get(mailbox.parentId) : undefined;
    return parent !== undefined && (collapsedIds.includes(parent.id) || folded(parent));
  };
  // The store sorts folders by role, which can place a folder's subfolders far away from it
  // (an archive's years after the trash). Re-walk the tree so each folder is directly
  // followed by its visible subtree. The walk starts at the folders whose parent is not in
  // the list, in the store's order; the rest are emitted from their parent's walk.
  const emitted = new Set<string>();
  const rows: FolderRow[] = [];
  const emit = (mailbox: Mailbox): void => {
    emitted.add(mailbox.id);
    rows.push({ mailbox, parent: parentIds.has(mailbox.id) });
    for (const child of children.get(mailbox.id) ?? []) {
      if (!emitted.has(child.id) && !folded(child)) emit(child);
    }
  };
  for (const mailbox of mailboxes) {
    const parentInList = mailbox.parentId !== undefined && byId.has(mailbox.parentId);
    if (!emitted.has(mailbox.id) && !folded(mailbox) && !parentInList) emit(mailbox);
  }
  return rows;
}

export function isInAllInboxes(mailbox: Mailbox): boolean {
  return mailbox.role === MailboxRole.Inbox || mailbox.inUnified;
}

export function canShowInAllInboxes(mailbox: Mailbox): boolean {
  return mailbox.role === undefined && mailbox.selectable;
}

export function mailboxBadge(mailbox: Mailbox): number {
  if (mailbox.role === MailboxRole.Drafts) return mailbox.totalCount;
  if (mailbox.role === MailboxRole.Sent || mailbox.role === MailboxRole.Trash || mailbox.role === MailboxRole.All) return 0;
  return mailbox.unreadCount;
}
