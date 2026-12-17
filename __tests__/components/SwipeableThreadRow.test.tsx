import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import ReanimatedSwipeable, { SwipeDirection } from 'react-native-gesture-handler/ReanimatedSwipeable';
import type { ThreadSummary } from '@openmailbox/mail-core';

import { SWIPE_COLORS } from '@/features/threads/components/SwipeActions';
import { SwipeableThreadRow } from '@/features/threads/components/SwipeableThreadRow';
import { useSettingsStore } from '@/stores/settingsStore';
import { lightTheme } from '@/theme';
import i18n from '@/utils/i18n';

import { makeEmail, makeThread, NOW } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

jest.mock('@/features/avatars/avatarCache', () => ({ cachedAvatar: jest.fn(() => null), loadAvatar: jest.fn(async () => null) }));

const reanimated = jest.requireMock<{
  useAnimatedReaction: (prepare: () => unknown, react: (now: unknown, before: unknown) => void) => void;
  useSharedValue: (initial: unknown) => { value: unknown };
  useAnimatedStyle: (updater: () => object) => object;
  withTiming: (target: number, config?: object, callback?: (finished: boolean) => void) => number;
}>('react-native-reanimated');
const { swipeableMethods } = jest.requireMock<{ swipeableMethods: { close: jest.Mock } }>('react-native-gesture-handler/ReanimatedSwipeable');

type SlideAway = () => Promise<void>;
const slidingAway = () => jest.fn((_action: string, _thread: ThreadSummary, slideAway?: SlideAway) => slideAway?.());

function holdTimingCallbacks() {
  const pending: ((finished: boolean) => void)[] = [];
  jest.spyOn(reanimated, 'withTiming').mockImplementation((target, _config, callback) => {
    if (callback) pending.push(callback);
    return target;
  });
  return () => {
    while (pending.length > 0) act(() => pending.shift()?.(true));
  };
}

const swipeable = () => screen.UNSAFE_getByType(ReanimatedSwipeable);

function startSwipe() {
  act(() => swipeable().props.onSwipeableOpenStartDrag?.(SwipeDirection.LEFT));
}

function closeSwipe() {
  act(() => swipeable().props.onSwipeableClose?.(SwipeDirection.LEFT));
}

const placeholderStyles = () =>
  screen.UNSAFE_root
    .findAll((node) => typeof node.type === 'function' && typeof node.props.onArm === 'function')
    .map((actions) => actions.findAll((node) => typeof node.props.style?.width === 'number')[0]?.props.style);

function swipeFully(side: 'left' | 'right') {
  const actions = screen.UNSAFE_getAllByProps({ side }).find((node) => node.props.onArm);
  act(() => actions?.props.onArm(side));
  act(() => swipeable().props.onSwipeableWillOpen(side === 'right' ? SwipeDirection.LEFT : SwipeDirection.RIGHT));
}

function setup(overrides: { canArchive?: boolean; flagged?: boolean; onAction?: jest.Mock } = {}) {
  const thread = makeThread({ isFlagged: overrides.flagged ?? false });
  const onAction = overrides.onAction ?? jest.fn();
  const onMore = jest.fn();
  renderWithProviders(
    <SwipeableThreadRow
      thread={thread}
      canArchive={overrides.canArchive ?? true}
      onOpen={jest.fn()}
      onAction={onAction}
      onMore={onMore}
    />,
  );
  return { thread, onAction, onMore };
}

describe('SwipeableThreadRow', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW });
    await i18n.changeLanguage('en');
  });
  afterAll(() => jest.useRealTimers());

  beforeEach(() => {
    useSettingsStore.setState({ swipeLeft: 'archive', swipeRight: 'read' });
    swipeableMethods.close.mockClear();
  });
  afterEach(() => jest.restoreAllMocks());

  it('asks for no layout callback while the row sits in the list', () => {
    setup();
    expect(screen.UNSAFE_root.findAll((node) => node.props.onLayout !== undefined).length).toBe(0);
  });

  it('marks an unread thread as read from the leading swipe', () => {
    const { thread, onAction } = setup();
    startSwipe();
    fireEvent.press(screen.getByRole('button', { name: 'Read' }));
    expect(onAction).toHaveBeenCalledWith('markRead', thread);
  });

  it('offers More, Flag and Archive on the trailing swipe', () => {
    const { thread, onAction, onMore } = setup();
    startSwipe();
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    fireEvent.press(screen.getByRole('button', { name: 'Flag' }));
    fireEvent.press(screen.getByRole('button', { name: 'Archive' }));
    expect(onMore).toHaveBeenCalledWith(thread);
    expect(onAction.mock.calls).toEqual([
      ['flag', thread],
      ['archive', thread],
    ]);
  });

  it('offers Unflag on a flagged thread and Delete when there is no archive', () => {
    const { thread, onAction } = setup({ canArchive: false, flagged: true });
    startSwipe();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Unflag' }));
    fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(onAction.mock.calls).toEqual([
      ['unflag', thread],
      ['delete', thread],
    ]);
  });

  it('runs the edge action only when a swipe is released past the full swipe point', () => {
    const { thread, onAction } = setup();
    const swipeable = screen.UNSAFE_getByType(ReanimatedSwipeable);
    const arm = (side: 'left' | 'right' | null) => {
      const actions = screen.UNSAFE_getAllByProps({ side: side ?? 'right' }).find((node) => node.props.onArm);
      act(() => actions?.props.onArm(side));
    };
    act(() => swipeable.props.onSwipeableWillOpen(SwipeDirection.LEFT));
    expect(onAction).not.toHaveBeenCalled();
    arm('right');
    act(() => swipeable.props.onSwipeableWillOpen(SwipeDirection.LEFT));
    arm('left');
    act(() => swipeable.props.onSwipeableWillOpen(SwipeDirection.RIGHT));
    arm(null);
    act(() => swipeable.props.onSwipeableWillOpen(SwipeDirection.RIGHT));
    expect(onAction.mock.calls).toEqual([
      ['archive', thread, expect.any(Function)],
      ['markRead', thread],
    ]);
  });

  it('deletes from the trailing swipe when Delete is chosen, even with an archive', () => {
    useSettingsStore.setState({ swipeLeft: 'delete' });
    const { thread, onAction } = setup();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    startSwipe();
    fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(onAction).toHaveBeenCalledWith('delete', thread);
  });

  it('runs the chosen action from a full swipe on either side', () => {
    useSettingsStore.setState({ swipeLeft: 'move', swipeRight: 'flag' });
    const { thread, onAction } = setup();
    const swipeable = screen.UNSAFE_getByType(ReanimatedSwipeable);
    const sides = screen.UNSAFE_getAllByProps({ fullSwipe: true });
    act(() => sides.find((node) => node.props.side === 'right')?.props.onArm('right'));
    act(() => swipeable.props.onSwipeableWillOpen(SwipeDirection.LEFT));
    act(() => sides.find((node) => node.props.side === 'left')?.props.onArm('left'));
    act(() => swipeable.props.onSwipeableWillOpen(SwipeDirection.RIGHT));
    expect(onAction.mock.calls).toEqual([
      ['move', thread],
      ['flag', thread],
    ]);
  });

  it('lets a removing full swipe slide the row away and collapse it before the thread leaves', async () => {
    useSettingsStore.setState({ swipeLeft: 'delete' });
    const finishAnimations = holdTimingCallbacks();
    const removed = jest.fn();
    const { thread, onAction } = setup({
      onAction: jest.fn(async (_action: string, _thread: ThreadSummary, slideAway?: SlideAway) => {
        await slideAway?.();
        removed();
      }),
    });
    startSwipe();
    swipeFully('right');
    expect(onAction.mock.calls).toEqual([['delete', thread, expect.any(Function)]]);
    await act(async () => undefined);
    expect(removed).not.toHaveBeenCalled();
    finishAnimations();
    await act(async () => undefined);
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it('runs a full swipe that keeps the row at once', () => {
    useSettingsStore.setState({ swipeLeft: 'flag' });
    holdTimingCallbacks();
    const { thread, onAction } = setup();
    startSwipe();
    swipeFully('right');
    expect(onAction.mock.calls).toEqual([['flag', thread]]);
  });

  it('asks before the row slides away and only closes the swipe when the delete is cancelled', async () => {
    useSettingsStore.setState({ swipeLeft: 'delete' });
    const timing = jest.spyOn(reanimated, 'withTiming');
    const { thread, onAction } = setup({ onAction: jest.fn(async () => false) });
    startSwipe();
    swipeFully('right');
    await act(async () => undefined);
    expect(onAction).toHaveBeenCalledWith('delete', thread, expect.any(Function));
    expect(timing).not.toHaveBeenCalled();
    expect(swipeableMethods.close).toHaveBeenCalled();
  });

  it('brings the row back closed when the delete fails after it slid away', async () => {
    useSettingsStore.setState({ swipeLeft: 'delete' });
    const animatedStyles: (() => object)[] = [];
    jest.spyOn(reanimated, 'useSharedValue').mockImplementation((initial) => useState(() => ({ value: initial }))[0]);
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      animatedStyles.push(updater);
      return {};
    });
    setup({
      onAction: jest.fn(async (_action: string, _thread: ThreadSummary, slideAway?: SlideAway) => {
        await slideAway?.();
        return false;
      }),
    });
    startSwipe();
    swipeFully('right');
    await act(async () => undefined);
    const removalStyle = animatedStyles.map((updater) => updater()).findLast((style) => 'height' in style);
    expect(removalStyle).toEqual({ height: 'auto', transform: [{ translateX: 0 }] });
    expect(swipeableMethods.close).toHaveBeenCalled();
  });

  it('ignores the swipe buttons while the row slides away', () => {
    const finishAnimations = holdTimingCallbacks();
    const { onAction, onMore } = setup({ onAction: slidingAway() });
    startSwipe();
    swipeFully('right');
    fireEvent.press(screen.getByRole('button', { name: 'Archive' }));
    fireEvent.press(screen.getByRole('button', { name: 'Flag' }));
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    finishAnimations();
    expect(onAction.mock.calls.map(([action]) => action)).toEqual(['archive']);
    expect(onMore).not.toHaveBeenCalled();
  });

  it('keeps a pressed or fully swiped action on its button until the row has closed', () => {
    const thread = makeThread();
    const onAction = jest.fn();
    const row = (shown: ThreadSummary) => (
      <SwipeableThreadRow thread={shown} canArchive onOpen={jest.fn()} onAction={onAction} onMore={jest.fn()} />
    );
    const { rerender } = renderWithProviders(row(thread));
    startSwipe();
    swipeFully('left');
    rerender(row({ ...thread, unreadCount: 0 }));
    expect(screen.getByRole('button', { name: 'Read' })).toBeOnTheScreen();
    closeSwipe();
    startSwipe();
    expect(screen.getByRole('button', { name: 'Unread' })).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Flag' }));
    rerender(row({ ...thread, unreadCount: 0, isFlagged: true }));
    expect(screen.getByRole('button', { name: 'Flag' })).toBeOnTheScreen();
    closeSwipe();
    startSwipe();
    expect(screen.getByRole('button', { name: 'Unflag' })).toBeOnTheScreen();
    expect(onAction.mock.calls).toEqual([
      ['markRead', thread],
      ['flag', { ...thread, unreadCount: 0 }],
    ]);
  });

  it('mounts the swipe buttons only from the start of a drag until the row has closed', () => {
    setup();
    expect(screen.queryByRole('button', { name: 'Read' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    startSwipe();
    expect(screen.getByRole('button', { name: 'Read' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeOnTheScreen();
    closeSwipe();
    expect(screen.queryByRole('button', { name: 'Read' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  });

  it('shows the row actions as round buttons in the swipe colours', () => {
    setup();
    startSwipe();
    const circles = screen.UNSAFE_root.findAll(
      (node) => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.borderRadius === 25,
    );
    expect(circles.map((circle) => StyleSheet.flatten(circle.props.style).backgroundColor)).toEqual([
      SWIPE_COLORS.markRead,
      '#8e8e93',
      SWIPE_COLORS.flag,
      SWIPE_COLORS.archive,
    ]);
    expect(placeholderStyles().map((style) => style.width)).toEqual([70, 190]);
  });

  it('turns the swiped row into a gray rounded card without clipping its separator', () => {
    jest.spyOn(reanimated, 'useSharedValue').mockImplementation((initial) => useState(() => ({ value: initial }))[0]);
    const animatedStyles: (() => Record<string, unknown>)[] = [];
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      animatedStyles.push(updater as () => Record<string, unknown>);
      return {};
    });
    const reactions: { prepare: () => unknown; react: (now: unknown, before: unknown) => void }[] = [];
    jest.spyOn(reanimated, 'useAnimatedReaction').mockImplementation((prepare, react) => {
      reactions.push({ prepare, react });
    });
    setup();
    const translation = screen.UNSAFE_root.findAll((node) => node.props.translation !== undefined)[0].props.translation;
    const cardStyle = () => animatedStyles.map((updater) => updater()).findLast((style) => 'borderRadius' in style);
    const radiusAt = (offset: number) => {
      translation.value = offset;
      const radii = reactions.map(({ prepare }) => prepare()).filter((value) => typeof value === 'number');
      translation.value = 0;
      return radii.at(-1);
    };
    const row = screen.getAllByRole('button').find((button) => /Lancement du projet Atlas/.test(button.props.accessibilityLabel ?? ''));
    expect(StyleSheet.flatten(row?.props.style).backgroundColor).toBe('transparent');
    expect(
      swipeable().findAll((node) => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.overflow === 'hidden'),
    ).toHaveLength(0);
    expect(cardStyle()).toEqual({ borderRadius: 0, backgroundColor: lightTheme.colors.background });
    expect(radiusAt(0)).toBe(0);
    expect(radiusAt(-6)).toBe(6);
    expect(radiusAt(-120)).toBe(20);
    expect(radiusAt(70)).toBe(20);
    const corners = reactions.findLast(({ prepare }) => {
      translation.value = -120;
      const radius = prepare();
      translation.value = 0;
      return radius === 20;
    });
    act(() => corners?.react(20, 0));
    expect(cardStyle()).toEqual({ borderRadius: 20, backgroundColor: lightTheme.colors.pressed });
  });

  it('offers the swipe actions to screen readers on the row', () => {
    const { thread, onAction, onMore } = setup();
    const row = screen.getAllByRole('button').find((button) => /Lancement du projet Atlas/.test(button.props.accessibilityLabel ?? ''))!;
    const actions: { name: string; label: string }[] = row.props.accessibilityActions;
    expect(actions.map(({ label }) => label)).toEqual(['Read', 'More', 'Flag', 'Archive']);
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    for (const label of ['Read', 'More', 'Flag', 'Archive']) {
      const actionName = actions.find((action) => action.label === label)!.name;
      fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName } });
    }
    expect(onMore).toHaveBeenCalledWith(thread);
    expect(onAction.mock.calls).toEqual([
      ['markRead', thread],
      ['flag', thread],
      ['archive', thread, expect.any(Function)],
    ]);
  });

  it('offers no swipe actions to screen readers while selecting', () => {
    renderWithProviders(<SwipeableThreadRow thread={makeThread()} canArchive onOpen={jest.fn()} onAction={jest.fn()} onMore={jest.fn()} selected={false} />);
    const row = screen.getAllByRole('button').find((button) => /Lancement du projet Atlas/.test(button.props.accessibilityLabel ?? ''));
    expect(row?.props.accessibilityActions).toBeUndefined();
  });

  it('drops the swipe buttons of a recycled row', () => {
    const row = (shown: ThreadSummary) => (
      <SwipeableThreadRow thread={shown} canArchive onOpen={jest.fn()} onAction={jest.fn()} onMore={jest.fn()} />
    );
    const { rerender } = renderWithProviders(row(makeThread()));
    startSwipe();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeOnTheScreen();
    rerender(row(makeThread({ key: 'mailbox-inbox:thread-9', threadId: 'thread-9' })));
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  });

  it('shows Flag once when it is the chosen trailing action', () => {
    useSettingsStore.setState({ swipeLeft: 'flag' });
    setup();
    startSwipe();
    expect(screen.getAllByRole('button', { name: 'Flag' })).toHaveLength(1);
  });

  it('turns a side off with None', () => {
    useSettingsStore.setState({ swipeLeft: 'none', swipeRight: 'none' });
    setup();
    startSwipe();
    expect(screen.queryByRole('button', { name: 'Read' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Flag' })).toBeOnTheScreen();
    expect(screen.UNSAFE_getByProps({ side: 'right', fullSwipe: false })).toBeTruthy();
    expect(screen.UNSAFE_getByType(ReanimatedSwipeable).props.renderLeftActions).toBeUndefined();
  });

  it('keeps the row mounted when selection mode toggles', () => {
    const thread = makeThread();
    const row = (selected?: boolean) => (
      <SwipeableThreadRow thread={thread} canArchive onOpen={jest.fn()} onAction={jest.fn()} onMore={jest.fn()} selected={selected} />
    );
    const { rerender } = renderWithProviders(row());
    const subject = screen.getByText('Lancement du projet Atlas');
    rerender(row(false));
    expect(screen.getByRole('checkbox')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Read' })).toBeNull();
    expect(screen.getByText('Lancement du projet Atlas')).toBe(subject);
    rerender(row());
    expect(screen.getByText('Lancement du projet Atlas')).toBe(subject);
  });

  it('lets scrolls and the back swipe from the left edge through before swiping the row', () => {
    setup();
    const { dragOffsetFromLeftEdge, dragOffsetFromRightEdge, hitSlop } = screen.UNSAFE_getByType(ReanimatedSwipeable).props;
    expect(dragOffsetFromLeftEdge).toBe(24);
    expect(dragOffsetFromRightEdge).toBe(24);
    expect(hitSlop).toEqual({ left: -20 });
  });

  it('says when the latest message was answered', () => {
    const thread = makeThread({ latest: makeEmail({ isAnswered: true }) });
    renderWithProviders(<SwipeableThreadRow thread={thread} canArchive onOpen={jest.fn()} onAction={jest.fn()} onMore={jest.fn()} />);
    expect(screen.getByText('Lancement du projet Atlas')).toBeOnTheScreen();
    expect(screen.getAllByRole('button').some((button) => /Replied/.test(button.props.accessibilityLabel ?? ''))).toBe(true);
  });
});
