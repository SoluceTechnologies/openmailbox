import { memo, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Pressable } from 'react-native-gesture-handler';
import { Link } from 'expo-router';
import ReanimatedSwipeable, { SwipeDirection, type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, {
  measure,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useTranslation } from 'react-i18next';
import { Ellipsis, type LucideIcon } from 'lucide-react-native';
import type { ThreadSummary } from '@openmailbox/mail-core';

import { useSettingsStore } from '@/stores/settingsStore';
import { Typography } from '@/ui/components';
import { LIQUID_GLASS, NATIVE_CHROME } from '@/ui/nativeChrome';
import { haptic } from '@/utils/haptics';

import { swipeAction, THREAD_ACTION_PRESENTATION, type ThreadActionId } from '../threadActions';

import { ThreadRow } from './ThreadRow';

const ACTION_WIDTH = 80;
const SWIPE_COLORS: Partial<Record<ThreadActionId, string>> = {
  markRead: '#109be6',
  markUnread: '#109be6',
  flag: '#ff9500',
  unflag: '#ff9500',
  remind: '#5e5ce6',
  removeReminder: '#5e5ce6',
  move: '#5856d6',
  archive: '#af52de',
  delete: '#ff3b30',
};
const FULL_SWIPE = 0.55;
const SWIPE_ACTIVATION = 24;
const CONTENT_BACK_SWIPE_ACTIVATION = 10;
export const BACK_SWIPE_EDGE = 20;
const MENU_ORDER: ThreadActionId[] = [
  'reply', 'replyAll', 'forward', 'remind', 'removeReminder', 'print', 'markRead', 'markUnread', 'flag', 'unflag',
  'move', 'categorize', 'archive', 'moveToInbox', 'junk', 'notJunk', 'delete',
];

type Side = 'left' | 'right';

interface SwipeActionItem {
  label: string;
  Icon: LucideIcon;
  color: string;
  onPress: () => void;
}

interface SwipeActionProps extends SwipeActionItem {
  side: Side;
  index: number;
  count: number;
  translation: SharedValue<number>;
  armed: SharedValue<number>;
}

function SwipeAction({ label, Icon, color, onPress, side, index, count, translation, armed }: SwipeActionProps) {
  const edge = index === count - 1;
  const position = useAnimatedStyle(() => {
    const revealed = side === 'right' ? -translation.value : translation.value;
    const slot = Math.max(revealed, count * ACTION_WIDTH) / count;
    const inset = slot * (count - index + (edge ? armed.value * (count - 1) : 0));
    return { transform: [{ translateX: side === 'right' ? -inset : inset }] };
  });
  return (
    <Animated.View style={[styles.layer, side === 'right' ? styles.trailing : styles.leading, position]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        style={[styles.action, { backgroundColor: color, alignItems: side === 'right' ? 'flex-start' : 'flex-end' }]}
      >
        <View style={styles.content}>
          <Icon size={22} color="#ffffff" />
          <Typography variant="caption" color="light" numberOfLines={1}>
            {label}
          </Typography>
        </View>
      </Pressable>
    </Animated.View>
  );
}

interface SwipeActionsProps {
  side: Side;
  items: SwipeActionItem[];
  translation: SharedValue<number>;
  hidden: boolean;
  fullSwipe: boolean;
  onArm: (side: Side | null) => void;
}

function SwipeActions({ side, items, translation, hidden, fullSwipe, onArm }: SwipeActionsProps) {
  const frame = useAnimatedRef<Animated.View>();
  const armed = useSharedValue(0);
  const width = items.length * ACTION_WIDTH;
  useAnimatedReaction(
    () => {
      const revealed = side === 'right' ? -translation.value : translation.value;
      if (!fullSwipe || revealed <= width) return false;
      const rowWidth = measure(frame)?.width;
      return rowWidth !== undefined && revealed > Math.max(rowWidth * FULL_SWIPE, width + ACTION_WIDTH / 2);
    },
    (now, before) => {
      if (before === null || now === before) return;
      armed.value = withTiming(now ? 1 : 0, { duration: 150 });
      scheduleOnRN(onArm, now ? side : null);
    },
  );
  return (
    <>
      <Animated.View ref={frame} aria-hidden={hidden} pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        {items.map((item, index) => (
          <SwipeAction key={index} {...item} side={side} index={index} count={items.length} translation={translation} armed={armed} />
        ))}
      </Animated.View>
      <View style={{ width }} />
    </>
  );
}

interface SwipeableThreadRowProps {
  thread: ThreadSummary;
  accountAccent?: string;
  canArchive: boolean;
  menuActions?: ThreadActionId[];
  onOpen: (thread: ThreadSummary) => void;
  onLongPress?: (thread: ThreadSummary) => void;
  onAction: (action: ThreadActionId, thread: ThreadSummary) => void;
  onMore: (thread: ThreadSummary) => void;
  selected?: boolean;
  showRecipients?: boolean;
  children?: ReactNode;
}

function SwipeableThreadRowImpl({ thread, accountAccent, canArchive, menuActions, onOpen, onLongPress, onAction, onMore, selected, showRecipients, children }: SwipeableThreadRowProps) {
  const { t } = useTranslation();
  const swipeable = useRef<SwipeableMethods>(null);
  const selecting = selected !== undefined;

  useEffect(() => {
    swipeable.current?.reset();
  }, [thread.key]);

  useEffect(() => {
    if (selecting) swipeable.current?.close();
  }, [selecting]);

  const swipeLeft = useSettingsStore((state) => state.swipeLeft);
  const swipeRight = useSettingsStore((state) => state.swipeRight);

  const actions = useMemo(() => {
    const close = (then: () => void) => () => {
      swipeable.current?.close();
      then();
    };
    const item = (action: ThreadActionId): SwipeActionItem => {
      const { label, Icon } = THREAD_ACTION_PRESENTATION[action];
      return { label: t(label), Icon, color: SWIPE_COLORS[action] ?? '#8e8e93', onPress: close(() => onAction(action, thread)) };
    };
    const leading = swipeAction(swipeRight, thread, canArchive);
    const trailing = swipeAction(swipeLeft, thread, canArchive);
    const flag: ThreadActionId = thread.isFlagged ? 'unflag' : 'flag';
    const left: SwipeActionItem[] = leading ? [item(leading)] : [];
    const right: SwipeActionItem[] = [
      { label: t('threads.more'), Icon: Ellipsis, color: '#8e8e93', onPress: close(() => onMore(thread)) },
      ...(trailing === flag ? [] : [item(flag)]),
      ...(trailing ? [item(trailing)] : []),
    ];
    return { left, right, fullRight: trailing !== null };
  }, [t, thread, canArchive, swipeLeft, swipeRight, onAction, onMore]);

  const fullSwipe = useRef<Side | null>(null);
  const onArm = useCallback((side: Side | null) => {
    fullSwipe.current = side;
    if (side) haptic();
  }, []);
  const onWillOpen = (direction: SwipeDirection) => {
    const side: Side = direction === SwipeDirection.RIGHT ? 'left' : 'right';
    if (fullSwipe.current === side) actions[side][actions[side].length - 1].onPress();
    else haptic();
  };

  return (
    <ReanimatedSwipeable
      ref={swipeable}
      enabled={!selecting}
      hitSlop={{ left: -BACK_SWIPE_EDGE }}
      dragOffsetFromLeftEdge={LIQUID_GLASS ? CONTENT_BACK_SWIPE_ACTIVATION : SWIPE_ACTIVATION}
      dragOffsetFromRightEdge={SWIPE_ACTIVATION}
      leftThreshold={ACTION_WIDTH / 2}
      rightThreshold={ACTION_WIDTH / 2}
      onSwipeableWillOpen={onWillOpen}
      renderLeftActions={
        actions.left.length > 0
          ? (_, translation) => (
              <SwipeActions side="left" items={actions.left} translation={translation} hidden={selecting} fullSwipe onArm={onArm} />
            )
          : undefined
      }
      renderRightActions={(_, translation) => (
        <SwipeActions
          side="right"
          items={actions.right}
          translation={translation}
          hidden={selecting}
          fullSwipe={actions.fullRight}
          onArm={onArm}
        />
      )}
    >
      {NATIVE_CHROME && menuActions ? (
        <Link href={{ pathname: '/thread/[threadId]', params: { threadId: thread.threadId, mailboxId: thread.mailboxId } }} asChild>
          <Link.Trigger>
            {children ?? <ThreadRow thread={thread} accountAccent={accountAccent} onOpen={onOpen} showRecipients={showRecipients} />}
          </Link.Trigger>
          <Link.Preview />
          <Link.Menu>
            {MENU_ORDER.filter((action) => menuActions.includes(action)).map((action) => {
              const { label, symbol, destructive } = THREAD_ACTION_PRESENTATION[action];
              return (
                <Link.MenuAction
                  key={action}
                  title={t(label)}
                  icon={symbol}
                  destructive={destructive}
                  onPress={() => onAction(action, thread)}
                />
              );
            })}
          </Link.Menu>
        </Link>
      ) : (
        children ?? (
          <ThreadRow
            thread={thread}
            accountAccent={accountAccent}
            onOpen={onOpen}
            onLongPress={selecting ? undefined : onLongPress}
            selected={selected}
            showRecipients={showRecipients}
          />
        )
      )}
    </ReanimatedSwipeable>
  );
}

export const SwipeableThreadRow = memo(SwipeableThreadRowImpl);

const styles = StyleSheet.create({
  layer: { position: 'absolute', top: 0, bottom: 0, width: '100%' },
  trailing: { left: '100%' },
  leading: { right: '100%' },
  action: { flex: 1, justifyContent: 'center' },
  content: { width: ACTION_WIDTH, alignItems: 'center', gap: 4, paddingHorizontal: 4 },
});
