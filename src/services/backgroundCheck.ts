import { AppState } from 'react-native';
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { boot } from '@/core/boot';
import { mailCore } from '@/core/mailCore';
import { useSettingsStore } from '@/stores/settingsStore';

import { dismissReadNotifications, inboxUnreadCount, notifyNewMessages, updateBadge } from './notifications';

export const BACKGROUND_CHECK_TASK = 'openmailbox-new-mail';
const CHECK_BUDGET_MS = 20_000;
const MINIMUM_INTERVAL_MINUTES = 15;

export async function runBackgroundCheck(): Promise<'newData' | 'noData' | 'failed'> {
  try {
    await boot();
    const messages = await mailCore().checkNewMail(CHECK_BUDGET_MS);
    const settings = useSettingsStore.getState();
    if (settings.notificationsEnabled && AppState.currentState !== 'active') await notifyNewMessages(messages, settings);
    await dismissReadNotifications();
    await updateBadge(inboxUnreadCount(await mailCore().listMailboxes(undefined)));
    return messages.length > 0 ? 'newData' : 'noData';
  } catch {
    return 'failed';
  }
}

TaskManager.defineTask(BACKGROUND_CHECK_TASK, async () =>
  (await runBackgroundCheck()) === 'failed' ? BackgroundTask.BackgroundTaskResult.Failed : BackgroundTask.BackgroundTaskResult.Success,
);

export function registerBackgroundCheck(): Promise<void> {
  return BackgroundTask.registerTaskAsync(BACKGROUND_CHECK_TASK, { minimumInterval: MINIMUM_INTERVAL_MINUTES });
}
