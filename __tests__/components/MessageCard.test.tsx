import { act, fireEvent, screen } from '@testing-library/react-native';
import ReanimatedSwipeable, { SwipeDirection } from 'react-native-gesture-handler/ReanimatedSwipeable';
import type { EmailSummary } from '@openmailbox/mail-core';

import { MessageCard } from '@/features/reader/components/MessageCard';
import i18n from '@/utils/i18n';

import { makeEmail, NOW } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/features/avatars/avatarCache', () => ({ cachedAvatar: jest.fn(() => null), loadAvatar: jest.fn(async () => null) }));
jest.mock('@/features/reader/components/MessageBody', () => ({ MessageBody: () => null }));

const reanimated = jest.requireMock<{
  useAnimatedStyle: (updater: () => object) => object;
  withTiming: (target: number, config?: object, callback?: (finished: boolean) => void) => number;
}>('react-native-reanimated');

const READ_EMAIL = makeEmail({ id: 'email-7', isSeen: true });
const UNREAD_EMAIL = makeEmail({ id: 'email-8', isSeen: false });

function setup({ email = READ_EMAIL, expanded = false, isLast = false }: { email?: EmailSummary; expanded?: boolean; isLast?: boolean } = {}) {
  const onToggle = jest.fn();
  const onAction = jest.fn();
  renderWithProviders(<MessageCard email={email} expanded={expanded} isLast={isLast} onToggle={onToggle} onAction={onAction} />);
  return { onToggle, onAction };
}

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

const swipeButton = (name: string) => screen.getByLabelText(name, { includeHiddenElements: true });

describe('MessageCard', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW });
    await i18n.changeLanguage('en');
  });
  afterAll(() => jest.useRealTimers());
  afterEach(() => jest.restoreAllMocks());

  it('opens a collapsed card from its header', () => {
    const { onToggle } = setup();
    fireEvent.press(screen.getByText('Claire Dubois'));
    expect(onToggle).toHaveBeenCalledWith('email-7');
  });

  it('closes an open card from its header', () => {
    const { onToggle } = setup({ expanded: true });
    fireEvent.press(screen.getByText('Claire Dubois'));
    expect(onToggle).toHaveBeenCalledWith('email-7');
  });

  it('shows the sender and recipients from the To line of an open card without closing it', () => {
    const { onToggle } = setup({ expanded: true });
    fireEvent.press(screen.getByText('To: Alice Martin'));
    expect(screen.getByRole('button', { name: 'Claire Dubois <claire@atlas.example>' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Alice Martin <alice@example.com>' })).toBeOnTheScreen();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('marks an unread card for screen readers and leaves a read one unmarked', () => {
    setup({ email: UNREAD_EMAIL });
    expect(screen.getByLabelText('Unread')).toBeOnTheScreen();
    screen.unmount();
    setup({ email: READ_EMAIL });
    expect(screen.queryByLabelText('Unread')).toBeNull();
  });

  it('marks a read message unread from the leading swipe', () => {
    const { onAction } = setup();
    fireEvent.press(swipeButton('Unread'));
    expect(onAction).toHaveBeenCalledWith('markUnread', READ_EMAIL);
  });

  it('offers Reply, Flag and Delete on the trailing swipe and deletes once the card has slid away', () => {
    const finishAnimations = holdTimingCallbacks();
    const { onAction } = setup();
    const trailing = screen.UNSAFE_getAllByProps({ side: 'right' }).find((node) => node.props.items)?.props.items;
    expect(trailing.map((item: { label: string }) => item.label)).toEqual(['Reply', 'Flag', 'Delete']);
    fireEvent.press(swipeButton('Reply'));
    fireEvent.press(swipeButton('Flag'));
    fireEvent.press(swipeButton('Delete'));
    expect(onAction.mock.calls).toEqual([
      ['reply', READ_EMAIL],
      ['flag', READ_EMAIL],
    ]);
    finishAnimations();
    expect(onAction.mock.calls[2]).toEqual(['delete', READ_EMAIL]);
  });

  it('toggles read on a full swipe right and deletes on a full swipe left after the removal', () => {
    const finishAnimations = holdTimingCallbacks();
    const { onAction } = setup({ email: UNREAD_EMAIL });
    swipeFully('left');
    expect(onAction.mock.calls).toEqual([['markRead', UNREAD_EMAIL]]);
    swipeFully('right');
    expect(onAction).toHaveBeenCalledTimes(1);
    finishAnimations();
    expect(onAction.mock.calls[1]).toEqual(['delete', UNREAD_EMAIL]);
  });

  it('leaves the left edge to the back swipe', () => {
    setup();
    const { hitSlop, dragOffsetFromLeftEdge, dragOffsetFromRightEdge } = screen.UNSAFE_getByType(ReanimatedSwipeable).props;
    expect(hitSlop).toEqual({ left: -20 });
    expect(dragOffsetFromLeftEdge).toBe(24);
    expect(dragOffsetFromRightEdge).toBe(24);
  });

  it('offers the message menu on an open card only', () => {
    const { onAction } = setup({ expanded: true });
    fireEvent.press(screen.getByRole('button', { name: 'Message Actions' }));
    fireEvent.press(screen.getByText('Reply All'));
    expect(onAction).toHaveBeenCalledWith('replyAll', READ_EMAIL);
    screen.unmount();
    setup();
    expect(screen.queryByRole('button', { name: 'Message Actions' })).toBeNull();
  });

  it('keeps the circle width out of the per-frame swipe styles until a full swipe arms', () => {
    const updaters: (() => Record<string, unknown>)[] = [];
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      updaters.push(updater as () => Record<string, unknown>);
      return {};
    });
    setup();
    const translation = screen.UNSAFE_getAllByProps({ side: 'right' }).find((node) => node.props.translation)?.props.translation;
    const frame = (revealed: number) => {
      translation.value = -revealed;
      return updaters.map((updater) => updater());
    };
    const early = frame(100).filter((style) => 'width' in style);
    const later = frame(200).filter((style) => 'width' in style);
    expect(later.length).toBeGreaterThan(0);
    later.forEach((style) => expect(Object.keys(style)).toEqual(['width']));
    expect(later).toEqual(early);
  });
});
