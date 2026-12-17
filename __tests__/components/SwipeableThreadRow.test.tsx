import { useState } from 'react';
import { act, fireEvent, screen } from '@testing-library/react-native';
import ReanimatedSwipeable, { SwipeDirection } from 'react-native-gesture-handler/ReanimatedSwipeable';

import { SwipeableThreadRow } from '@/features/threads/components/SwipeableThreadRow';
import { useSettingsStore } from '@/stores/settingsStore';
import i18n from '@/utils/i18n';

import { makeEmail, makeThread, NOW } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

jest.mock('@/features/avatars/avatarCache', () => ({ cachedAvatar: jest.fn(() => null), loadAvatar: jest.fn(async () => null) }));

const reanimated = jest.requireMock<{
  useSharedValue: (initial: unknown) => { value: unknown };
  useAnimatedStyle: (updater: () => object) => object;
  withTiming: (target: number, config?: object, callback?: (finished: boolean) => void) => number;
}>('react-native-reanimated');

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

function swipeFully(side: 'left' | 'right') {
  const swipeable = screen.UNSAFE_getByType(ReanimatedSwipeable);
  const actions = screen.UNSAFE_getAllByProps({ side }).find((node) => node.props.onArm);
  act(() => actions?.props.onArm(side));
  act(() => swipeable.props.onSwipeableWillOpen(side === 'right' ? SwipeDirection.LEFT : SwipeDirection.RIGHT));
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

  beforeEach(() => useSettingsStore.setState({ swipeLeft: 'archive', swipeRight: 'read' }));
  afterEach(() => jest.restoreAllMocks());

  it('marks an unread thread as read from the leading swipe', () => {
    const { thread, onAction } = setup();
    fireEvent.press(screen.getByRole('button', { name: 'Read' }));
    expect(onAction).toHaveBeenCalledWith('markRead', thread);
  });

  it('offers More, Flag and Archive on the trailing swipe', () => {
    const { thread, onAction, onMore } = setup();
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
      ['archive', thread],
      ['markRead', thread],
    ]);
  });

  it('deletes from the trailing swipe when Delete is chosen, even with an archive', () => {
    useSettingsStore.setState({ swipeLeft: 'delete' });
    const { thread, onAction } = setup();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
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

  it('runs a removing full swipe once the row has slid away and collapsed', () => {
    useSettingsStore.setState({ swipeLeft: 'delete' });
    const finishAnimations = holdTimingCallbacks();
    const { thread, onAction } = setup();
    swipeFully('right');
    expect(onAction).not.toHaveBeenCalled();
    finishAnimations();
    expect(onAction.mock.calls).toEqual([['delete', thread]]);
  });

  it('runs a full swipe that keeps the row at once', () => {
    useSettingsStore.setState({ swipeLeft: 'flag' });
    holdTimingCallbacks();
    const { thread, onAction } = setup();
    swipeFully('right');
    expect(onAction.mock.calls).toEqual([['flag', thread]]);
  });

  it('brings the row back when the deletion is cancelled', async () => {
    useSettingsStore.setState({ swipeLeft: 'delete' });
    const animatedStyles: (() => object)[] = [];
    jest.spyOn(reanimated, 'useSharedValue').mockImplementation((initial) => useState(() => ({ value: initial }))[0]);
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      animatedStyles.push(updater);
      return {};
    });
    setup({ onAction: jest.fn(async () => false) });
    swipeFully('right');
    await act(async () => undefined);
    const removalStyle = animatedStyles.map((updater) => updater()).findLast((style) => 'height' in style);
    expect(removalStyle).toEqual({ height: 'auto', transform: [{ translateX: 0 }] });
  });

  it('shows Flag once when it is the chosen trailing action', () => {
    useSettingsStore.setState({ swipeLeft: 'flag' });
    setup();
    expect(screen.getAllByRole('button', { name: 'Flag' })).toHaveLength(1);
  });

  it('turns a side off with None', () => {
    useSettingsStore.setState({ swipeLeft: 'none', swipeRight: 'none' });
    setup();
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
