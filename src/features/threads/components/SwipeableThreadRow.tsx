import { memo, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import { Link } from 'expo-router';
import type { SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { Ellipsis } from 'lucide-react-native';
import type { ThreadSummary } from '@openmailbox/mail-core';

import { useSettingsStore } from '@/stores/settingsStore';
import { NATIVE_CHROME } from '@/ui/nativeChrome';

import { swipeAction, THREAD_ACTION_PRESENTATION, type ThreadActionId } from '../threadActions';
import { useRemoval } from '../useRemoval';

import { SWIPE_COLORS, SwipeableItem, useSwipedCard, type Side, type SwipeActionItem, type SwipeItems } from './SwipeActions';
import { ThreadRow, type RowSurface } from './ThreadRow';

export { BACK_SWIPE_EDGE } from './SwipeActions';

const MENU_ORDER: ThreadActionId[] = [
  'reply', 'replyAll', 'forward', 'remind', 'removeReminder', 'snooze', 'unsnooze', 'print', 'markRead', 'markUnread', 'flag', 'unflag',
  'move', 'categorize', 'archive', 'moveToInbox', 'junk', 'notJunk', 'delete',
];
const REMOVING_ACTIONS: ThreadActionId[] = ['delete', 'archive', 'moveToInbox', 'junk', 'notJunk'];

interface SwipeableThreadRowProps {
  thread: ThreadSummary;
  accountAccent?: string;
  canArchive: boolean;
  canSnooze?: boolean;
  menuActions?: ThreadActionId[];
  onOpen: (thread: ThreadSummary) => void;
  onLongPress?: (thread: ThreadSummary) => void;
  onAction: (action: ThreadActionId, thread: ThreadSummary, slideAway?: () => Promise<void>) => unknown;
  onMore: (thread: ThreadSummary) => void;
  selected?: boolean;
  showRecipients?: boolean;
  unified?: boolean;
  children?: (surface: RowSurface) => ReactNode;
}

function SwipeableThreadRowImpl({ thread, accountAccent, canArchive, canSnooze, menuActions, onOpen, onLongPress, onAction, onMore, selected, showRecipients, unified, children }: SwipeableThreadRowProps) {
  const { t } = useTranslation();
  const swipeable = useRef<SwipeableMethods>(null);
  const selecting = selected !== undefined;
  const { ref: removalRef, style: removalStyle, remove, restore, removing } = useRemoval(thread.key);
  const swipedCard = useSwipedCard();

  useEffect(() => {
    swipeable.current?.reset();
  }, [thread.key]);

  useEffect(() => {
    if (selecting) swipeable.current?.close();
  }, [selecting]);

  const swipeLeft = useSettingsStore((state) => state.swipeLeft);
  const swipeRight = useSettingsStore((state) => state.swipeRight);

  const actions = useMemo((): SwipeItems => {
    const close = (then: () => unknown) => () => {
      if (removing.current) return;
      swipeable.current?.close();
      then();
    };
    const removeRow = (side: Side, action: ThreadActionId) => () => {
      if (removing.current) return;
      return Promise.resolve(onAction(action, thread, () => remove(side))).then((done) => {
        if (done !== false) return;
        restore();
        swipeable.current?.close();
      });
    };
    const item = (action: ThreadActionId, side?: Side): SwipeActionItem => {
      const { label, Icon } = THREAD_ACTION_PRESENTATION[action];
      return {
        label: t(label),
        Icon,
        color: SWIPE_COLORS[action] ?? '#8e8e93',
        onPress: close(() => onAction(action, thread)),
        onFullSwipe: side && REMOVING_ACTIONS.includes(action) ? removeRow(side, action) : undefined,
      };
    };
    const leading = swipeAction(swipeRight, thread, canArchive, canSnooze);
    const trailing = swipeAction(swipeLeft, thread, canArchive, canSnooze);
    const flag: ThreadActionId = thread.isFlagged ? 'unflag' : 'flag';
    return {
      left: leading ? [item(leading, 'left')] : [],
      right: [
        { label: t('threads.more'), Icon: Ellipsis, color: '#8e8e93', onPress: close(() => onMore(thread)) },
        ...(trailing === flag ? [] : [item(flag)]),
        ...(trailing ? [item(trailing, 'right')] : []),
      ],
      fullRight: trailing !== null,
    };
  }, [t, thread, canArchive, swipeLeft, swipeRight, onAction, onMore, remove, restore, removing]);

  const surface = useMemo((): RowSurface => {
    if (selecting) return { style: swipedCard.style };
    const items = [...actions.left, ...actions.right];
    return {
      style: swipedCard.style,
      accessibilityActions: items.map(({ label }) => ({ name: label, label })),
      onAccessibilityAction: (event) => {
        const item = items.find(({ label }) => label === event.nativeEvent.actionName);
        if (item) (item.onFullSwipe ?? item.onPress)();
      },
    };
  }, [selecting, actions, swipedCard.style]);

  return (
    <Animated.View ref={removalRef} style={[styles.removable, removalStyle]}>
      <SwipeableItem
        itemKey={thread.key}
        swipeableRef={swipeable}
        items={actions}
        swipeRadius={swipedCard.radius}
        hidden={selecting}
        enabled={!selecting}
      >
        {NATIVE_CHROME && menuActions ? (
          <Link
            href={{
              pathname: '/thread/[threadId]',
              params: { threadId: thread.threadId, mailboxId: thread.mailboxId, ...(unified ? { unified: '1' } : {}) },
            }}
            asChild
          >
            <Link.Trigger>
              {children?.(surface) ?? (
                <ThreadRow thread={thread} surface={surface} accountAccent={accountAccent} onOpen={onOpen} showRecipients={showRecipients} />
              )}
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
          children?.(surface) ?? (
            <ThreadRow
              thread={thread}
              surface={surface}
              accountAccent={accountAccent}
              onOpen={onOpen}
              onLongPress={selecting ? undefined : onLongPress}
              selected={selected}
              showRecipients={showRecipients}
            />
          )
        )}
      </SwipeableItem>
    </Animated.View>
  );
}

export const SwipeableThreadRow = memo(SwipeableThreadRowImpl);

const styles = StyleSheet.create({
  removable: { overflow: 'hidden' },
});
