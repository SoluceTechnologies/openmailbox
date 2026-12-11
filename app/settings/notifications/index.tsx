import { useEffect, useState } from 'react';
import { Alert, AppState, Linking, Platform, StyleSheet, View } from 'react-native';
import * as BackgroundTask from 'expo-background-task';
import * as IntentLauncher from 'expo-intent-launcher';
import { useRouter, useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { BatteryWarning, Bell, ChevronsUpDown, Clock, TriangleAlert, Volume2, Zap } from 'lucide-react-native';

import { MailPush } from '../../../modules/mail-push';

import { useAccounts } from '@/core/hooks';
import { accountName } from '@/features/accounts/accountName';
import { PRESENTATION, filterOf, notifiedCategories } from '@/features/categories/categories';
import { NotificationSoundSheet } from '@/features/settings/components/NotificationSoundSheet';
import { SettingsPage } from '@/features/settings/components/SettingsPage';
import { BACKGROUND_CHECK_INTERVALS } from '@/services/backgroundCheck';
import { requestNotificationPermission } from '@/services/notifications';
import { notificationSoundLabel } from '@/services/notificationSound';
import { type BackgroundCheckInterval, useSettingsStore } from '@/stores/settingsStore';
import { accountColor } from '@/theme';
import { FormSection, ListRow, Select, Toggle } from '@/ui/components';

export default function NotificationSettingsScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const router = useRouter();
  const accounts = useAccounts();
  const notificationsEnabled = useSettingsStore((state) => state.notificationsEnabled);
  const silencedAccountIds = useSettingsStore((state) => state.silencedAccountIds);
  const accountNames = useSettingsStore((state) => state.accountNames);
  const notificationCategories = useSettingsStore((state) => state.notificationCategories);
  const categoriesEnabled = useSettingsStore((state) => state.categoriesEnabled);
  const setNotificationsEnabled = useSettingsStore((state) => state.setNotificationsEnabled);
  const pushEnabled = useSettingsStore((state) => state.pushEnabled);
  const setPushEnabled = useSettingsStore((state) => state.setPushEnabled);
  const backgroundCheckInterval = useSettingsStore((state) => state.backgroundCheckInterval);
  const setBackgroundCheckInterval = useSettingsStore((state) => state.setBackgroundCheckInterval);
  const notificationSound = useSettingsStore((state) => state.notificationSound);
  const setNotificationSound = useSettingsStore((state) => state.setNotificationSound);
  const canPush = Platform.OS === 'android' && MailPush !== null;
  const [batteryOptimised, setBatteryOptimised] = useState(() => canPush && MailPush?.isIgnoringBatteryOptimizations() === false);
  const [refreshBlocked, setRefreshBlocked] = useState(false);
  const [soundSheetOpen, setSoundSheetOpen] = useState(false);
  const batteryLimited = canPush && pushEnabled && batteryOptimised;

  useEffect(() => {
    const readBackgroundLimits = () => {
      if (Platform.OS === 'ios') {
        BackgroundTask.getStatusAsync()
          .then((status) => setRefreshBlocked(status === BackgroundTask.BackgroundTaskStatus.Restricted))
          .catch(() => undefined);
      } else if (MailPush) {
        setBatteryOptimised(!MailPush.isIgnoringBatteryOptimizations());
      }
    };
    if (Platform.OS === 'ios') readBackgroundLimits();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') readBackgroundLimits();
    });
    return () => subscription.remove();
  }, []);

  const notifies = (accountId: string) => {
    if (silencedAccountIds.includes(accountId)) return t('settings.notificationsOff');
    if (!categoriesEnabled) return undefined;
    const chosenCategories = notifiedCategories(notificationCategories, accountId);
    if (chosenCategories.length === 0) return t('settings.notificationsOff');
    return chosenCategories.map((category) => t(PRESENTATION[filterOf(category)].label)).join(', ');
  };

  const toggleNotifications = async (enabled: boolean) => {
    if (enabled && !(await requestNotificationPermission().catch(() => false))) {
      Alert.alert(t('settings.notifications'), t('settings.notificationsDenied'), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('settings.openSystemSettings'), onPress: () => Linking.openSettings() },
      ]);
      return;
    }
    setNotificationsEnabled(enabled);
  };

  return (
    <SettingsPage title={t('settings.notifications')}>
      <FormSection>
        <ListRow
          title={t('settings.notifyNewMail')}
          leading={<Bell size={22} color={colors.primary} />}
          trailing={
            <Toggle
              value={notificationsEnabled}
              onValueChange={(enabled) => void toggleNotifications(enabled)}
              accessibilityLabel={t('settings.notifyNewMail')}
            />
          }
        />
        {notificationsEnabled ? (
          <>
            <ListRow
              title={t('settings.notificationSound')}
              detail={notificationSoundLabel(notificationSound, t)}
              leading={<Volume2 size={22} color={colors.primary} />}
              onPress={() => setSoundSheetOpen(true)}
            />
            <Select<BackgroundCheckInterval>
              value={backgroundCheckInterval}
              options={BACKGROUND_CHECK_INTERVALS.map((interval) => ({
                value: interval,
                label: t(`settings.backgroundCheckIntervals.${interval}`),
              }))}
              onChange={setBackgroundCheckInterval}
              accessibilityLabel={t('settings.backgroundCheckInterval')}
              trigger={
                <ListRow
                  title={t('settings.backgroundCheckInterval')}
                  detail={t(`settings.backgroundCheckIntervals.${backgroundCheckInterval}`)}
                  leading={<Clock size={22} color={colors.primary} />}
                  trailing={<ChevronsUpDown size={16} color={colors.textTertiary} />}
                />
              }
            />
          </>
        ) : null}
        {notificationsEnabled && refreshBlocked ? (
          <ListRow
            title={t('settings.backgroundRefreshOff')}
            leading={<TriangleAlert size={22} color={colors.warning} />}
            onPress={() => Linking.openSettings()}
          />
        ) : null}
      </FormSection>

      {notificationsEnabled && canPush ? (
        <FormSection footer={t('settings.instantDeliveryHint')}>
          <ListRow
            title={t('settings.instantDelivery')}
            leading={<Zap size={22} color={colors.primary} />}
            trailing={<Toggle value={pushEnabled} onValueChange={setPushEnabled} accessibilityLabel={t('settings.instantDelivery')} />}
          />
          {batteryLimited ? (
            <ListRow
              title={t('settings.batteryOptimisation')}
              leading={<BatteryWarning size={22} color={colors.warning} />}
              onPress={() => {
                IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.IGNORE_BATTERY_OPTIMIZATION_SETTINGS).catch(() => undefined);
              }}
            />
          ) : null}
        </FormSection>
      ) : null}

      {notificationsEnabled && accounts.length > 0 ? (
        <FormSection title={t('settings.accounts')}>
          {accounts.map((account) => (
            <ListRow
              key={account.id}
              title={accountName(account, accountNames)}
              leading={<View style={[styles.accountDot, { backgroundColor: accountColor(account.color) }]} />}
              detail={notifies(account.id)}
              onPress={() => router.push(`/settings/notifications/${account.id}`)}
            />
          ))}
        </FormSection>
      ) : null}

      <NotificationSoundSheet
        visible={soundSheetOpen}
        sound={notificationSound}
        onChange={setNotificationSound}
        onClose={() => setSoundSheetOpen(false)}
      />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  accountDot: { width: 10, height: 10, borderRadius: 5, marginHorizontal: 6 },
});
