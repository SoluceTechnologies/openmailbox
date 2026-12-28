import { MailboxRole } from '@openmailbox/mail-core';

import { availableThreadActions, swipeAction, type ThreadActionContext } from '@/features/threads/threadActions';

const EVERY_FOLDER = new Set([MailboxRole.Inbox, MailboxRole.Archive, MailboxRole.Junk, MailboxRole.Trash, MailboxRole.Sent]);

function actions(overrides: Partial<ThreadActionContext>) {
  return availableThreadActions({ role: MailboxRole.Inbox, accountRoles: EVERY_FOLDER, flagged: false, unread: true, ...overrides });
}

describe('thread actions', () => {
  it('offers the full set in the inbox', () => {
    expect(actions({})).toEqual(['reply', 'replyAll', 'forward', 'print', 'remind', 'snooze', 'delete', 'flag', 'markRead', 'move', 'archive', 'junk', 'categorize']);
  });

  it('offers to remove a reminder instead of setting another one', () => {
    expect(actions({ reminder: true })).toContain('removeReminder');
    expect(actions({ reminder: true })).not.toContain('remind');
  });

  it('offers only to end the snooze of a snoozed thread', () => {
    const offered = actions({ snoozed: true, reminder: true });
    expect(offered).toContain('unsnooze');
    expect(offered).not.toContain('snooze');
    expect(offered).not.toContain('removeReminder');
  });

  it('snoozes by swipe only where the thread can leave the inbox', () => {
    const thread = { unreadCount: 0, isFlagged: false, reminded: false, snoozed: false };
    expect(swipeAction('snooze', thread, true, true)).toBe('snooze');
    expect(swipeAction('snooze', thread, true, false)).toBe('remind');
    expect(swipeAction('snooze', { ...thread, snoozed: true, remindAt: 1_000 }, true, false)).toBe('unsnooze');
  });

  it('turns the remind swipe into removing the reminder of a reminded thread', () => {
    const thread = { unreadCount: 0, isFlagged: false, reminded: false, snoozed: false };
    expect(swipeAction('remind', thread, true)).toBe('remind');
    expect(swipeAction('remind', { ...thread, remindAt: 1_000 }, true)).toBe('removeReminder');
    expect(swipeAction('remind', { ...thread, reminded: true }, true)).toBe('removeReminder');
  });

  it('prints from every folder', () => {
    for (const role of [MailboxRole.Junk, MailboxRole.Trash, MailboxRole.Sent, MailboxRole.Archive]) {
      expect(actions({ role })).toContain('print');
    }
  });

  it('sorts senders into categories from the inbox only', () => {
    for (const role of [MailboxRole.Archive, MailboxRole.Junk, MailboxRole.Trash, MailboxRole.Sent]) {
      expect(actions({ role })).not.toContain('categorize');
    }
  });

  it('follows the flag and read state', () => {
    expect(actions({ flagged: true, unread: false })).toEqual(expect.arrayContaining(['unflag', 'markUnread']));
    expect(actions({ flagged: true, unread: false })).not.toEqual(expect.arrayContaining(['flag']));
  });

  it('brings mail back to the inbox from the trash and the archive', () => {
    for (const role of [MailboxRole.Trash, MailboxRole.Archive, MailboxRole.All]) {
      expect(actions({ role })).toContain('moveToInbox');
      expect(actions({ role })).not.toContain('archive');
    }
  });

  it('says not junk in the junk folder', () => {
    expect(actions({ role: MailboxRole.Junk })).toContain('notJunk');
    expect(actions({ role: MailboxRole.Junk })).not.toContain('junk');
    expect(actions({ role: MailboxRole.Junk })).not.toContain('moveToInbox');
  });

  it('leaves out what the account has no folder for', () => {
    const inboxOnly = new Set([MailboxRole.Inbox]);
    expect(actions({ accountRoles: inboxOnly })).not.toContain('archive');
    expect(actions({ accountRoles: inboxOnly })).not.toContain('junk');
    expect(actions({ accountRoles: new Set([MailboxRole.Inbox, MailboxRole.All]) })).toContain('archive');
  });

  it('does not offer junk for sent mail and drafts', () => {
    expect(actions({ role: MailboxRole.Sent })).not.toContain('junk');
    expect(actions({ role: MailboxRole.Drafts })).not.toContain('junk');
  });
});
