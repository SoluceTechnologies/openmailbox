import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { MailboxRole, type Category, type Mailbox, type NewMessage } from '@openmailbox/mail-core';
import type { Href } from 'expo-router';

import { mailCore } from '@/core/mailCore';
import { UNIFIED_SCOPE } from '@/core/queryClient';
import { notifiedCategories } from '@/features/categories/categories';
import { indexMailboxes, swipeAction, type SwipeChoice } from '@/features/threads/threadActions';
import { ensureCustomNotificationSound, type NotificationSound } from '@/services/notificationSound';
import { useSettingsStore } from '@/stores/settingsStore';
import { displayName } from '@/utils/addresses';
import i18n from '@/utils/i18n';

const SUMMARY_THRESHOLD = 3;

export const NEW_MAIL_CHANNEL = 'new-mail';
export const SILENT_MAIL_CHANNEL = 'new-mail-silent';

export type NotificationData = { accountId?: string; mailboxId?: string; threadId?: string; emailId?: string };

export function newMailChannelId(sound?: NotificationSound): string {
  if (sound?.mode === 'silent') return SILENT_MAIL_CHANNEL;
  if (sound?.mode === 'custom' && sound.channelId) return sound.channelId;
  return NEW_MAIL_CHANNEL;
}

const newMailTrigger = (sound?: NotificationSound): Notifications.NotificationTriggerInput =>
  Platform.OS === 'android' ? { channelId: newMailChannelId(sound) } : null;

export function notificationContentSound(sound?: NotificationSound): boolean | string {
  if (sound?.mode === 'silent') return false;
  if (sound?.mode === 'custom') return Platform.OS === 'ios' ? sound.uri : true;
  return true;
}

export async function ensureNewMailChannel(sound: NotificationSound = useSettingsStore.getState().notificationSound): Promise<void> {
  const channelName = i18n.t('notifications.channelNewMail');
  if (Platform.OS === 'ios') {
    await ensureCustomNotificationSound(sound, channelName);
    return;
  }
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(NEW_MAIL_CHANNEL, {
    name: channelName,
    importance: Notifications.AndroidImportance.HIGH,
  });
  if (sound.mode === 'silent') {
    await Notifications.setNotificationChannelAsync(SILENT_MAIL_CHANNEL, {
      name: channelName,
      importance: Notifications.AndroidImportance.HIGH,
      sound: null,
    });
  }
  await ensureCustomNotificationSound(sound, channelName);
}

export function inboxUnreadCount(mailboxes: Mailbox[]): number {
  return mailboxes
    .filter((mailbox) => mailbox.role === MailboxRole.Inbox)
    .reduce((total, mailbox) => total + mailbox.unreadCount, 0);
}

export function updateBadge(unread: number): Promise<boolean> {
  return Notifications.setBadgeCountAsync(unread);
}

let pendingRequest: Promise<boolean> | null = null;

export function requestNotificationPermission(): Promise<boolean> {
  pendingRequest ??= (async () => {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return true;
    return (await Notifications.requestPermissionsAsync()).granted;
  })().finally(() => {
    pendingRequest = null;
  });
  return pendingRequest;
}

export async function askNotificationPermissionIfNeverAsked(): Promise<void> {
  const current = await Notifications.getPermissionsAsync();
  if (current.status === 'undetermined') await requestNotificationPermission();
}

export type NotificationAction = 'markRead' | 'flag' | 'archive' | 'delete' | 'reply';

const SWIPE_ACTIONS_SHOWN_AS_BUTTONS: NotificationAction[] = ['markRead', 'flag', 'archive', 'delete'];

const UNREAD_UNFLAGGED_MAIL = { unreadCount: 1, isFlagged: false, reminded: false };

export function notificationActions(swipeLeft: SwipeChoice, swipeRight: SwipeChoice, accountRoles: Set<MailboxRole>): NotificationAction[] {
  const canArchive = accountRoles.has(MailboxRole.Archive) || accountRoles.has(MailboxRole.All);
  const swipeButtons = [swipeLeft, swipeRight]
    .map((choice) => swipeAction(choice, UNREAD_UNFLAGGED_MAIL, canArchive))
    .filter((action): action is NotificationAction => SWIPE_ACTIONS_SHOWN_AS_BUTTONS.includes(action as NotificationAction))
    .filter((action) => action !== 'delete' || accountRoles.has(MailboxRole.Trash));
  return [...new Set(swipeButtons), 'reply'];
}

export function categoryIdFor(actions: NotificationAction[]): string {
  return `mail:${actions.join('+')}`;
}

export type NotificationChoices = {
  silencedAccountIds: string[];
  notificationCategories: Record<string, Category[]>;
  categoriesEnabled: boolean;
  swipeLeft: SwipeChoice;
  swipeRight: SwipeChoice;
  notificationSound?: NotificationSound;
};

export async function notifyNewMessages(
  messages: NewMessage[],
  { silencedAccountIds, notificationCategories, categoriesEnabled, swipeLeft, swipeRight, notificationSound }: NotificationChoices,
) {
  const notifiable = messages.filter(
    ({ email, category }) =>
      !email.isSeen &&
      !silencedAccountIds.includes(email.accountId) &&
      (!categoriesEnabled || notifiedCategories(notificationCategories, email.accountId).includes(category)),
  );
  if (notifiable.length === 0) return;
  if (notificationSound && notificationSound.mode !== 'default') {
    await ensureNewMailChannel(notificationSound);
  }
  const sound = notificationContentSound(notificationSound);
  const trigger = newMailTrigger(notificationSound);
  if (notifiable.length > SUMMARY_THRESHOLD) {
    const senders = [...new Set(notifiable.map(({ email }) => displayName(email.from[0])))].join(', ');
    await Notifications.scheduleNotificationAsync({
      identifier: 'mail-summary',
      content: { title: i18n.t('notifications.newMessages', { count: notifiable.length }), body: senders, sound, data: {} },
      trigger,
    });
    return;
  }
  const { rolesOfAccount } = indexMailboxes(await mailCore().listMailboxes(undefined));
  for (const { mailboxId, email } of notifiable) {
    const actions = notificationActions(swipeLeft, swipeRight, rolesOfAccount.get(email.accountId) ?? new Set());
    const title = displayName(email.from[0]) || i18n.t('threads.unknownSender');
    const subject = email.subject || i18n.t('reader.noSubject');
    const preview = email.preview ?? '';
    const textContent =
      Platform.OS === 'android'
        ? { body: preview ? `${subject}\n${preview}` : subject }
        : { subtitle: subject, body: preview };
    await Notifications.scheduleNotificationAsync({
      identifier: `mail-${email.id}`,
      content: {
        title,
        ...textContent,
        sound,
        categoryIdentifier: categoryIdFor(actions),
        data: { accountId: email.accountId, mailboxId, threadId: email.threadId, emailId: email.id },
      },
      trigger,
    });
  }
}

export async function notifyNewMail(accountId: string): Promise<void> {
  if (AppState.currentState === 'active') return;
  const settings = useSettingsStore.getState();
  const messages = await mailCore().takeNewMail(accountId);
  if (settings.notificationsEnabled) await notifyNewMessages(messages, settings);
  await dismissReadNotifications();
  await updateBadge(inboxUnreadCount(await mailCore().listMailboxes(undefined)));
}

export async function dismissReadNotifications(): Promise<void> {
  const mailNotifications = (await Notifications.getPresentedNotificationsAsync()).flatMap(({ request }) => {
    const { emailId } = (request.content.data ?? {}) as NotificationData;
    return request.identifier.startsWith('mail-') && emailId ? [{ identifier: request.identifier, emailId }] : [];
  });
  if (mailNotifications.length === 0) return;
  const stillUnreadIds = new Set(await mailCore().unreadInboxEmailIds(mailNotifications.map(({ emailId }) => emailId)));
  for (const { identifier, emailId } of mailNotifications) {
    if (!stillUnreadIds.has(emailId)) await Notifications.dismissNotificationAsync(identifier);
  }
}

export function notificationRoute(data: NotificationData): Href {
  return data.threadId && data.mailboxId
    ? { pathname: '/thread/[threadId]', params: { threadId: data.threadId, mailboxId: data.mailboxId } }
    : `/mailbox/${UNIFIED_SCOPE}`;
}
