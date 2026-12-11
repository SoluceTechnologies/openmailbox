import { useEffect, useMemo, useRef } from 'react';
import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useAccounts, useMailboxes } from '@/core/hooks';
import { surfaceReminders } from '@/features/reminders/reminders';
import {
  handleNotificationResponse,
  NOTIFICATION_ACTION_TASK,
  onNotificationOpen,
  registerNotificationCategories,
} from '@/services/notificationActions';
import {
  askNotificationPermissionIfNeverAsked,
  dismissReadNotifications,
  ensureNewMailChannel,
  inboxUnreadCount,
  updateBadge,
} from '@/services/notifications';
import { syncPush } from '@/services/push';
import { useSettingsStore } from '@/stores/settingsStore';

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: true }),
});

export function NotificationBridge() {
  const mailboxes = useMailboxes();
  const unread = inboxUnreadCount(mailboxes);
  const swipeLeft = useSettingsStore((state) => state.swipeLeft);
  const swipeRight = useSettingsStore((state) => state.swipeRight);
  const accountRoles = useMemo(
    () =>
      mailboxes
        .map((mailbox) => `${mailbox.accountId}:${mailbox.role ?? ''}`)
        .sort()
        .join('|'),
    [mailboxes],
  );
  const hasAccount = useAccounts().length > 0;
  const notificationsEnabled = useSettingsStore((state) => state.notificationsEnabled);
  const pushEnabled = useSettingsStore((state) => state.pushEnabled);
  const backgroundCheckInterval = useSettingsStore((state) => state.backgroundCheckInterval);
  const notificationSound = useSettingsStore((state) => state.notificationSound);
  const { i18n } = useTranslation();
  const appliedPushState = useRef<string | null>(null);

  useEffect(() => {
    const wanted = hasAccount && notificationsEnabled && pushEnabled;
    const applyPush = async () => {
      const enabled = wanted && (await Notifications.getPermissionsAsync()).granted;
      const pushState = `${enabled}:${i18n.language}:${backgroundCheckInterval}`;
      if (appliedPushState.current === pushState) return;
      await syncPush(enabled);
      appliedPushState.current = pushState;
    };
    (async () => {
      if (hasAccount && notificationsEnabled) await askNotificationPermissionIfNeverAsked();
      await applyPush();
    })().catch(() => undefined);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') applyPush().catch(() => undefined);
    });
    return () => subscription.remove();
  }, [hasAccount, notificationsEnabled, pushEnabled, backgroundCheckInterval, i18n.language]);

  useEffect(() => {
    updateBadge(unread).catch(() => undefined);
  }, [unread]);

  useEffect(() => {
    const clear = () => {
      Notifications.dismissNotificationAsync('mail-summary').catch(() => undefined);
      dismissReadNotifications().catch(() => undefined);
    };
    clear();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') clear();
      else if (state === 'background') dismissReadNotifications().catch(() => undefined);
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    registerNotificationCategories(mailboxes, swipeLeft, swipeRight).catch(() => undefined);
  }, [accountRoles, swipeLeft, swipeRight, i18n.language]);

  useEffect(() => {
    ensureNewMailChannel(notificationSound).catch(() => undefined);
  }, [i18n.language, notificationSound]);

  useEffect(() => {
    const subscription = Notifications.addNotificationReceivedListener(({ request }) => {
      if (request.identifier.startsWith('reminder-')) surfaceReminders().catch(() => undefined);
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    Notifications.registerTaskAsync(NOTIFICATION_ACTION_TASK).catch(() => undefined);
    const stop = onNotificationOpen((href) => router.push(href));
    Notifications.getLastNotificationResponseAsync()
      .then((response) => response && handleNotificationResponse(response))
      .catch(() => undefined);
    return stop;
  }, []);

  return null;
}
