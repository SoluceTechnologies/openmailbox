import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { router } from 'expo-router';
import { Destination, Keyword, MailboxRole } from '@openmailbox/mail-core';

import { MailPush } from '../../modules/mail-push';
import {
  handleNotificationResponse,
  NOTIFICATION_ACTION_TASK,
  onNotificationOpen,
  registerNotificationCategories,
  runNotificationAction,
} from '@/services/notificationActions';
import { useSettingsStore } from '@/stores/settingsStore';
import { categoryIdFor, notificationActions } from '@/services/notifications';
import i18n from '@/utils/i18n';

import { core, makeMailbox } from '../helpers/fixtures';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));

const data = { accountId: 'account-1', mailboxId: 'mailbox-inbox', threadId: 'thread-1', emailId: '1' };

const actionTask = (TaskManager.defineTask as jest.Mock).mock.calls.find(([name]) => name === NOTIFICATION_ACTION_TASK)[1];

const response = (actionIdentifier: string, identifier = 'mail-1') => ({
  actionIdentifier,
  notification: { request: { identifier, content: { data } } },
});

describe('notification actions', () => {
  beforeAll(() => i18n.changeLanguage('en'));
  beforeEach(() => jest.clearAllMocks());

  it('resolves the swipe settings into notification actions', () => {
    const all = new Set([MailboxRole.Inbox, MailboxRole.Archive, MailboxRole.Trash]);
    expect(notificationActions('archive', 'read', all)).toEqual(['archive', 'markRead', 'reply']);
    expect(notificationActions('archive', 'read', new Set([MailboxRole.Inbox, MailboxRole.Trash]))).toEqual(['delete', 'markRead', 'reply']);
    expect(notificationActions('delete', 'archive', new Set([MailboxRole.Inbox]))).toEqual(['reply']);
    expect(notificationActions('move', 'none', all)).toEqual(['reply']);
    expect(notificationActions('read', 'read', all)).toEqual(['markRead', 'reply']);
    expect(notificationActions('flag', 'delete', all)).toEqual(['flag', 'delete', 'reply']);
    expect(categoryIdFor(['archive', 'markRead', 'reply'])).toBe('mail:archive+markRead+reply');
  });

  it('archives the thread right away and clears its notification', async () => {
    await runNotificationAction('archive', data);
    expect(core.moveThread).toHaveBeenCalledWith('mailbox-inbox', 'thread-1', expect.any(Destination.Archive), 0);
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith('mail-1');
  });

  it('marks the thread read', async () => {
    await runNotificationAction('markRead', data);
    expect(core.setThreadKeywords).toHaveBeenCalledWith('mailbox-inbox', 'thread-1', [Keyword.Seen], []);
  });

  it('keeps a reply for the screen until the app can show it', async () => {
    await handleNotificationResponse(response('reply', 'mail-6'));
    const opener = jest.fn();
    const stop = onNotificationOpen(opener);
    expect(opener).toHaveBeenCalledWith({
      pathname: '/compose',
      params: { mode: 'reply', emailId: '1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' },
    });
    stop();
  });

  it('opens the thread of a tapped notification right away once the app is up', async () => {
    const opener = jest.fn();
    const stop = onNotificationOpen(opener);
    await handleNotificationResponse(response(Notifications.DEFAULT_ACTION_IDENTIFIER, 'mail-5'));
    expect(opener).toHaveBeenCalledWith({
      pathname: '/thread/[threadId]',
      params: { threadId: 'thread-1', mailboxId: 'mailbox-inbox', emailId: '1' },
    });
    stop();
  });

  it('runs a button once even when it is reported twice', async () => {
    await handleNotificationResponse(response('markRead', 'mail-7'));
    await handleNotificationResponse(response('markRead', 'mail-7'));
    expect(core.setThreadKeywords).toHaveBeenCalledTimes(1);
  });

  it('restarts instant delivery after a button ran while the app was closed on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    useSettingsStore.setState({ pushEnabled: true, notificationsEnabled: true });
    await actionTask({ data: response('markRead', 'mail-9') });
    expect(core.setThreadKeywords).toHaveBeenCalled();
    expect(MailPush!.kick).toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('registers one category per action set with translated buttons', async () => {
    const mailboxes = [
      makeMailbox(),
      makeMailbox({ id: 'archive', role: MailboxRole.Archive }),
      makeMailbox({ id: 'trash', role: MailboxRole.Trash }),
      makeMailbox({ id: 'other-inbox', accountId: 'account-2' }),
    ];
    await registerNotificationCategories(mailboxes, 'archive', 'read');
    expect(Notifications.setNotificationCategoryAsync).toHaveBeenCalledWith('mail:archive+markRead+reply', [
      { identifier: 'archive', buttonTitle: i18n.t('threads.archive'), options: { opensAppToForeground: false } },
      { identifier: 'markRead', buttonTitle: i18n.t('threads.markRead'), options: { opensAppToForeground: false } },
      { identifier: 'reply', buttonTitle: i18n.t('compose.reply'), options: { opensAppToForeground: true } },
    ]);
    expect(Notifications.setNotificationCategoryAsync).toHaveBeenCalledWith('mail:markRead+reply', expect.any(Array));
    await i18n.changeLanguage('fr');
    await registerNotificationCategories(mailboxes, 'archive', 'read');
    expect(Notifications.setNotificationCategoryAsync).toHaveBeenLastCalledWith(
      'mail:markRead+reply',
      expect.arrayContaining([expect.objectContaining({ buttonTitle: i18n.t('compose.reply') })]),
    );
    await i18n.changeLanguage('en');
  });
});
