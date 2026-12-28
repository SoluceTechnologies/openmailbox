import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { ThreadSummary } from '@openmailbox/mail-core';

import { mailCore } from '@/core/mailCore';
import { NEW_MAIL_CHANNEL, requestNotificationPermission } from '@/services/notifications';
import { displayName } from '@/utils/addresses';
import i18n from '@/utils/i18n';

const PREFIX = 'reminder-';

export const reminderNotificationId = (emailId: string) => `${PREFIX}${emailId}`;

async function cancelReminderNotifications(emailIds: string[]): Promise<void> {
  await Promise.all(emailIds.map((emailId) => Notifications.cancelScheduledNotificationAsync(reminderNotificationId(emailId))));
}

async function scheduleReminderNotification(thread: ThreadSummary, emailId: string, at: Date): Promise<void> {
  if (!(await requestNotificationPermission())) return;
  const sender = displayName(thread.latest.from[0]) || i18n.t('threads.unknownSender');
  await Notifications.scheduleNotificationAsync({
    identifier: reminderNotificationId(emailId),
    content: {
      title: `⏰ ${i18n.t('reminders.notification', { sender })}`,
      body: thread.latest.subject || i18n.t('reader.noSubject'),
      sound: true,
      data: { accountId: thread.accountId, mailboxId: thread.mailboxId, threadId: thread.threadId, emailId },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: at,
      ...(Platform.OS === 'android' ? { channelId: NEW_MAIL_CHANNEL } : {}),
    },
  });
}

export async function surfaceReminders(): Promise<void> {
  await mailCore().surfaceDueReminders();
  const pending = new Set(await mailCore().pendingReminders());
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  await Promise.all(
    scheduled
      .filter(({ identifier }) => identifier.startsWith(PREFIX) && !pending.has(identifier.slice(PREFIX.length)))
      .map(({ identifier }) => Notifications.cancelScheduledNotificationAsync(identifier)),
  );
}

export async function clearReminder(thread: ThreadSummary): Promise<void> {
  await cancelReminderNotifications(await mailCore().clearThreadReminders(thread.threadId));
}

async function surfaceOrSchedule(thread: ThreadSummary, emailId: string, at: Date): Promise<void> {
  if (at.getTime() <= Date.now()) {
    await surfaceReminders();
    return;
  }
  await scheduleReminderNotification(thread, emailId, at).catch(() => undefined);
}

export async function setReminder(thread: ThreadSummary, at: Date): Promise<void> {
  await clearReminder(thread);
  await mailCore().setReminder(thread.latest.id, at.getTime());
  await surfaceOrSchedule(thread, thread.latest.id, at);
}

export async function snoozeThread(thread: ThreadSummary, until: Date): Promise<void> {
  await clearReminder(thread);
  const emailId = await mailCore().snoozeThread(thread.mailboxId, thread.threadId, until.getTime());
  await surfaceOrSchedule(thread, emailId, until);
}
