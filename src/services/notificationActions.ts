import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import type { Href } from 'expo-router';
import { Destination, type Mailbox } from '@openmailbox/mail-core';

import { MailPush } from '../../modules/mail-push';

import { setThreadFlagged, setThreadRead } from '@/core/actions';
import { boot } from '@/core/boot';
import { mailCore } from '@/core/mailCore';
import { indexMailboxes, THREAD_ACTION_PRESENTATION, type SwipeChoice } from '@/features/threads/threadActions';
import { useSettingsStore } from '@/stores/settingsStore';
import i18n from '@/utils/i18n';

import {
  categoryIdFor,
  inboxUnreadCount,
  notificationActions,
  notificationRoute,
  updateBadge,
  type NotificationAction,
  type NotificationData,
} from './notifications';

export const NOTIFICATION_ACTION_TASK = 'openmailbox-notification-action';

type ActionResponse = {
  actionIdentifier: string;
  notification: { date?: number; request: { identifier: string; content: { data?: NotificationData; dataString?: string } } };
};

const handledResponseKeys = new Set<string>();

const notificationOpeners = new Set<(href: Href) => void>();

let pendingOpening: Href | null = null;

function openWhenReady(href: Href): void {
  if (notificationOpeners.size === 0) {
    pendingOpening = href;
    return;
  }
  for (const opener of notificationOpeners) opener(href);
}

export function onNotificationOpen(opener: (href: Href) => void): () => void {
  notificationOpeners.add(opener);
  if (pendingOpening) {
    opener(pendingOpening);
    pendingOpening = null;
  }
  return () => {
    notificationOpeners.delete(opener);
  };
}

export async function registerNotificationCategories(mailboxes: Mailbox[], swipeLeft: SwipeChoice, swipeRight: SwipeChoice): Promise<void> {
  const actionSetsByCategory = new Map<string, NotificationAction[]>();
  for (const accountRoles of indexMailboxes(mailboxes).rolesOfAccount.values()) {
    const actions = notificationActions(swipeLeft, swipeRight, accountRoles);
    actionSetsByCategory.set(categoryIdFor(actions), actions);
  }
  for (const [identifier, actions] of actionSetsByCategory) {
    await Notifications.setNotificationCategoryAsync(
      identifier,
      actions.map((action) => ({
        identifier: action,
        buttonTitle: i18n.t(THREAD_ACTION_PRESENTATION[action].label),
        options: { opensAppToForeground: action === 'reply' },
      })),
    );
  }
}

export async function runNotificationAction(action: string, data: NotificationData): Promise<void> {
  const { mailboxId, threadId, emailId } = data;
  if (!mailboxId || !threadId) return;
  if (action === 'reply') {
    openWhenReady({ pathname: '/compose', params: { mode: 'reply', emailId, threadId, mailboxId } });
  } else {
    await boot();
    const threadReference = { mailboxId, threadId };
    if (action === 'markRead') await setThreadRead(threadReference, true);
    else if (action === 'flag') await setThreadFlagged(threadReference, true);
    else if (action === 'archive') await mailCore().moveThread(mailboxId, threadId, new Destination.Archive(), 0);
    else if (action === 'delete') await mailCore().moveThread(mailboxId, threadId, new Destination.Trash(), 0);
    await updateBadge(inboxUnreadCount(await mailCore().listMailboxes(undefined)));
  }
  await Notifications.dismissNotificationAsync(`mail-${emailId}`);
}

function notificationDataOf({ data, dataString }: ActionResponse['notification']['request']['content']): NotificationData {
  return data ?? (dataString ? JSON.parse(dataString) : {});
}

export async function handleNotificationResponse(response: ActionResponse): Promise<void> {
  const { actionIdentifier, notification } = response;
  const responseKey = `${notification.request.identifier}:${notification.date ?? ''}:${actionIdentifier}`;
  if (handledResponseKeys.has(responseKey)) return;
  handledResponseKeys.add(responseKey);
  const data = notificationDataOf(notification.request.content);
  if (actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) openWhenReady(notificationRoute(data));
  else await runNotificationAction(actionIdentifier, data);
}

TaskManager.defineTask(NOTIFICATION_ACTION_TASK, async ({ data }) => {
  await handleNotificationResponse(data as ActionResponse).catch(() => undefined);
  if (Platform.OS === 'android' && useSettingsStore.getState().pushEnabled) MailPush?.kick();
});

Notifications.addNotificationResponseReceivedListener((response) => {
  handleNotificationResponse(response as ActionResponse).catch(() => undefined);
});
