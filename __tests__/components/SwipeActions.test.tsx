import { useRef } from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { act, screen } from '@testing-library/react-native';
import ReanimatedSwipeable, { SwipeDirection, type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import type { SharedValue } from 'react-native-reanimated';
import { Flag, Mail, Reply, Trash2 } from 'lucide-react-native';

import { SwipeableItem, visibleCentre, type SwipeActionItem, type SwipeItems, type VisibleInsets } from '@/features/threads/components/SwipeActions';
import { lightTheme } from '@/theme';
import { Typography } from '@/ui/components';

import { renderWithProviders } from '../helpers/render';

type Reaction = { prepare: () => unknown; react: (now: unknown, before: unknown) => void };

const reanimated = jest.requireMock<{
  useAnimatedReaction: (prepare: () => unknown, react: (now: unknown, before: unknown) => void) => void;
  useAnimatedStyle: (updater: () => object) => object;
  useSharedValue: (initial: unknown) => { value: unknown };
  measure: unknown;
}>('react-native-reanimated');

const action = (label: string, Icon: SwipeActionItem['Icon'], color: string): SwipeActionItem => ({ label, Icon, color, onPress: jest.fn() });

function makeItems(): SwipeItems {
  return {
    left: [action('Unread', Mail, '#109be6')],
    right: [action('Reply', Reply, '#0a84ff'), action('Flag', Flag, '#ff9500'), action('Delete', Trash2, '#ff3b30')],
    fullRight: true,
  };
}

function Item({ items, contentInset, visibleInsets }: { items: SwipeItems; contentInset?: number; visibleInsets?: SharedValue<VisibleInsets> }) {
  const swipeable = useRef<SwipeableMethods>(null);
  return (
    <SwipeableItem itemKey="item-1" swipeableRef={swipeable} items={items} hidden={false} contentInset={contentInset} visibleInsets={visibleInsets}>
      <Typography>Content</Typography>
    </SwipeableItem>
  );
}

const swipeable = () => screen.UNSAFE_getByType(ReanimatedSwipeable);
const translation = () => screen.UNSAFE_root.findAll((node) => node.props.translation !== undefined)[0].props.translation as { value: number };

function startSwipe() {
  act(() => swipeable().props.onSwipeableOpenStartDrag(SwipeDirection.LEFT));
}

function recordReactions() {
  const reactions: Reaction[] = [];
  jest.spyOn(reanimated, 'useAnimatedReaction').mockImplementation((prepare, react) => {
    reactions.push({ prepare, react });
  });
  return reactions;
}

const placeholderWidths = () =>
  screen.UNSAFE_root
    .findAll((node) => typeof node.type === 'function' && typeof node.props.onArm === 'function')
    .map((actions) => actions.findAll((node) => typeof node.props.style?.width === 'number')[0]?.props.style.width);

describe('visibleCentre', () => {
  it('centres on the whole frame when it is fully visible', () => {
    expect(visibleCentre(100, 80, 0, 800)).toBe(40);
  });

  it('centres on the part of a tall frame between the visible bounds', () => {
    expect(visibleCentre(120, 2000, 100, 760)).toBe(320);
  });

  it('centres on the visible part of a frame scrolled under the top bar', () => {
    expect(visibleCentre(-300, 1200, 100, 760)).toBe(730);
  });

  it('keeps the band inside a short frame partly under the top bar', () => {
    expect(visibleCentre(50, 100, 100, 800)).toBe(64);
  });

  it('keeps the band inside a short frame partly under the bottom toolbar', () => {
    expect(visibleCentre(700, 100, 0, 760)).toBe(36);
  });

  it('centres the band on a frame shorter than the band', () => {
    expect(visibleCentre(50, 60, 100, 800)).toBe(30);
  });
});

describe('SwipeableItem', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    reanimated.measure = undefined;
  });

  it('runs the outer action of a full swipe armed before the buttons have mounted', () => {
    const reactions = recordReactions();
    const items = makeItems();
    renderWithProviders(<Item items={items} />);
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    const [, trailing] = reactions.slice(-2);
    act(() => trailing?.react(true, false));
    act(() => swipeable().props.onSwipeableWillOpen(SwipeDirection.LEFT));
    expect(items.right[2].onPress).toHaveBeenCalledTimes(1);
  });

  it('runs a fast full swipe from live translation even before onArm runs on JS', () => {
    reanimated.measure = jest.fn(() => ({ pageY: 100, height: 80, width: 390 }));
    const reactions = recordReactions();
    const items = makeItems();
    renderWithProviders(<Item items={items} />);
    const [, , , trailing] = reactions.slice(-4);
    translation().value = -260;
    trailing.prepare();
    act(() => swipeable().props.onSwipeableWillOpen(SwipeDirection.LEFT));
    translation().value = 0;
    expect(items.right[2].onPress).toHaveBeenCalledTimes(1);
  });

  it('does not measure the row again until the swipe is past its buttons', () => {
    reanimated.measure = jest.fn(() => ({ pageY: 100, height: 80, width: 390 }));
    const reactions = recordReactions();
    renderWithProviders(<Item items={makeItems()} />);
    const [, , , trailing] = reactions.slice(-4);
    translation().value = -100;
    trailing.prepare();
    expect(reanimated.measure).not.toHaveBeenCalled();
    translation().value = -260;
    trailing.prepare();
    translation().value = 0;
    expect(reanimated.measure).toHaveBeenCalledTimes(1);
  });

  it('clears a previous arm when the swipe closes so a short swipe does not trigger it', () => {
    const reactions = recordReactions();
    const items = makeItems();
    renderWithProviders(<Item items={items} />);
    const [, trailing] = reactions.slice(-2);
    act(() => trailing?.react(true, false));
    act(() => swipeable().props.onSwipeableClose(SwipeDirection.LEFT));
    act(() => swipeable().props.onSwipeableWillOpen(SwipeDirection.LEFT));
    expect(items.right[2].onPress).not.toHaveBeenCalled();
  });

  it('never runs a full swipe when fullRight is disabled', () => {
    reanimated.measure = jest.fn(() => ({ pageY: 100, height: 80, width: 390 }));
    const reactions = recordReactions();
    const items = { ...makeItems(), fullRight: false };
    renderWithProviders(<Item items={items} />);
    const [, , , trailing] = reactions.slice(-4);
    translation().value = -320;
    trailing.prepare();
    act(() => swipeable().props.onSwipeableWillOpen(SwipeDirection.LEFT));
    translation().value = 0;
    expect(items.right[2].onPress).not.toHaveBeenCalled();
  });

  it('opens each side just wide enough for its circles, 10 pt from the content and from the edge', () => {
    renderWithProviders(<Item items={makeItems()} />);
    expect(placeholderWidths()).toEqual([70, 190]);
    screen.unmount();
    renderWithProviders(<Item items={makeItems()} contentInset={8} />);
    expect(placeholderWidths()).toEqual([62, 182]);
  });

  it('draws 50 pt circles 60 pt apart, the outer one 10 pt from the edge', () => {
    const updaters: (() => { transform?: { translateX?: number }[] })[] = [];
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      updaters.push(updater as () => { transform?: { translateX?: number }[] });
      return {};
    });
    renderWithProviders(<Item items={makeItems()} />);
    startSwipe();
    translation().value = -190;
    const offsets = updaters
      .map((updater) => updater().transform?.[0]?.translateX)
      .filter((offset): offset is number => offset !== undefined);
    translation().value = 0;
    expect(offsets.slice(-4)).toEqual([60, -180, -120, -60]);
    const circles = screen.UNSAFE_root.findAll(
      (node) => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.borderRadius === 25,
    );
    expect(circles.map((circle) => StyleSheet.flatten(circle.props.style))).toEqual(
      ['#109be6', '#0a84ff', '#ff9500', '#ff3b30'].map((backgroundColor) =>
        expect.objectContaining({ width: 50, height: 50, borderRadius: 25, backgroundColor }),
      ),
    );
  });

  it('arms past 55 % of the width or one circle beyond the open circles, whichever is further', () => {
    reanimated.measure = jest.fn(() => ({ width: 390 }));
    const armsAt = (contentInset: number | undefined, revealed: number) => {
      const reactions = recordReactions();
      renderWithProviders(<Item items={makeItems()} contentInset={contentInset} />);
      const [, leading, , trailing] = reactions.slice(-4);
      translation().value = -revealed;
      const trailingArms = trailing.prepare();
      translation().value = revealed;
      const leadingArms = leading.prepare();
      translation().value = 0;
      screen.unmount();
      jest.restoreAllMocks();
      return [leadingArms, trailingArms];
    };
    expect(armsAt(undefined, 214)).toEqual([false, false]);
    expect(armsAt(undefined, 215)).toEqual([true, false]);
    expect(armsAt(undefined, 250)).toEqual([true, false]);
    expect(armsAt(undefined, 251)).toEqual([true, true]);
    expect(armsAt(8, 214)).toEqual([false, false]);
    expect(armsAt(8, 242)).toEqual([true, false]);
    expect(armsAt(8, 243)).toEqual([true, true]);
  });

  it('captions each circle in small secondary text', () => {
    renderWithProviders(<Item items={makeItems()} />);
    startSwipe();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeOnTheScreen();
    expect(StyleSheet.flatten(screen.getByText('Delete').props.style)).toMatchObject({
      width: 60,
      fontSize: 12,
      color: lightTheme.colors.textSecondary,
    });
  });

  it('never lets two captions overlap while the outer circle stretches into a pill', () => {
    const updaters: (() => { opacity?: number; transform?: { translateX?: number }[] })[] = [];
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      updaters.push(updater as () => { opacity?: number; transform?: { translateX?: number }[] });
      return {};
    });
    renderWithProviders(<Item items={makeItems()} />);
    startSwipe();
    const trailing = updaters.slice(-9);
    const armed = screen.UNSAFE_root.findAll((node) => node.props.side === 'right' && node.props.armed !== undefined)[0].props.armed;
    const centre = (button: number) => -(trailing[button * 3]().transform?.[0]?.translateX ?? 0) - 25;
    const opacity = (button: number) => trailing[button * 3 + 1]().opacity ?? 0;
    translation().value = -250;
    for (const step of [0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 1]) {
      armed.value = step;
      for (const neighbour of [0, 1]) {
        if (opacity(neighbour) > 0) expect(Math.abs(centre(2) - centre(neighbour))).toBeGreaterThanOrEqual(60);
      }
    }
    expect([opacity(0), opacity(1), centre(2)]).toEqual([0, 0, 125]);
    translation().value = 0;
  });

  it('lays the buttons in a band one circle and caption tall instead of capping them at the window height', () => {
    renderWithProviders(<Item items={makeItems()} />);
    startSwipe();
    const bands = screen.UNSAFE_root.findAll(
      (node) => typeof node.type === 'string' && node.props.pointerEvents === 'box-none' && node.props['aria-hidden'] === false,
    );
    expect(bands).toHaveLength(2);
    for (const band of bands) {
      const style = StyleSheet.flatten(band.props.style);
      expect(style).not.toHaveProperty('maxHeight');
      expect(style).toMatchObject({ position: 'absolute', top: '50%', height: 72, marginTop: -36 });
    }
  });

  function bandOffsetAfterDrag(frame: { pageY: number; height: number }, insetsAtDrag?: VisibleInsets) {
    reanimated.measure = jest.fn(() => ({ ...frame, width: 390 }));
    const reactions = recordReactions();
    const updaters: (() => { transform?: { translateY?: number }[] })[] = [];
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      updaters.push(updater as () => { transform?: { translateY?: number }[] });
      return {};
    });
    const visibleInsets = insetsAtDrag ? ({ value: { top: 0, bottom: 0 } } as SharedValue<VisibleInsets>) : undefined;
    renderWithProviders(<Item items={makeItems()} visibleInsets={visibleInsets} />);
    if (visibleInsets && insetsAtDrag) visibleInsets.value = insetsAtDrag;
    startSwipe();
    const [, , trailingCentre] = reactions.slice(-4);
    translation().value = -30;
    trailingCentre.react(trailingCentre.prepare(), false);
    trailingCentre.react(trailingCentre.prepare(), true);
    translation().value = 0;
    const offsets = updaters.map((updater) => updater().transform?.[0]?.translateY).filter((offset) => offset !== undefined);
    return { offset: offsets.at(-1), measures: (reanimated.measure as jest.Mock).mock.calls.length };
  }

  it('centres the buttons on the visible part of a tall item from the insets of the moment the drag leaves rest, measured once', () => {
    const windowHeight = Dimensions.get('window').height;
    const { offset, measures } = bandOffsetAfterDrag({ pageY: -300, height: 1200 }, { top: 100, bottom: windowHeight - 760 });
    expect(offset).toBe(130);
    expect(measures).toBe(1);
  });

  it('keeps the buttons centred on an item without visible insets', () => {
    expect(bandOffsetAfterDrag({ pageY: 300, height: 88 }).offset).toBe(0);
  });
});
