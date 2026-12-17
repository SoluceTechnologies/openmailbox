import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import ReanimatedSwipeable, { SwipeDirection, type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { type SharedValue } from 'react-native-reanimated';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Flag } from 'lucide-react-native';
import type { EmailSummary } from '@openmailbox/mail-core';

import { ContactAvatar } from '@/features/avatars/ContactAvatar';
import { MESSAGE_ACTION_PRESENTATION, type MessageActionId } from '@/features/reader/messageActions';
import {
  ACTION_WIDTH,
  BACK_SWIPE_EDGE,
  CONTENT_BACK_SWIPE_ACTIVATION,
  SWIPE_ACTIVATION,
  SWIPE_COLORS,
  SwipeActions,
  type Side,
  type SwipeActionItem,
} from '@/features/threads/components/SwipeActions';
import type { ThreadActionId } from '@/features/threads/threadActions';
import { useRemoval } from '@/features/threads/useRemoval';
import { Typography } from '@/ui/components';
import { LIQUID_GLASS, NATIVE_CHROME } from '@/ui/nativeChrome';
import { displayName, type MailAddress } from '@/utils/addresses';
import { formatFullDate, formatListDate } from '@/utils/dates';
import { haptic } from '@/utils/haptics';

import { AddressMenu } from './AddressMenu';
import { MessageBody } from './MessageBody';
import { MessageMenu } from './MessageMenu';

const SWIPE_HIT_SLOP = { left: -BACK_SWIPE_EDGE };
const DETAILS_ACTION = 'details';
const TO_LINE_HIT_SLOP = { bottom: 10 };

interface MessageCardProps {
  email: EmailSummary;
  expanded: boolean;
  isLast: boolean;
  onToggle: (emailId: string) => void;
  onAction: (action: MessageActionId, email: EmailSummary) => unknown;
  onLayout?: (emailId: string, y: number) => void;
}

export function AddressLine({ label, addresses }: { label: string; addresses: MailAddress[] }) {
  const { colors } = useTheme();
  if (addresses.length === 0) return null;
  return (
    <View style={styles.addressLine}>
      <Typography style={[styles.label, { color: colors.text }]}>{label}</Typography>
      {addresses.map((address) => (
        <AddressMenu key={address.email} address={address} />
      ))}
    </View>
  );
}

function MessageCardImpl({ email, expanded, isLast, onToggle, onAction, onLayout }: MessageCardProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [details, setDetails] = useState(false);
  const swipeable = useRef<SwipeableMethods>(null);
  const fullSwipe = useRef<Side | null>(null);
  const { style: removalStyle, onLayout: onRemovalLayout, remove } = useRemoval(email.id);
  const sender = email.from[0];
  const senderName = displayName(sender) || t('threads.unknownSender');
  const recipientsLine = t('reader.toRecipients', { recipients: [...email.to, ...email.cc].map(displayName).join(', ') });
  const showDetails = expanded && details;

  const removeCard = useCallback(() => remove('right', () => onAction('delete', email)), [remove, onAction, email]);

  const swipeItems = useMemo(() => {
    const item = (action: Extract<MessageActionId, ThreadActionId>, onPress?: () => void): SwipeActionItem => {
      const { label, Icon } = MESSAGE_ACTION_PRESENTATION[action];
      return {
        label: t(label),
        Icon,
        color: SWIPE_COLORS[action] ?? '#8e8e93',
        onPress:
          onPress ??
          (() => {
            swipeable.current?.close();
            onAction(action, email);
          }),
      };
    };
    return {
      left: [item(email.isSeen ? 'markUnread' : 'markRead')],
      right: [item('reply'), item(email.isFlagged ? 'unflag' : 'flag'), item('delete', removeCard)],
    };
  }, [t, email, onAction, removeCard]);

  const onArm = useCallback((side: Side | null) => {
    fullSwipe.current = side;
    if (side) haptic();
  }, []);

  const onWillOpen = useCallback(
    (direction: SwipeDirection) => {
      const side: Side = direction === SwipeDirection.RIGHT ? 'left' : 'right';
      if (fullSwipe.current !== side) haptic();
      else swipeItems[side][swipeItems[side].length - 1].onPress();
    },
    [swipeItems],
  );

  const renderLeftActions = useCallback(
    (_: SharedValue<number>, translation: SharedValue<number>) => (
      <SwipeActions side="left" items={swipeItems.left} translation={translation} shape="circle" hidden fullSwipe onArm={onArm} />
    ),
    [swipeItems.left, onArm],
  );

  const renderRightActions = useCallback(
    (_: SharedValue<number>, translation: SharedValue<number>) => (
      <SwipeActions side="right" items={swipeItems.right} translation={translation} shape="circle" hidden fullSwipe onArm={onArm} />
    ),
    [swipeItems.right, onArm],
  );

  const onMenuAction = useCallback(
    (action: MessageActionId) => (action === 'delete' ? removeCard() : onAction(action, email)),
    [removeCard, onAction, email],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      onRemovalLayout(event);
      onLayout?.(email.id, event.nativeEvent.layout.y);
    },
    [onRemovalLayout, onLayout, email.id],
  );

  const toggle = () => onToggle(email.id);
  const onHeaderAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === DETAILS_ACTION) setDetails(true);
  };

  const avatar = <ContactAvatar email={email.originalSender ?? sender?.email} name={senderName} size={44} />;

  return (
    <Animated.View style={[styles.removable, removalStyle]} onLayout={handleLayout}>
      <ReanimatedSwipeable
        ref={swipeable}
        hitSlop={SWIPE_HIT_SLOP}
        dragOffsetFromLeftEdge={LIQUID_GLASS ? CONTENT_BACK_SWIPE_ACTIVATION : SWIPE_ACTIVATION}
        dragOffsetFromRightEdge={SWIPE_ACTIVATION}
        leftThreshold={ACTION_WIDTH / 2}
        rightThreshold={ACTION_WIDTH / 2}
        onSwipeableWillOpen={onWillOpen}
        renderLeftActions={renderLeftActions}
        renderRightActions={renderRightActions}
      >
        <View style={[styles.card, { backgroundColor: colors.card }]}>
          {showDetails ? (
            <View style={styles.header}>
              {avatar}
              <View style={styles.headerText}>
                <AddressLine label={t('compose.headerFrom')} addresses={email.from} />
                <AddressLine label={t('compose.headerTo')} addresses={email.to} />
                <AddressLine label={t('compose.cc')} addresses={email.cc} />
                <Pressable accessibilityRole="button" onPress={() => setDetails(false)} hitSlop={8}>
                  <Typography style={[styles.secondary, { color: colors.textSecondary }]}>{formatFullDate(email.receivedAt)}</Typography>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityHint={expanded ? t('reader.collapseHint') : t('reader.expandHint')}
              accessibilityActions={expanded ? [{ name: DETAILS_ACTION, label: recipientsLine }] : undefined}
              onAccessibilityAction={onHeaderAccessibilityAction}
              onAccessibilityTap={toggle}
              onPress={toggle}
              style={styles.header}
            >
              {avatar}
              <View style={styles.headerText}>
                <View style={styles.line}>
                  {email.isSeen ? null : (
                    <View accessibilityLabel={t('threads.unread')} style={[styles.unreadDot, { backgroundColor: colors.primary }]} />
                  )}
                  <Typography numberOfLines={1} style={[styles.sender, { color: colors.text, fontWeight: email.isSeen ? '600' : '700' }]}>
                    {senderName}
                  </Typography>
                  {email.isFlagged ? <Flag size={13} color={colors.warning} fill={colors.warning} /> : null}
                  <Typography style={[styles.secondary, { color: colors.textSecondary }]}>{formatListDate(email.receivedAt)}</Typography>
                </View>
                {expanded ? (
                  <Pressable onPress={() => setDetails(true)} hitSlop={TO_LINE_HIT_SLOP} style={styles.line}>
                    <Typography numberOfLines={1} style={[styles.secondary, styles.shrink, { color: colors.textSecondary }]}>
                      {recipientsLine}
                    </Typography>
                    <ChevronRight size={14} color={colors.textTertiary} />
                  </Pressable>
                ) : (
                  <Typography numberOfLines={1} style={[styles.secondary, { color: colors.textSecondary }]}>
                    {email.preview ?? ''}
                  </Typography>
                )}
              </View>
            </Pressable>
          )}
          {expanded ? (
            <>
              <View style={[styles.separator, { backgroundColor: colors.border }]} />
              <MessageBody emailId={email.id} accountId={email.accountId} />
              <View style={styles.footer}>
                <MessageMenu email={email} isLast={isLast} onAction={onMenuAction} />
              </View>
            </>
          ) : null}
        </View>
      </ReanimatedSwipeable>
    </Animated.View>
  );
}

export const MessageCard = memo(MessageCardImpl);

const styles = StyleSheet.create({
  removable: { overflow: 'hidden' },
  card: { marginHorizontal: 8, marginVertical: 4, paddingVertical: 14, gap: 14, borderRadius: NATIVE_CHROME ? 24 : 16 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16 },
  headerText: { flex: 1, gap: 3, minHeight: 44, justifyContent: 'center' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  addressLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 2 },
  label: { fontSize: 15, lineHeight: 22 },
  unreadDot: { width: 9, height: 9, borderRadius: 4.5 },
  sender: { flex: 1, fontSize: 17, lineHeight: 22 },
  shrink: { flexShrink: 1 },
  secondary: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  separator: { height: StyleSheet.hairlineWidth, marginHorizontal: 16 },
  footer: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 16 },
});
