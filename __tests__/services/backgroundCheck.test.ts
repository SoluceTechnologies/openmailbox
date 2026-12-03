import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';

import { runBackgroundCheck } from '@/services/backgroundCheck';
import { useSettingsStore } from '@/stores/settingsStore';

import { core, makeMailbox, makeNewMessage } from '../helpers/fixtures';

function appIs(state: 'active' | 'background') {
  Object.defineProperty(AppState, 'currentState', { value: state, configurable: true, writable: true });
}

describe('background check', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useSettingsStore.setState({ notificationsEnabled: true, silencedAccountIds: [] });
    core.listAccounts.mockResolvedValue([]);
    core.listMailboxes.mockResolvedValue([makeMailbox({ unreadCount: 5 })]);
    appIs('background');
  });

  it('notifies new mail and updates the badge', async () => {
    core.checkNewMail.mockResolvedValue([makeNewMessage()]);
    expect(await runBackgroundCheck()).toBe('newData');
    expect(core.checkNewMail).toHaveBeenCalledWith(20_000);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    expect(Notifications.setBadgeCountAsync).toHaveBeenCalledWith(5);
  });

  it('clears the notifications of mail read elsewhere after the check', async () => {
    await runBackgroundCheck();
    expect(Notifications.getPresentedNotificationsAsync).toHaveBeenCalled();
  });

  it('keeps the badge current without posting anything when notifications are off', async () => {
    useSettingsStore.setState({ notificationsEnabled: false });
    core.checkNewMail.mockResolvedValue([makeNewMessage()]);
    await runBackgroundCheck();
    expect(core.checkNewMail).toHaveBeenCalled();
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
    expect(Notifications.setBadgeCountAsync).toHaveBeenCalledWith(5);
  });

  it('posts nothing for mail already on screen when the check runs with the app open', async () => {
    appIs('active');
    core.checkNewMail.mockResolvedValue([makeNewMessage()]);
    await runBackgroundCheck();
    expect(core.checkNewMail).toHaveBeenCalled();
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
    expect(Notifications.setBadgeCountAsync).toHaveBeenCalledWith(5);
  });

  it('reports a failed check instead of throwing', async () => {
    core.checkNewMail.mockRejectedValue(new Error('offline'));
    expect(await runBackgroundCheck()).toBe('failed');
  });

  it('reports when there was nothing new', async () => {
    core.checkNewMail.mockResolvedValue([]);
    expect(await runBackgroundCheck()).toBe('noData');
  });
});
