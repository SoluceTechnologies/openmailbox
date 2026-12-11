import { AppState, Platform } from 'react-native';
import { act, waitFor } from '@testing-library/react-native';
import * as BackgroundTask from 'expo-background-task';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';

import { MailPush } from '../../modules/mail-push';
import { NotificationSound } from '../../modules/notification-sound';
import { NotificationBridge } from '@/components/NotificationBridge';
import { queryClient, queryKeys } from '@/core/queryClient';

import { useSettingsStore } from '@/stores/settingsStore';
import i18n from '@/utils/i18n';

import { makeAccount, makeMailbox } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));

describe('NotificationBridge', () => {
  afterEach(() => jest.restoreAllMocks());

  beforeEach(() => {
    jest.clearAllMocks();
    queryClient.setQueryData(queryKeys.mailboxes, [makeMailbox({ unreadCount: 2 }), makeMailbox({ id: 'b', accountId: 'account-2', unreadCount: 1 })]);
    queryClient.setQueryData(queryKeys.accounts, [makeAccount()]);
    useSettingsStore.setState({ notificationsEnabled: true });
  });

  it('asks once for notifications on an install that has accounts but was never asked', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValueOnce({ status: 'undetermined', granted: false });
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1));
  });

  it('does not ask again once the person has answered', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValueOnce({ status: 'denied', granted: false });
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(Notifications.getPermissionsAsync).toHaveBeenCalled());
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('keeps the badge at the unread mail of the inboxes and schedules the background check', async () => {
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(Notifications.setBadgeCountAsync).toHaveBeenCalledWith(3));
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledWith('openmailbox-new-mail', { minimumInterval: 15 });
  });

  it('updates the background check schedule when the interval setting changes', async () => {
    useSettingsStore.setState({ backgroundCheckInterval: 30 });
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledWith('openmailbox-new-mail', { minimumInterval: 30 }));
  });

  it('creates the new mail channel on Android in the app language', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    renderWithProviders(<NotificationBridge />);
    await waitFor(() =>
      expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith('new-mail', expect.objectContaining({ name: i18n.t('notifications.channelNewMail') })),
    );
    await act(() => i18n.changeLanguage('fr'));
    await waitFor(() =>
      expect(Notifications.setNotificationChannelAsync).toHaveBeenLastCalledWith('new-mail', expect.objectContaining({ name: 'Nouveaux e-mails' })),
    );
    await act(() => i18n.changeLanguage('en'));
  });

  it('updates the notification channel when the custom sound changes on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    useSettingsStore.setState({ notificationSound: { mode: 'default' } });
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(NotificationSound?.cleanupChannels).toHaveBeenCalledWith(null));
    act(() =>
      useSettingsStore.setState({
        notificationSound: { mode: 'custom', uri: 'content://media/audio/42', name: 'Ping', channelId: 'new-mail-custom-42' },
      }),
    );
    await waitFor(() =>
      expect(NotificationSound?.ensureChannel).toHaveBeenCalledWith(
        'new-mail-custom-42',
        i18n.t('notifications.channelNewMail'),
        'content://media/audio/42',
      ),
    );
    act(() => useSettingsStore.setState({ notificationSound: { mode: 'default' } }));
  });

  it('clears the summary and the notifications of read mail whenever the app comes to the front', async () => {
    const listen = jest.spyOn(AppState, 'addEventListener');
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith('mail-summary'));
    const changes = listen.mock.calls.filter(([type]) => type === 'change').map(([, handler]) => handler);
    jest.clearAllMocks();
    act(() => changes.forEach((handler) => handler('active')));
    await waitFor(() => expect(Notifications.getPresentedNotificationsAsync).toHaveBeenCalled());
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith('mail-summary');
  });

  it('clears the notifications of mail read in the app when the app goes to the background', async () => {
    const listen = jest.spyOn(AppState, 'addEventListener');
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(listen).toHaveBeenCalled());
    const changes = listen.mock.calls.filter(([type]) => type === 'change').map(([, handler]) => handler);
    jest.clearAllMocks();
    act(() => changes.forEach((handler) => handler('background')));
    await waitFor(() => expect(Notifications.getPresentedNotificationsAsync).toHaveBeenCalled());
    expect(Notifications.dismissNotificationAsync).not.toHaveBeenCalledWith('mail-summary');
  });

  it('starts instant delivery once notifications are allowed in the system settings and the app comes back', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false, status: 'denied' });
    useSettingsStore.setState({ pushEnabled: true });
    const listen = jest.spyOn(AppState, 'addEventListener');
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(MailPush!.stop).toHaveBeenCalled());
    expect(MailPush!.start).not.toHaveBeenCalled();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, status: 'granted' });
    const changes = listen.mock.calls.filter(([type]) => type === 'change').map(([, handler]) => handler);
    act(() => changes.forEach((handler) => handler('active')));
    await waitFor(() => expect(MailPush!.start).toHaveBeenCalled());
  });

  it('runs instant delivery on Android while notifications are on, and stops it once they are off', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, status: 'granted' });
    useSettingsStore.setState({ pushEnabled: true });
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(MailPush!.start).toHaveBeenCalled());
    act(() => useSettingsStore.setState({ notificationsEnabled: false }));
    await waitFor(() => expect(MailPush!.stop).toHaveBeenCalled());
  });

  it('leaves a running push service alone when the app comes back unchanged', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, status: 'granted' });
    useSettingsStore.setState({ pushEnabled: true });
    const listen = jest.spyOn(AppState, 'addEventListener');
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(MailPush!.start).toHaveBeenCalledTimes(1));
    const changes = listen.mock.calls.filter(([type]) => type === 'change').map(([, handler]) => handler);
    act(() => changes.forEach((handler) => handler('active')));
    await waitFor(() => expect(Notifications.getPermissionsAsync).toHaveBeenCalledTimes(3));
    expect(MailPush!.start).toHaveBeenCalledTimes(1);
    expect(MailPush!.stop).not.toHaveBeenCalled();
  });

  it('stops the push service when notifications are refused while the app runs', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, status: 'granted' });
    useSettingsStore.setState({ pushEnabled: true });
    const listen = jest.spyOn(AppState, 'addEventListener');
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(MailPush!.start).toHaveBeenCalledTimes(1));
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false, status: 'denied' });
    const changes = listen.mock.calls.filter(([type]) => type === 'change').map(([, handler]) => handler);
    act(() => changes.forEach((handler) => handler('active')));
    await waitFor(() => expect(MailPush!.stop).toHaveBeenCalled());
  });

  it('registers the notification buttons and their background task', async () => {
    renderWithProviders(<NotificationBridge />);
    await waitFor(() => expect(Notifications.setNotificationCategoryAsync).toHaveBeenCalled());
    expect(Notifications.registerTaskAsync).toHaveBeenCalledWith('openmailbox-notification-action');
  });

  it('opens a reply when the Reply button launched the app', async () => {
    (Notifications.getLastNotificationResponseAsync as jest.Mock).mockResolvedValueOnce({
      actionIdentifier: 'reply',
      notification: {
        request: {
          identifier: 'mail-1',
          content: { data: { accountId: 'account-1', mailboxId: 'mailbox-inbox', threadId: 'thread-1', emailId: '1' } },
        },
      },
    });
    renderWithProviders(<NotificationBridge />);
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith({
        pathname: '/compose',
        params: { mode: 'reply', emailId: '1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' },
      }),
    );
  });

  it('opens the thread of a tapped notification that launched the app', async () => {
    (Notifications.getLastNotificationResponseAsync as jest.Mock).mockResolvedValueOnce({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { request: { identifier: 'mail-2', content: { data: { threadId: 'thread-1', mailboxId: 'mailbox-inbox' } } } },
    });
    renderWithProviders(<NotificationBridge />);
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith({
        pathname: '/thread/[threadId]',
        params: { threadId: 'thread-1', mailboxId: 'mailbox-inbox' },
      }),
    );
  });
});
