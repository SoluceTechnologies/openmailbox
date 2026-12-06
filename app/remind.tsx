import { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useRouter, useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { BellOff, CalendarDays, Clock, Moon, Sunrise, X, type LucideIcon } from 'lucide-react-native';

import { CustomTimePicker } from '@/features/reminders/CustomTimePicker';
import { reminderPresets, type ReminderPresetId } from '@/features/reminders/presets';
import { useReminderTarget } from '@/features/reminders/reminderTarget';
import { clearReminder, setReminder } from '@/features/reminders/reminders';
import { FormSection, IconButton, ListRow, ScreenHeader, Typography, ViewContainer } from '@/ui/components';
import { NATIVE_CHROME } from '@/ui/nativeChrome';
import { displayName } from '@/utils/addresses';
import { formatReminderTime } from '@/utils/dates';

const PRESET_ICONS: Record<ReminderPresetId, LucideIcon> = {
  inAnHour: Clock,
  tonight: Moon,
  tomorrow: Sunrise,
  nextWeek: CalendarDays,
};

export default function RemindScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const { colors } = useTheme();
  const thread = useReminderTarget((state) => state.thread);
  const [now] = useState(() => new Date());
  const close = () => router.back();

  if (!thread) return null;

  const choose = (at: Date) => {
    setReminder(thread, at).catch(() => undefined);
    close();
  };
  const remove = () => {
    clearReminder(thread).catch(() => undefined);
    close();
  };
  const presets = reminderPresets(now);
  const sender = displayName(thread.latest.from[0]) || t('threads.unknownSender');

  const content = (
    <ScrollView contentContainerStyle={styles.scroll} contentInsetAdjustmentBehavior="automatic">
      <Typography variant="caption" color={colors.textSecondary} numberOfLines={1} style={styles.who}>
        {`${sender} · ${thread.latest.subject || t('reader.noSubject')}`}
      </Typography>
      <FormSection
        footer={thread.remindAt == null ? undefined : t('reminders.pending', { when: formatReminderTime(thread.remindAt) })}
      >
        {presets.map(({ id, at }) => {
          const Icon = PRESET_ICONS[id];
          return (
            <ListRow
              key={id}
              title={t(`reminders.${id}`)}
              detail={formatReminderTime(at.getTime())}
              leading={<Icon size={22} color={colors.primary} />}
              chevron={false}
              onPress={() => choose(at)}
            />
          );
        })}
      </FormSection>
      <CustomTimePicker minimum={now} initial={presets[presets.length - 1].at} onPick={choose} />
      {thread.remindAt != null || thread.reminded ? (
        <FormSection>
          <ListRow
            title={t('reminders.remove')}
            leading={<BellOff size={22} color={colors.danger} />}
            destructive
            chevron={false}
            onPress={remove}
          />
        </FormSection>
      ) : null}
    </ScrollView>
  );

  if (NATIVE_CHROME) {
    return (
      <>
        {content}
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon="xmark" accessibilityLabel={t('common.cancel')} onPress={close} />
        </Stack.Toolbar>
      </>
    );
  }

  return (
    <ViewContainer grouped>
      <SafeAreaView edges={['top']} style={styles.flex}>
        <ScreenHeader
          title={t('reminders.title')}
          right={
            <IconButton round size={40} accessibilityLabel={t('common.cancel')} onPress={close}>
              <X size={20} color={colors.text} />
            </IconButton>
          }
        />
        {content}
      </SafeAreaView>
    </ViewContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { paddingTop: 8, paddingBottom: 40, paddingHorizontal: 16, gap: 24 },
  who: { paddingHorizontal: 4 },
});
