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
import { useTheme } from 'expo-router';
import type { LucideIcon } from 'lucide-react-native';

import { Typography } from '@/ui/components';
import { LIQUID_GLASS } from '@/ui/nativeChrome';
import { haptic } from '@/utils/haptics';

import type { ThreadActionId } from '../threadActions';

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
const OPEN_THRESHOLD = 40;
const CIRCLE_SIZE = 50;
const SWIPE_GAP = 10;
const SLOT = CIRCLE_SIZE + SWIPE_GAP;
const CAPTION_GAP = 6;
const CAPTION_HEIGHT = 16;
const BAND_HEIGHT = CIRCLE_SIZE + CAPTION_GAP + CAPTION_HEIGHT;
const UNREVEALED_SCALE = 0.6;
const SWIPED_CORNER_RADIUS = 20;
const SWIPE_HIT_SLOP = { left: -BACK_SWIPE_EDGE };

const revealWidth = (count: number, contentInset: number) => count * SLOT + SWIPE_GAP - contentInset;

export function isFullSwipeArmed(revealed: number, rowWidth: number | undefined, width: number): boolean {
  'worklet';
  return revealed > width && rowWidth !== undefined && revealed > Math.max(rowWidth * FULL_SWIPE, width + SLOT);
}

export function visibleCentre(frameTop: number, frameHeight: number, visibleTop: number, visibleBottom: number) {
  'worklet';
  const top = Math.max(frameTop, visibleTop);
  const bottom = Math.min(frameTop + frameHeight, visibleBottom);
  const reach = Math.min(BAND_HEIGHT, frameHeight) / 2;
  return Math.min(Math.max((top + bottom) / 2 - frameTop, reach), frameHeight - reach);
}

export type Side = 'left' | 'right';

export interface VisibleInsets {
  top: number;
  bottom: number;
}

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
  index: number;
  count: number;
  width: number;
  contentInset: number;
  captionColor: string;
  translation: SharedValue<number>;
  armed: SharedValue<number>;
}

function SwipeAction({ label, Icon, color, onPress, side, index, count, width, contentInset, captionColor, translation, armed }: SwipeActionProps) {
  const edge = index === count - 1;
  const fromEdge = count - 1 - index;
  const position = useAnimatedStyle(() => {
    const revealed = side === 'right' ? -translation.value : translation.value;
    const resting = (SWIPE_GAP + CIRCLE_SIZE / 2 + fromEdge * SLOT) * (Math.max(revealed, width) / width);
    const pill = Math.max(armed.value * 2 - 1, 0);
    const centre = edge ? resting + pill * ((revealed + contentInset) / 2 - resting) : resting;
    const offset = centre + CIRCLE_SIZE / 2;
    return { transform: [{ translateX: side === 'right' ? -offset : offset }] };
  });
  const reveal = useAnimatedStyle(() => {
    const revealed = side === 'right' ? -translation.value : translation.value;
    const share = Math.min(Math.max((revealed + contentInset - SWIPE_GAP - fromEdge * SLOT) / CIRCLE_SIZE, 0), 1);
    return {
      opacity: edge ? share : share * Math.max(1 - armed.value * 2, 0),
      transform: [{ scale: UNREVEALED_SCALE + (1 - UNREVEALED_SCALE) * share }],
    };
  });
  const stretch = useAnimatedStyle(() => {
    if (!edge) return {};
    const revealed = side === 'right' ? -translation.value : translation.value;
    const pill = Math.max(armed.value * 2 - 1, 0);
    return { width: CIRCLE_SIZE + pill * Math.max(revealed + contentInset - 2 * SWIPE_GAP - CIRCLE_SIZE, 0) };
  });
  return (
    <Animated.View style={[styles.layer, side === 'right' ? styles.trailing : styles.leading, position]}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.action}>
        <Animated.View style={[styles.content, reveal]}>
          <Animated.View style={[styles.circle, { backgroundColor: color }, stretch]}>
            <Icon size={22} color="#ffffff" />
          </Animated.View>
          <Typography variant="caption" align="center" numberOfLines={1} style={[styles.caption, { color: captionColor }]}>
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
  width: number;
  contentInset: number;
  hidden: boolean;
  translation: SharedValue<number>;
  armed: SharedValue<number>;
  offset: SharedValue<number>;
}

function SwipeActionButtons({ side, items, width, contentInset, hidden, translation, armed, offset }: SwipeActionButtonsProps) {
  const { colors } = useTheme();
  const centred = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));
  return (
    <Animated.View aria-hidden={hidden} pointerEvents="box-none" style={[styles.band, centred]}>
      {items.map((item, index) => (
        <SwipeAction
          key={index}
          label={item.label}
          Icon={item.Icon}
          color={item.color}
          onPress={item.onPress}
          side={side}
          index={index}
          count={items.length}
          width={width}
          contentInset={contentInset}
          captionColor={colors.textSecondary}
          translation={translation}
          armed={armed}
        />
      ))}
    </Animated.View>
  );
}

interface SwipeActionsProps {
  side: Side;
  items: SwipeActionItem[];
  translation: SharedValue<number>;
  rowWidth: SharedValue<number>;
  contentInset: number;
  hidden: boolean;
  fullSwipe: boolean;
  mounted: boolean;
  visibleInsets?: SharedValue<VisibleInsets>;
  onArm: (side: Side | null) => void;
}

function SwipeActions({ side, items, translation, rowWidth, contentInset, hidden, fullSwipe, mounted, visibleInsets, onArm }: SwipeActionsProps) {
  const frame = useAnimatedRef<Animated.View>();
  const armed = useSharedValue(0);
  const offset = useSharedValue(0);
  const width = revealWidth(items.length, contentInset);
  const windowHeight = Dimensions.get('window').height;
  useAnimatedReaction(
    () => (side === 'right' ? -translation.value : translation.value) > 0,
    (dragging, before) => {
      if (!dragging || before) return;
      const layout = measure(frame);
      if (!layout) return;
      rowWidth.value = layout.width;
      const insets = visibleInsets?.value;
      offset.value = visibleCentre(layout.pageY, layout.height, insets?.top ?? 0, windowHeight - (insets?.bottom ?? 0)) - layout.height / 2;
    },
  );
  useAnimatedReaction(
    () => {
      const revealed = side === 'right' ? -translation.value : translation.value;
      if (!fullSwipe || revealed <= width) return false;
      const measured = measure(frame)?.width;
      if (measured !== undefined) rowWidth.value = measured;
      return isFullSwipeArmed(revealed, measured, width);
    },
    (now, before) => {
      if (now === (before ?? false)) return;
      armed.value = withTiming(now ? 1 : 0, { duration: 150 });
      scheduleOnRN(onArm, now ? side : null);
    },
  );
  return (
    <>
      <View style={{ width }} />
      <Animated.View ref={frame} collapsable={false} pointerEvents="none" style={StyleSheet.absoluteFill} />
      {mounted ? (
        <SwipeActionButtons
          side={side}
          items={items}
          width={width}
          contentInset={contentInset}
          hidden={hidden}
          translation={translation}
          armed={armed}
          offset={offset}
        />
      ) : null}
    </>
  );
}

function SwipedCornerTracker({ translation, radius }: { translation: SharedValue<number>; radius: SharedValue<number> }) {
  useAnimatedReaction(
    () => Math.min(Math.abs(translation.value), SWIPED_CORNER_RADIUS),
    (now, before) => {
      if (now !== before) radius.value = now;
    },
  );
  return null;
}

export function useSwipedCard() {
  const { colors } = useTheme();
  const radius = useSharedValue(0);
  const style = useAnimatedStyle(() => ({
    borderRadius: radius.value,
    backgroundColor: radius.value > 0 ? colors.pressed : colors.background,
  }));
  return { radius, style };
}

interface SwipeableItemProps {
  itemKey: string;
  swipeableRef: RefObject<SwipeableMethods | null>;
  items: SwipeItems;
  hidden: boolean;
  enabled?: boolean;
  contentInset?: number;
  visibleInsets?: SharedValue<VisibleInsets>;
  swipeRadius?: SharedValue<number>;
  children: ReactNode;
}

export function SwipeableItem({ itemKey, swipeableRef, items, hidden, enabled, contentInset = 0, visibleInsets, swipeRadius, children }: SwipeableItemProps) {
  const [open, setOpen] = useState<{ key: string; items: SwipeItems } | null>(null);
  const openItems = open?.key === itemKey ? open.items : null;
  const swiping = openItems !== null;
  const shown = openItems ?? items;
  const latest = useRef({ itemKey, items, shown, contentInset });
  latest.current = { itemKey, items, shown, contentInset };
  const armedSide = useRef<Side | null>(null);
  const translations = useRef<Partial<Record<Side, SharedValue<number>>>>({});
  const leftRowWidth = useSharedValue(0);
  const rightRowWidth = useSharedValue(0);

  const onOpenStartDrag = useCallback(() => setOpen({ key: latest.current.itemKey, items: latest.current.items }), []);

  const onClose = useCallback(() => {
    armedSide.current = null;
    setOpen(null);
  }, []);

  const onArm = useCallback((side: Side | null) => {
    armedSide.current = side;
    if (side) haptic();
  }, []);

  const onWillOpen = useCallback((direction: SwipeDirection) => {
    const side: Side = direction === SwipeDirection.RIGHT ? 'left' : 'right';
    const current = latest.current;
    const sideItems = current.shown[side];
    const edge = sideItems.at(-1);
    const fullSwipe = side === 'left' ? sideItems.length > 0 : current.shown.fullRight;
    const translation = translations.current[side];
    const revealed = translation ? (side === 'right' ? -translation.value : translation.value) : 0;
    const measuredWidth = (side === 'left' ? leftRowWidth : rightRowWidth).value;
    const armed =
      armedSide.current === side ||
      (fullSwipe &&
        measuredWidth > 0 &&
        isFullSwipeArmed(revealed, measuredWidth, revealWidth(sideItems.length, current.contentInset)));
    armedSide.current = null;
    if (!armed || !edge) haptic();
    else (edge.onFullSwipe ?? edge.onPress)();
  }, [leftRowWidth, rightRowWidth]);

  const renderLeftActions = useCallback(
    (_: SharedValue<number>, translation: SharedValue<number>) => {
      translations.current.left = translation;
      return (
        <SwipeActions
          side="left"
          items={shown.left}
          translation={translation}
          rowWidth={leftRowWidth}
          contentInset={contentInset}
          hidden={hidden}
          fullSwipe
          mounted={swiping}
          visibleInsets={visibleInsets}
          onArm={onArm}
        />
      );
    },
    [shown.left, leftRowWidth, contentInset, hidden, swiping, visibleInsets, onArm],
  );

  const renderRightActions = useCallback(
    (_: SharedValue<number>, translation: SharedValue<number>) => {
      translations.current.right = translation;
      return (
        <>
          {swipeRadius ? <SwipedCornerTracker translation={translation} radius={swipeRadius} /> : null}
          <SwipeActions
            side="right"
            items={shown.right}
            translation={translation}
            rowWidth={rightRowWidth}
            contentInset={contentInset}
            hidden={hidden}
            fullSwipe={shown.fullRight}
            mounted={swiping}
            visibleInsets={visibleInsets}
            onArm={onArm}
          />
        </>
      );
    },
    [swipeRadius, shown.right, rightRowWidth, shown.fullRight, contentInset, hidden, swiping, visibleInsets, onArm],
  );

  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      enabled={enabled}
      hitSlop={SWIPE_HIT_SLOP}
      dragOffsetFromLeftEdge={LIQUID_GLASS ? CONTENT_BACK_SWIPE_ACTIVATION : SWIPE_ACTIVATION}
      dragOffsetFromRightEdge={SWIPE_ACTIVATION}
      leftThreshold={OPEN_THRESHOLD}
      rightThreshold={OPEN_THRESHOLD}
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
  band: { position: 'absolute', left: 0, right: 0, top: '50%', height: BAND_HEIGHT, marginTop: -BAND_HEIGHT / 2 },
  layer: { position: 'absolute', top: 0, bottom: 0, width: CIRCLE_SIZE },
  trailing: { left: '100%' },
  leading: { right: '100%' },
  action: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  content: { alignItems: 'center', gap: CAPTION_GAP },
  circle: {
    width: CIRCLE_SIZE,
    height: CIRCLE_SIZE,
    borderRadius: CIRCLE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  caption: { width: SLOT, fontSize: 12, lineHeight: CAPTION_HEIGHT },
});
