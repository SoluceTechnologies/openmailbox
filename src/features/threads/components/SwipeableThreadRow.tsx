import { memo, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import { Link } from 'expo-router';
import ReanimatedSwipeable, { SwipeDirection, type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { Ellipsis } from 'lucide-react-native';
import type { ThreadSummary } from '@openmailbox/mail-core';

import { useSettingsStore } from '@/stores/settingsStore';
import { LIQUID_GLASS, NATIVE_CHROME } from '@/ui/nativeChrome';
import { haptic } from '@/utils/haptics';

import { swipeAction, THREAD_ACTION_PRESENTATION, type ThreadActionId } from '../threadActions';
import { useRemoval } from '../useRemoval';

import {
  ACTION_WIDTH,
  BACK_SWIPE_EDGE,
  CONTENT_BACK_SWIPE_ACTIVATION,
  SWIPE_ACTIVATION,
  SWIPE_COLORS,
  SwipeActions,
  type Side,
  type SwipeActionItem,
} from './SwipeActions';
import { ThreadRow } from './ThreadRow';

export { BACK_SWIPE_EDGE } from './SwipeActions';

const MENU_ORDER: ThreadActionId[] = [
  'reply', 'replyAll', 'forward', 'remind', 'removeReminder', 'print', 'markRead', 'markUnread', 'flag', 'unflag',
  'move', 'categorize', 'archive', 'moveToInbox', 'junk', 'notJunk', 'delete',
];
const REMOVING_ACTIONS: ThreadActionId[] = ['delete', 'archive', 'moveToInbox', 'junk', 'notJunk'];

interface SwipeableThreadRowProps {
  thread: ThreadSummary;
  accountAccent?: string;
  canArchive: boolean;
  menuActions?: ThreadActionId[];
  onOpen: (thread: ThreadSummary) => void;
  onLongPress?: (thread: ThreadSummary) => void;
  onAction: (action: ThreadActionId, thread: ThreadSummary) => unknown;
  onMore: (thread: ThreadSummary) => void;
  selected?: boolean;
  showRecipients?: boolean;
  children?: ReactNode;
}

function SwipeableThreadRowImpl({ thread, accountAccent, canArchive, menuActions, onOpen, onLongPress, onAction, onMore, selected, showRecipients, children }: SwipeableThreadRowProps) {
  const { t } = useTranslation();
  const swipeable = useRef<SwipeableMethods>(null);
  const selecting = selected !== undefined;
  const { style: removalStyle, onLayout: onRemovalLayout, remove } = useRemoval(thread.key);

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
    return { left, right, fullRight: trailing !== null, outer: { left: leading, right: trailing } };
  }, [t, thread, canArchive, swipeLeft, swipeRight, onAction, onMore]);

  const fullSwipe = useRef<Side | null>(null);
  const onArm = useCallback((side: Side | null) => {
    fullSwipe.current = side;
    if (side) haptic();
  }, []);
  const onWillOpen = (direction: SwipeDirection) => {
    const side: Side = direction === SwipeDirection.RIGHT ? 'left' : 'right';
    const outer = actions.outer[side];
    if (fullSwipe.current !== side || !outer) haptic();
    else if (REMOVING_ACTIONS.includes(outer)) remove(side, () => onAction(outer, thread));
    else actions[side][actions[side].length - 1].onPress();
  };

  return (
    <Animated.View style={[styles.removable, removalStyle]} onLayout={onRemovalLayout}>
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
                <SwipeActions side="left" items={actions.left} translation={translation} shape="block" hidden={selecting} fullSwipe onArm={onArm} />
              )
            : undefined
        }
        renderRightActions={(_, translation) => (
          <SwipeActions
            side="right"
            items={actions.right}
            translation={translation}
            shape="block"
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
    </Animated.View>
  );
}

export const SwipeableThreadRow = memo(SwipeableThreadRowImpl);

const styles = StyleSheet.create({
  removable: { overflow: 'hidden' },
});
