import { AppState, Platform } from 'react-native';
import * as BackgroundTask from 'expo-background-task';

import { MailPush } from '../../modules/mail-push';
import { boot } from '@/core/boot';
import { mailCore } from '@/core/mailCore';
import i18n from '@/utils/i18n';

import { BACKGROUND_CHECK_TASK, registerBackgroundCheck, runBackgroundCheck } from './backgroundCheck';

export async function syncPush(enabled: boolean): Promise<void> {
  if (Platform.OS !== 'android' || !MailPush) {
    await registerBackgroundCheck();
    return;
  }
  if (enabled) {
    MailPush.start(
      i18n.t('notifications.pushTitle'),
      i18n.t('notifications.pushText'),
      i18n.t('notifications.channelPush'),
      i18n.t('notifications.pushStopped'),
    );
    mailCore().setBackgroundWatch(true);
    await BackgroundTask.unregisterTaskAsync(BACKGROUND_CHECK_TASK).catch(() => undefined);
    return;
  }
  MailPush.stop();
  mailCore().setBackgroundWatch(false);
  await registerBackgroundCheck();
}

export async function runPushTask(): Promise<void> {
  await boot();
  mailCore().setBackgroundWatch(true);
  if (AppState.currentState !== 'active') await runBackgroundCheck();
}
