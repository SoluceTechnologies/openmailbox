import { memo } from 'react';
import { Pressable, StyleSheet, View, type AccessibilityActionEvent, type AccessibilityActionInfo } from 'react-native';
import Animated from 'react-native-reanimated';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { AlarmClock, ChevronRight, Flag, Paperclip, Reply } from 'lucide-react-native';
import type { ThreadSummary } from '@openmailbox/mail-core';

import { ContactAvatar } from '@/features/avatars/ContactAvatar';
import { isBusinessCategory } from '@/features/avatars/isBusinessCategory';
import { Checkbox, Typography } from '@/ui/components';
import { displayName } from '@/utils/addresses';
import { formatListDate, formatReminderTime } from '@/utils/dates';
import { useSettingsStore } from '@/stores/settingsStore';
import { haptic, ImpactFeedbackStyle } from '@/utils/haptics';

import type { useSwipedCard } from './SwipeActions';

export interface RowSurface {
  style: ReturnType<typeof useSwipedCard>['style'];
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
}

interface ThreadRowProps {
  thread: ThreadSummary;
  surface: RowSurface;
  accountAccent?: string;
  onOpen: (thread: ThreadSummary) => void;
  onLongPress?: (thread: ThreadSummary) => void;
  selected?: boolean;
  showRecipients?: boolean;
}

function ThreadRowImpl({ thread, surface, accountAccent, onOpen, onLongPress, selected, showRecipients }: ThreadRowProps) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const previewLines = useSettingsStore((state) => state.previewLines);
  const recipients = [...thread.latest.to, ...thread.latest.cc];
  const sender = showRecipients ? recipients[0] : thread.latest.from[0];
  const senderName = showRecipients
    ? recipients.map(displayName).filter(Boolean).join(', ') || t('threads.noRecipients')
    : displayName(sender) || t('threads.unknownSender');
  const unread = thread.unreadCount > 0;
  const pendingReminder = thread.remindAt == null ? null : formatReminderTime(thread.remindAt);

  return (
    <Animated.View style={surface.style}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[unread ? t('threads.unread') : null, thread.latest.isAnswered ? t('threads.replied') : null, thread.reminded ? t('reminders.badge') : null, senderName, thread.latest.subject, formatListDate(thread.lastReceivedAt), pendingReminder ? t('reminders.pending', { when: pendingReminder }) : null].filter(Boolean).join(', ')}
        onPress={() => onOpen(thread)}
        onLongPress={
          onLongPress
            ? () => {
                haptic(ImpactFeedbackStyle.Medium);
                onLongPress(thread);
              }
            : undefined
        }
        delayLongPress={350}
        accessibilityActions={surface.accessibilityActions}
        onAccessibilityAction={surface.onAccessibilityAction}
        style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.pressed : 'transparent' }]}
      >
        {accountAccent ? <View testID="account-indicator" style={[styles.accountBar, { backgroundColor: accountAccent }]} /> : null}
        {selected !== undefined ? (
          <View style={styles.checkbox}>
            <Checkbox checked={selected} onPress={() => onOpen(thread)} accessibilityLabel={senderName} />
          </View>
        ) : null}
        <View style={styles.indicator}>
          {unread ? (
            <View style={[styles.unreadDot, { backgroundColor: colors.primary }]} />
          ) : thread.latest.isAnswered ? (
            <Reply size={15} strokeWidth={2.5} color={colors.primary} />
          ) : null}
        </View>
        <ContactAvatar email={showRecipients ? sender?.email : (thread.latest.originalSender ?? sender?.email)} name={senderName} size={40} business={!showRecipients && isBusinessCategory(thread.category)} />
        <View style={[styles.content, { borderBottomColor: colors.border }]}>
          <View style={styles.line}>
            <View style={styles.senderLine}>
              <Typography numberOfLines={1} style={[styles.sender, { color: colors.text, fontWeight: unread ? '700' : '600' }]}>
                {senderName}
              </Typography>
              {thread.messageCount > 1 ? (
                <Typography style={[styles.count, { color: colors.textSecondary }]}>{thread.messageCount}</Typography>
              ) : null}
            </View>
            {thread.reminded ? (
              <View style={styles.tag}>
                <AlarmClock size={13} color={colors.primary} />
                <Typography style={[styles.date, { color: colors.primary, fontWeight: '600' }]}>{t('reminders.badge')}</Typography>
              </View>
            ) : (
              <Typography style={[styles.date, { color: colors.textSecondary }]}>{formatListDate(thread.lastReceivedAt)}</Typography>
            )}
            <ChevronRight size={14} color={colors.textTertiary} />
          </View>
          <View style={styles.line}>
            <Typography numberOfLines={1} style={[styles.subject, { color: colors.text, fontWeight: unread ? '600' : '400' }]}>
              {thread.latest.subject || t('reader.noSubject')}
            </Typography>
            {thread.hasAttachment ? <Paperclip size={13} color={colors.textTertiary} /> : null}
            {thread.isFlagged ? <Flag size={13} color={colors.warning} fill={colors.warning} /> : null}
          </View>
          {previewLines > 0 ? (
            <Typography numberOfLines={previewLines} style={[styles.preview, { color: colors.textSecondary }]}>
              {thread.latest.preview ?? ''}
            </Typography>
          ) : null}
          {pendingReminder ? (
            <View style={styles.tag}>
              <AlarmClock size={12} color={colors.textSecondary} />
              <Typography style={[styles.pending, { color: colors.textSecondary }]}>{pendingReminder}</Typography>
            </View>
          ) : null}
        </View>
      </Pressable>
    </Animated.View>
  );
}

export const ThreadRow = memo(ThreadRowImpl);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', paddingTop: 12 },
  accountBar: { position: 'absolute', left: 0, top: 8, bottom: 8, width: 3, borderTopRightRadius: 2, borderBottomRightRadius: 2 },
  checkbox: { paddingLeft: 14, paddingTop: 20 },
  indicator: { width: 22, alignItems: 'center', paddingTop: 16 },
  unreadDot: { width: 9, height: 9, borderRadius: 4.5 },
  content: { flex: 1, marginLeft: 10, paddingRight: 16, paddingBottom: 12, gap: 1, borderBottomWidth: StyleSheet.hairlineWidth },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  senderLine: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  sender: { flexShrink: 1, fontSize: 16, lineHeight: 21 },
  count: { fontSize: 14, fontWeight: '400' },
  date: { fontSize: 14, fontWeight: '400' },
  subject: { flex: 1, fontSize: 15, lineHeight: 20 },
  preview: { fontSize: 14, lineHeight: 19, fontWeight: '400' },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  pending: { fontSize: 12, lineHeight: 17, fontWeight: '500' },
});
