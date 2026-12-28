import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import type { SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { type SharedValue } from 'react-native-reanimated';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Flag, Paperclip, Reply } from 'lucide-react-native';
import type { EmailSummary } from '@openmailbox/mail-core';

import { useBody } from '@/core/hooks';
import { ContactAvatar } from '@/features/avatars/ContactAvatar';
import { isBusinessCategory } from '@/features/avatars/isBusinessCategory';
import { MESSAGE_ACTION_PRESENTATION, readerSwipeActions, type MessageActionId } from '@/features/reader/messageActions';
import { SWIPE_COLORS, SwipeableItem, type SwipeActionItem, type SwipeItems, type VisibleInsets } from '@/features/threads/components/SwipeActions';
import type { ThreadActionId } from '@/features/threads/threadActions';
import { useRemoval } from '@/features/threads/useRemoval';
import { useSettingsStore } from '@/stores/settingsStore';
import { Typography } from '@/ui/components';
import { displayName, type MailAddress } from '@/utils/addresses';
import { formatFullDate, formatListDate } from '@/utils/dates';

import { AddressMenu } from './AddressMenu';
import { MessageBody } from './MessageBody';
import { MessageMenu } from './MessageMenu';
import { ZoomableSubject } from './ZoomableSubject';

const DETAILS_ACTION = 'details';
const CARD_INSET = 0;
const COLLAPSED_READ_OPACITY = 0.55;
const TO_LINE_HIT_SLOP = { bottom: 10 };

interface MessageCardProps {
  email: EmailSummary;
  expanded: boolean;
  isLast: boolean;
  canArchive?: boolean;
  onToggle: (emailId: string) => void;
  onAction: (action: MessageActionId, email: EmailSummary, slideAway?: () => Promise<void>) => unknown;
  onLayout?: (emailId: string, y: number, height: number) => void;
  visibleInsets?: SharedValue<VisibleInsets>;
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

function ExpandedMessage({ email }: { email: EmailSummary }) {
  const { t } = useTranslation();
  const [zoomed, setZoomed] = useState(false);
  const closeZoom = useCallback(() => setZoomed(false), []);
  const html = useBody(email.id).data?.html;
  return (
    <>
      <ZoomableSubject subject={email.subject || t('reader.noSubject')} onZoom={html ? () => setZoomed(true) : undefined} />
      <MessageBody emailId={email.id} accountId={email.accountId} zoomed={zoomed} onCloseZoom={closeZoom} />
    </>
  );
}

function MessageCardImpl({ email, expanded, isLast, canArchive = true, onToggle, onAction, onLayout, visibleInsets }: MessageCardProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const readerSwipe = useSettingsStore((state) => state.readerSwipe);
  const [details, setDetails] = useState(false);
  const swipeable = useRef<SwipeableMethods>(null);
  const { ref: removalRef, style: removalStyle, remove, restore, removing } = useRemoval(email.id);
  const sender = email.from[0];
  const senderName = displayName(sender) || t('threads.unknownSender');
  const recipients = [...email.to, ...email.cc];
  const otherRecipients = recipients.length - 1;
  const recipientNames =
    recipients.length === 0
      ? t('reader.undisclosedRecipients')
      : otherRecipients >= 1
        ? t('reader.toFirstAndMore', { first: displayName(recipients[0]), count: otherRecipients })
        : displayName(recipients[0]);
  const toLabel = t('compose.headerTo');
  const toLabelGap = toLabel.endsWith('：') ? '' : ' ';
  const showDetails = expanded && details;
  const readAction = email.isSeen ? 'markUnread' : 'markRead';
  const flagAction = email.isFlagged ? 'unflag' : 'flag';

  const removeCard = useCallback(() => {
    if (removing.current) return;
    return Promise.resolve(onAction('delete', email, () => remove('right'))).then((done) => {
      if (done !== false) return;
      restore();
      swipeable.current?.close();
    });
  }, [onAction, email, remove, restore, removing]);

  const onMenuAction = useCallback(
    (action: MessageActionId) => (action === 'delete' ? removeCard() : onAction(action, email)),
    [removeCard, onAction, email],
  );

  const rightActions = useMemo(
    () => readerSwipeActions(readerSwipe, flagAction, canArchive),
    [readerSwipe, flagAction, canArchive],
  );

  const swipeItems = useMemo((): SwipeItems => {
    const item = (action: Extract<MessageActionId, ThreadActionId>): SwipeActionItem => {
      const { label, Icon } = MESSAGE_ACTION_PRESENTATION[action];
      return {
        label: t(label),
        Icon,
        color: SWIPE_COLORS[action] ?? '#8e8e93',
        onPress: () => {
          if (removing.current) return;
          if (action !== 'delete') swipeable.current?.close();
          return onMenuAction(action);
        },
      };
    };
    return {
      left: [item(readAction)],
      right: rightActions.map(item),
      fullRight: true,
    };
  }, [t, readAction, rightActions, onMenuAction, removing]);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => onLayout?.(email.id, event.nativeEvent.layout.y, event.nativeEvent.layout.height),
    [onLayout, email.id],
  );

  const toggle = () => onToggle(email.id);
  const swipeAccessibilityActions = ([readAction, ...rightActions] as const).map((action) => ({
    name: action,
    label: t(MESSAGE_ACTION_PRESENTATION[action].label),
  }));
  const onHeaderAccessibilityAction = (event: AccessibilityActionEvent) => {
    const { actionName } = event.nativeEvent;
    if (actionName === DETAILS_ACTION) setDetails(true);
    else onMenuAction(actionName as MessageActionId);
  };

  const avatar = <ContactAvatar email={email.originalSender ?? sender?.email} name={senderName} size={40} business={isBusinessCategory(email.category)} />;

  const attachment = email.hasAttachment ? (
    <View testID="message-attachment" accessibilityLabel={t('reader.hasAttachment')}>
      <Paperclip size={14} color={colors.textTertiary} />
    </View>
  ) : null;

  const answered = email.isAnswered ? (
    <View testID="message-answered" accessible={showDetails} accessibilityLabel={t('threads.replied')} style={styles.answered}>
      <Reply size={12} color={colors.textTertiary} />
    </View>
  ) : null;

  return (
    <Animated.View ref={removalRef} style={[styles.removable, removalStyle]} onLayout={onLayout ? handleLayout : undefined}>
      <SwipeableItem itemKey={email.id} swipeableRef={swipeable} items={swipeItems} contentInset={CARD_INSET} visibleInsets={visibleInsets} hidden>
        <View testID="message-card" style={[styles.card, { backgroundColor: colors.card }]}>
          {showDetails ? (
            <View style={styles.header}>
              {answered}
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
              accessibilityActions={
                expanded ? [{ name: DETAILS_ACTION, label: `${toLabel}${toLabelGap}${recipientNames}` }, ...swipeAccessibilityActions] : swipeAccessibilityActions
              }
              onAccessibilityAction={onHeaderAccessibilityAction}
              onAccessibilityTap={toggle}
              onPress={toggle}
              style={styles.headerPressable}
            >
              <View testID="message-header" style={[styles.headerRow, { opacity: expanded || !email.isSeen ? 1 : COLLAPSED_READ_OPACITY }]}>
                {answered}
                {avatar}
                <View style={styles.headerText}>
                  <View testID="message-sender-line" style={styles.line}>
                    {email.isSeen ? null : (
                      <View accessibilityLabel={t('threads.unread')} style={[styles.unreadDot, { backgroundColor: colors.primary }]} />
                    )}
                    <Typography numberOfLines={1} style={[styles.sender, { color: colors.text, fontWeight: email.isSeen ? '600' : '700' }]}>
                      {senderName}
                    </Typography>
                    {email.isFlagged ? <Flag size={13} color={colors.warning} fill={colors.warning} /> : null}
                    <Typography style={[styles.date, { color: colors.textSecondary }]}>{formatListDate(email.receivedAt)}</Typography>
                  </View>
                  <View testID="message-second-line" style={styles.line}>
                    {expanded ? (
                      <Pressable onPress={() => setDetails(true)} hitSlop={TO_LINE_HIT_SLOP} style={[styles.line, styles.fill]}>
                        <Typography numberOfLines={1} style={[styles.secondary, styles.shrink]}>
                          <Typography style={[styles.secondary, { color: colors.text }]}>{toLabel}</Typography>{toLabelGap}
                          <Typography style={[styles.secondary, { color: colors.textSecondary }]}>{recipientNames}</Typography>
                        </Typography>
                        <ChevronRight size={14} color={colors.textTertiary} />
                      </Pressable>
                    ) : (
                      <Typography numberOfLines={1} style={[styles.secondary, styles.fill, { color: colors.textSecondary }]}>
                        {email.preview ?? ''}
                      </Typography>
                    )}
                    {attachment}
                  </View>
                </View>
              </View>
            </Pressable>
          )}
          {expanded ? (
            <>
              <View style={[styles.separator, { backgroundColor: colors.border }]} />
              <ExpandedMessage email={email} />
              <View style={styles.footer}>
                <MessageMenu email={email} isLast={isLast} onAction={onMenuAction} />
              </View>
            </>
          ) : null}
        </View>
      </SwipeableItem>
    </Animated.View>
  );
}

export const MessageCard = memo(MessageCardImpl);

export const MESSAGE_CARD_RADIUS = 10;

const styles = StyleSheet.create({
  removable: { overflow: 'hidden' },
  card: { marginHorizontal: CARD_INSET, marginVertical: 4, paddingVertical: 12, gap: 12, borderRadius: MESSAGE_CARD_RADIUS },
  headerPressable: { paddingHorizontal: 16 },
  answered: { position: 'absolute', left: -14, top: 6 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginHorizontal: 16 },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  date: { fontSize: 15, lineHeight: 22, fontWeight: '400' },
  headerText: { flex: 1, gap: 3, minHeight: 40, justifyContent: 'center' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  addressLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 2 },
  label: { fontSize: 15, lineHeight: 22 },
  unreadDot: { width: 9, height: 9, borderRadius: 4.5 },
  sender: { flex: 1, fontSize: 17, lineHeight: 22 },
  shrink: { flexShrink: 1 },
  fill: { flex: 1 },
  secondary: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  separator: { height: StyleSheet.hairlineWidth, marginHorizontal: 16 },
  footer: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 16 },
});
