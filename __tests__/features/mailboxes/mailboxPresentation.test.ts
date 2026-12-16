import { Folder, Inbox, Send } from 'lucide-react-native';
import { MailboxRole } from '@openmailbox/mail-core';

import { mailboxBadge, mailboxIcon, mailboxName, visibleFolders } from '@/features/mailboxes/mailboxPresentation';
import i18n from '@/utils/i18n';

import { makeMailbox } from '../../helpers/fixtures';

describe('mailbox presentation', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  it('names special folders by role and others by their own name', () => {
    expect(mailboxName(makeMailbox({ name: 'INBOX' }), i18n.t)).toBe('Inbox');
    expect(mailboxName(makeMailbox({ name: 'Envoyés', role: MailboxRole.Sent }), i18n.t)).toBe('Sent');
    expect(mailboxName(makeMailbox({ name: 'Clients', role: undefined }), i18n.t)).toBe('Clients');
  });

  it('gives each role its icon and plain folders a folder icon', () => {
    expect(mailboxIcon(makeMailbox())).toBe(Inbox);
    expect(mailboxIcon(makeMailbox({ role: MailboxRole.Sent }))).toBe(Send);
    expect(mailboxIcon(makeMailbox({ role: undefined }))).toBe(Folder);
  });

  it('counts unread mail, all drafts, and nothing for sent or deleted mail', () => {
    expect(mailboxBadge(makeMailbox({ unreadCount: 4 }))).toBe(4);
    expect(mailboxBadge(makeMailbox({ role: MailboxRole.Drafts, totalCount: 2, unreadCount: 0 }))).toBe(2);
    expect(mailboxBadge(makeMailbox({ role: MailboxRole.Sent, unreadCount: 7 }))).toBe(0);
    expect(mailboxBadge(makeMailbox({ role: MailboxRole.Trash, unreadCount: 7 }))).toBe(0);
  });

  it('hides the subfolders of a collapsed folder at any depth, wherever the list puts them', () => {
    const folders = [
      makeMailbox({ id: 'inbox' }),
      makeMailbox({ id: 'sent', role: MailboxRole.Sent, depth: 1, parentId: 'inbox' }),
      makeMailbox({ id: 'junk', role: MailboxRole.Junk, depth: 2, parentId: 'spam' }),
      makeMailbox({ id: 'projects', role: undefined, depth: 0 }),
      makeMailbox({ id: '2025', role: undefined, depth: 1, parentId: 'projects' }),
      makeMailbox({ id: 'q1', role: undefined, depth: 2, parentId: '2025' }),
      makeMailbox({ id: 'spam', role: undefined, depth: 1, parentId: 'inbox' }),
    ];
    const rows = (collapsedIds: string[]) => visibleFolders(folders, collapsedIds).map(({ mailbox, parent }) => `${mailbox.id}${parent ? '+' : ''}`);
    expect(rows([])).toEqual(['inbox+', 'sent', 'spam+', 'junk', 'projects+', '2025+', 'q1']);
    expect(rows(['sent', 'spam'])).toEqual(['inbox+', 'sent', 'spam+', 'projects+', '2025+', 'q1']);
    expect(rows(['projects'])).toEqual(['inbox+', 'sent', 'spam+', 'junk', 'projects+']);
    expect(rows(['inbox'])).toEqual(['inbox+', 'projects+', '2025+', 'q1']);
  });

  it("keeps a parent's subfolders together directly below it, even when the store sorts by role", () => {
    // The store sorts special folders by role and lists plain folders last,
    // so the archive's yearly subfolders arrive after the junk and trash folders.
    const folders = [
      makeMailbox({ id: 'inbox' }),
      makeMailbox({ id: 'drafts', role: MailboxRole.Drafts }),
      makeMailbox({ id: 'sent', role: MailboxRole.Sent }),
      makeMailbox({ id: 'archive', role: MailboxRole.Archive }),
      makeMailbox({ id: 'junk', role: MailboxRole.Junk }),
      makeMailbox({ id: 'trash', role: MailboxRole.Trash }),
      makeMailbox({ id: '2024', role: undefined, depth: 1, parentId: 'archive' }),
      makeMailbox({ id: '2025', role: undefined, depth: 1, parentId: 'archive' }),
      makeMailbox({ id: '2026', role: undefined, depth: 1, parentId: 'archive' }),
    ];
    const rows = (collapsedIds: string[]) => visibleFolders(folders, collapsedIds).map(({ mailbox, parent }) => `${mailbox.id}${parent ? '+' : ''}`);
    expect(rows([])).toEqual(['inbox', 'drafts', 'sent', 'archive+', '2024', '2025', '2026', 'junk', 'trash']);
    expect(rows(['archive'])).toEqual(['inbox', 'drafts', 'sent', 'archive+', 'junk', 'trash']);
  });

  it('starts the walk at the root folders when a role-bearing subfolder sorts before its plain parent', () => {
    // The role sort can list "Projects.Spam" (junk) before its plain parent "Projects".
    const folders = [
      makeMailbox({ id: 'inbox' }),
      makeMailbox({ id: 'projects-spam', name: 'Spam', role: MailboxRole.Junk, depth: 1, parentId: 'projects' }),
      makeMailbox({ id: 'trash', role: MailboxRole.Trash }),
      makeMailbox({ id: 'projects', role: undefined, depth: 0 }),
    ];
    const rows = visibleFolders(folders, []).map(({ mailbox, parent }) => `${mailbox.id}${parent ? '+' : ''}`);
    expect(rows).toEqual(['inbox', 'trash', 'projects+', 'projects-spam']);
  });
});
