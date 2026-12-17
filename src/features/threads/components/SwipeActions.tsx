import { useCallback, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Dimensions, StyleSheet, View } from 'react-native';
import { Pressable } from 'react-native-gesture-handler';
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
import type { LucideIcon } from 'lucide-react-native';

import { Typography } from '@/ui/components';
import { LIQUID_GLASS } from '@/ui/nativeChrome';
import { haptic } from '@/utils/haptics';

import type { ThreadActionId } from '../threadActions';

export const ACTION_WIDTH = 80;
export const SWIPE_COLORS: Partial<Record<ThreadActionId, string>> = {
  reply: '#0a84ff',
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
export const SWIPE_ACTIVATION = 24;
export const CONTENT_BACK_SWIPE_ACTIVATION = 10;
export const BACK_SWIPE_EDGE = 20;
const CIRCLE_SIZE = 52;
const UNREVEALED_SCALE = 0.6;
const SWIPE_HIT_SLOP = { left: -BACK_SWIPE_EDGE };

export type Side = 'left' | 'right';

export interface SwipeActionItem {
  label: string;
  Icon: LucideIcon;
  color: string;
  onPress: () => unknown;
  onFullSwipe?: () => unknown;
}

export interface SwipeItems {
  left: SwipeActionItem[];
  right: SwipeActionItem[];
  fullRight: boolean;
}

interface SwipeActionProps extends Omit<SwipeActionItem, 'onFullSwipe'> {
  side: Side;
  shape: 'block' | 'circle';
  index: number;
  count: number;
  translation: SharedValue<number>;
  armed: SharedValue<number>;
}

function SwipeAction({ label, Icon, color, onPress, side, shape, index, count, translation, armed }: SwipeActionProps) {
  const edge = index === count - 1;
  const circle = shape === 'circle';
  const position = useAnimatedStyle(() => {
    const revealed = side === 'right' ? -translation.value : translation.value;
    const slot = Math.max(revealed, count * ACTION_WIDTH) / count;
    const inset = slot * (count - index + (edge ? armed.value * (count - 1) : 0));
    return { transform: [{ translateX: side === 'right' ? -inset : inset }] };
  });
  const reveal = useAnimatedStyle(() => {
    const revealed = side === 'right' ? -translation.value : translation.value;
    const share = Math.min(Math.max(revealed / ACTION_WIDTH - (count - 1 - index), 0), 1);
    return {
      opacity: edge ? share : share * (1 - armed.value),
      transform: [{ scale: UNREVEALED_SCALE + (1 - UNREVEALED_SCALE) * share }],
    };
  });
  const stretch = useAnimatedStyle(() => {
    if (!circle || !edge) return {};
    const revealed = side === 'right' ? -translation.value : translation.value;
    return { width: ACTION_WIDTH + armed.value * Math.max(revealed - ACTION_WIDTH, 0) };
  });
  return (
    <Animated.View style={[styles.layer, side === 'right' ? styles.trailing : styles.leading, position]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        style={[styles.action, !circle && { backgroundColor: color }, { alignItems: side === 'right' ? 'flex-start' : 'flex-end' }]}
      >
        <Animated.View style={[circle ? styles.circleContent : styles.content, reveal, stretch]}>
          {circle ? (
            <View style={[styles.circle, { backgroundColor: color }]}>
              <Icon size={24} color="#ffffff" />
            </View>
          ) : (
            <Icon size={22} color="#ffffff" />
          )}
          <Typography variant="caption" color={circle ? 'secondary' : 'light'} numberOfLines={1}>
            {label}
          </Typography>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

interface SwipeActionButtonsProps {
  side: Side;
  items: SwipeActionItem[];
  translation: SharedValue<number>;
  shape: 'block' | 'circle';
  hidden: boolean;
  fullSwipe: boolean;
  onArm: (side: Side | null) => void;
}

function SwipeActions({ mounted, ...buttons }: SwipeActionButtonsProps & { mounted: boolean }) {
  const { items, shape } = buttons;
  return (
    <>
      <View style={{ width: items.length * ACTION_WIDTH, backgroundColor: shape === 'block' ? items.at(-1)?.color : undefined }} />
      {mounted ? <SwipeActionButtons {...buttons} /> : null}
    </>
  );
}

function SwipeActionButtons({ side, items, translation, shape, hidden, fullSwipe, onArm }: SwipeActionButtonsProps) {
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
      if (now === (before ?? false)) return;
      armed.value = withTiming(now ? 1 : 0, { duration: 150 });
      scheduleOnRN(onArm, now ? side : null);
    },
  );
  return (
    <Animated.View ref={frame} aria-hidden={hidden} pointerEvents="box-none" style={[StyleSheet.absoluteFill, shape === 'circle' && { maxHeight: Dimensions.get('window').height }]}>
      {items.map((item, index) => (
        <SwipeAction
          key={index}
          label={item.label}
          Icon={item.Icon}
          color={item.color}
          onPress={item.onPress}
          side={side}
          shape={shape}
          index={index}
          count={items.length}
          translation={translation}
          armed={armed}
        />
      ))}
    </Animated.View>
  );
}

interface SwipeableItemProps {
  itemKey: string;
  swipeableRef: RefObject<SwipeableMethods | null>;
  items: SwipeItems;
  shape: 'block' | 'circle';
  hidden: boolean;
  enabled?: boolean;
  children: ReactNode;
}

export function SwipeableItem({ itemKey, swipeableRef, items, shape, hidden, enabled, children }: SwipeableItemProps) {
  const [open, setOpen] = useState<{ key: string; items: SwipeItems } | null>(null);
  const openItems = open?.key === itemKey ? open.items : null;
  const swiping = openItems !== null;
  const shown = openItems ?? items;
  const latest = useRef({ itemKey, items, shown });
  latest.current = { itemKey, items, shown };
  const armedSide = useRef<Side | null>(null);

  const onOpenStartDrag = useCallback(() => {
    armedSide.current = null;
    setOpen({ key: latest.current.itemKey, items: latest.current.items });
  }, []);

  const onClose = useCallback(() => setOpen(null), []);

  const onArm = useCallback((side: Side | null) => {
    armedSide.current = side;
    if (side) haptic();
  }, []);

  const onWillOpen = useCallback((direction: SwipeDirection) => {
    const side: Side = direction === SwipeDirection.RIGHT ? 'left' : 'right';
    const edge = latest.current.shown[side].at(-1);
    if (armedSide.current !== side || !edge) haptic();
    else (edge.onFullSwipe ?? edge.onPress)();
  }, []);

  const renderLeftActions = useCallback(
    (_: SharedValue<number>, translation: SharedValue<number>) => (
      <SwipeActions side="left" items={shown.left} translation={translation} shape={shape} hidden={hidden} fullSwipe onArm={onArm} mounted={swiping} />
    ),
    [shown.left, shape, hidden, onArm, swiping],
  );

  const renderRightActions = useCallback(
    (_: SharedValue<number>, translation: SharedValue<number>) => (
      <SwipeActions
        side="right"
        items={shown.right}
        translation={translation}
        shape={shape}
        hidden={hidden}
        fullSwipe={shown.fullRight}
        onArm={onArm}
        mounted={swiping}
      />
    ),
    [shown.right, shown.fullRight, shape, hidden, onArm, swiping],
  );

  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      enabled={enabled}
      hitSlop={SWIPE_HIT_SLOP}
      dragOffsetFromLeftEdge={LIQUID_GLASS ? CONTENT_BACK_SWIPE_ACTIVATION : SWIPE_ACTIVATION}
      dragOffsetFromRightEdge={SWIPE_ACTIVATION}
      leftThreshold={ACTION_WIDTH / 2}
      rightThreshold={ACTION_WIDTH / 2}
      onSwipeableOpenStartDrag={onOpenStartDrag}
      onSwipeableClose={onClose}
      onSwipeableWillOpen={onWillOpen}
      renderLeftActions={shown.left.length > 0 ? renderLeftActions : undefined}
      renderRightActions={renderRightActions}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', top: 0, bottom: 0, width: '100%' },
  trailing: { left: '100%' },
  leading: { right: '100%' },
  action: { flex: 1, justifyContent: 'center' },
  content: { width: ACTION_WIDTH, alignItems: 'center', gap: 4, paddingHorizontal: 4 },
  circleContent: { width: ACTION_WIDTH, alignItems: 'center', gap: 6 },
  circle: {
    alignSelf: 'stretch',
    height: CIRCLE_SIZE,
    marginHorizontal: (ACTION_WIDTH - CIRCLE_SIZE) / 2,
    borderRadius: CIRCLE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
