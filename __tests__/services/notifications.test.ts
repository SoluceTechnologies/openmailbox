import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { Category, MailboxRole } from '@openmailbox/mail-core';

import { NotificationSound } from '../../modules/notification-sound';
import { dismissReadNotifications, ensureNewMailChannel, inboxUnreadCount, notificationRoute, notifyNewMessages, updateBadge } from '@/services/notifications';
import i18n from '@/utils/i18n';

import { core, makeEmail, makeMailbox, makeNewMessage } from '../helpers/fixtures';

const message = (id: string, overrides = {}, category = Category.Primary) =>
  makeNewMessage(makeEmail({ id, threadId: `thread-${id}`, subject: `Sujet ${id}`, preview: `Aperçu ${id}`, ...overrides }), category);

const everyone = {
  silencedAccountIds: [],
  notificationCategories: {},
  categoriesEnabled: true,
  swipeLeft: 'archive' as const,
  swipeRight: 'read' as const,
};

const posted = () => (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls.map(([request]) => request.identifier);

describe('notifications', () => {
  beforeAll(() => i18n.changeLanguage('en'));
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it('posts one notification per new unread message of the accounts that want them', async () => {
    await notifyNewMessages(
      [message('1'), message('2', { isSeen: true }), message('3', { accountId: 'account-2' })],
      { ...everyone, silencedAccountIds: ['account-2'] },
    );
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith({
      identifier: 'mail-1',
      content: {
        title: 'Claire Dubois',
        subtitle: 'Sujet 1',
        body: 'Aperçu 1',
        sound: true,
        categoryIdentifier: 'mail:markRead+reply',
        data: { accountId: 'account-1', mailboxId: 'mailbox-inbox', threadId: 'thread-1', emailId: '1' },
      },
      trigger: null,
    });
  });

  it('puts the subject on the first line of the text on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await notifyNewMessages([message('1')], everyone);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith({
      identifier: 'mail-1',
      content: {
        title: 'Claire Dubois',
        body: 'Sujet 1\nAperçu 1',
        sound: true,
        categoryIdentifier: 'mail:markRead+reply',
        data: { accountId: 'account-1', mailboxId: 'mailbox-inbox', threadId: 'thread-1', emailId: '1' },
      },
      trigger: { channelId: 'new-mail' },
    });
  });

  it('creates the new mail channel on Android only', async () => {
    await ensureNewMailChannel();
    expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
    jest.replaceProperty(Platform, 'OS', 'android');
    await ensureNewMailChannel();
    expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith('new-mail', {
      name: i18n.t('notifications.channelNewMail'),
      importance: Notifications.AndroidImportance.HIGH,
    });
  });

  it('notifies the categories each account chose while categories are on', async () => {
    await notifyNewMessages(
      [message('1', {}, Category.Updates), message('2', {}, Category.Transactions), message('3', { accountId: 'account-2' }, Category.Updates)],
      { ...everyone, notificationCategories: { 'account-2': [Category.Updates] } },
    );
    expect(posted()).toEqual(['mail-2', 'mail-3']);
  });

  it('notifies every category while categories are off', async () => {
    await notifyNewMessages([message('1', {}, Category.Promotions), message('2', {}, Category.Updates)], { ...everyone, categoriesEnabled: false });
    expect(posted()).toEqual(['mail-1', 'mail-2']);
  });

  it('sums up when more than three messages arrive', async () => {
    await notifyNewMessages(['1', '2', '3', '4'].map((id) => message(id)), everyone);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    const { identifier, content } = (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls[0][0];
    expect(identifier).toBe('mail-summary');
    expect(content.title).toBe(i18n.t('notifications.newMessages', { count: 4 }));
    expect(content.sound).toBe(true);
    expect(content.data).toEqual({});
  });

  it('clears the notifications of mail read or moved out of the inbox since', async () => {
    const presented = (id: string) => ({
      request: { identifier: `mail-${id}`, content: { data: { accountId: 'account-1', mailboxId: 'mailbox-inbox', threadId: `thread-${id}`, emailId: id } } },
    });
    (Notifications.getPresentedNotificationsAsync as jest.Mock).mockResolvedValueOnce([
      presented('1'),
      presented('2'),
      presented('3'),
      { request: { identifier: 'mail-summary', content: { data: {} } } },
    ]);
    core.unreadInboxEmailIds.mockResolvedValueOnce(['1']);
    await dismissReadNotifications();
    expect(core.unreadInboxEmailIds).toHaveBeenCalledWith(['1', '2', '3']);
    expect((Notifications.dismissNotificationAsync as jest.Mock).mock.calls).toEqual([['mail-2'], ['mail-3']]);
  });

  it('opens the thread of a message, or the inboxes for a summary', () => {
    expect(notificationRoute({ threadId: 'thread-1', mailboxId: 'mailbox-inbox' })).toEqual({
      pathname: '/thread/[threadId]',
      params: { threadId: 'thread-1', mailboxId: 'mailbox-inbox' },
    });
    expect(notificationRoute({})).toBe('/mailbox/unified');
  });

  it('badges the icon with the unread mail of every inbox', async () => {
    const mailboxes = [
      makeMailbox({ unreadCount: 3 }),
      makeMailbox({ id: 'other-inbox', accountId: 'account-2', unreadCount: 4 }),
      makeMailbox({ id: 'junk', role: MailboxRole.Junk, unreadCount: 9 }),
    ];
    expect(inboxUnreadCount(mailboxes)).toBe(7);
    await updateBadge(7);
    expect(Notifications.setBadgeCountAsync).toHaveBeenCalledWith(7);
  });

  it('uses a custom sound filename on iOS and silent sound when muted', async () => {
    await notifyNewMessages([message('1')], {
      ...everyone,
      notificationSound: { mode: 'custom', uri: 'custom-123.caf', name: 'Bell' },
    });
    expect(NotificationSound?.ensureSavedSoundAsync).toHaveBeenCalledWith('custom-123.caf');
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({ sound: 'custom-123.caf' }),
        trigger: null,
      }),
    );

    jest.clearAllMocks();
    await notifyNewMessages([message('1')], { ...everyone, notificationSound: { mode: 'silent' } });
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({ sound: false }),
        trigger: null,
      }),
    );
  });

  it('uses the custom channel on Android and creates a silent channel when muted', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await notifyNewMessages([message('1')], {
      ...everyone,
      notificationSound: { mode: 'custom', uri: 'content://media/external/audio/1', name: 'Chime', channelId: 'new-mail-custom-1' },
    });
    expect(NotificationSound?.ensureChannel).toHaveBeenCalledWith(
      'new-mail-custom-1',
      i18n.t('notifications.channelNewMail'),
      'content://media/external/audio/1',
    );
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({ sound: true }),
        trigger: { channelId: 'new-mail-custom-1' },
      }),
    );

    jest.clearAllMocks();
    await notifyNewMessages([message('1')], { ...everyone, notificationSound: { mode: 'silent' } });
    expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith('new-mail-silent', {
      name: i18n.t('notifications.channelNewMail'),
      importance: Notifications.AndroidImportance.HIGH,
      sound: null,
    });
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({ sound: false }),
        trigger: { channelId: 'new-mail-silent' },
      }),
    );
  });
});
