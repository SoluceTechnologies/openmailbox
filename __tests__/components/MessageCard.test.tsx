import { useState } from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { act, fireEvent, screen, within } from '@testing-library/react-native';
import ReanimatedSwipeable, { SwipeDirection } from 'react-native-gesture-handler/ReanimatedSwipeable';
import type { SharedValue } from 'react-native-reanimated';
import type { EmailSummary } from '@openmailbox/mail-core';

import { queryClient, queryKeys } from '@/core/queryClient';
import { MessageBody } from '@/features/reader/components/MessageBody';
import { MessageCard } from '@/features/reader/components/MessageCard';
import type { VisibleInsets } from '@/features/threads/components/SwipeActions';
import { useSettingsStore } from '@/stores/settingsStore';
import { lightTheme } from '@/theme';
import { formatListDate } from '@/utils/dates';
import i18n from '@/utils/i18n';

import { makeEmail, NOW } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';
import { runAnimatedReactions, trailingBandOffsetAfterDrag } from '../helpers/swipeReactions';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/features/avatars/avatarCache', () => ({ cachedAvatar: jest.fn(() => null), loadAvatar: jest.fn(async () => null) }));
jest.mock('@/features/reader/components/MessageBody', () => ({ MessageBody: () => null }));

const reanimated = jest.requireMock<{
  useSharedValue: (initial: unknown) => { value: unknown };
  useAnimatedStyle: (updater: () => object) => object;
  withTiming: (target: number, config?: object, callback?: (finished: boolean) => void) => number;
}>('react-native-reanimated');
const { swipeableMethods } = jest.requireMock<{ swipeableMethods: { close: jest.Mock } }>('react-native-gesture-handler/ReanimatedSwipeable');

const READ_EMAIL = makeEmail({ id: 'email-7', isSeen: true });
const UNREAD_EMAIL = makeEmail({ id: 'email-8', isSeen: false });

type SlideAway = () => Promise<void>;

function setup({
  email = READ_EMAIL,
  expanded = false,
  isLast = false,
  canArchive = true,
  onAction = jest.fn(),
  visibleInsets,
}: {
  email?: EmailSummary;
  expanded?: boolean;
  isLast?: boolean;
  canArchive?: boolean;
  onAction?: jest.Mock;
  visibleInsets?: SharedValue<VisibleInsets>;
} = {}) {
  const onToggle = jest.fn();
  const card = (shown: EmailSummary) => (
    <MessageCard email={shown} expanded={expanded} isLast={isLast} canArchive={canArchive} onToggle={onToggle} onAction={onAction} visibleInsets={visibleInsets} />
  );
  const { rerender } = renderWithProviders(card(email));
  return { onToggle, onAction, showEmail: (next: EmailSummary) => rerender(card(next)) };
}

const slidingAway = () => jest.fn((_action: string, _email: EmailSummary, slideAway?: SlideAway) => slideAway?.());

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

const swipeButton = (name: string) => screen.getByLabelText(name, { includeHiddenElements: true });

describe('MessageCard', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW });
    await i18n.changeLanguage('en');
  });
  afterAll(() => jest.useRealTimers());
  beforeEach(() => {
    swipeableMethods.close.mockClear();
    useSettingsStore.setState({ readerSwipe: 'delete' });
  });
  afterEach(() => jest.restoreAllMocks());

  it('asks for no layout callback unless the screen scrolls to the card', () => {
    setup({ expanded: true });
    expect(screen.UNSAFE_root.findAll((node) => node.props.onLayout !== undefined).length).toBe(0);
  });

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
    fireEvent.press(screen.getByText('Alice Martin'));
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
    startSwipe();
    fireEvent.press(swipeButton('Unread'));
    expect(onAction).toHaveBeenCalledWith('markUnread', READ_EMAIL);
  });

  it('offers Reply, Flag and Delete on the trailing swipe and lets Delete slide the card away', async () => {
    const finishAnimations = holdTimingCallbacks();
    const deleted = jest.fn();
    const { onAction } = setup({
      onAction: jest.fn(async (action: string, _email: EmailSummary, slideAway?: SlideAway) => {
        if (action !== 'delete') return;
        await slideAway?.();
        deleted();
      }),
    });
    startSwipe();
    const trailing = screen.UNSAFE_getAllByProps({ side: 'right' }).find((node) => node.props.items)?.props.items;
    expect(trailing.map((item: { label: string }) => item.label)).toEqual(['Reply', 'Flag', 'Delete']);
    fireEvent.press(swipeButton('Reply'));
    fireEvent.press(swipeButton('Flag'));
    fireEvent.press(swipeButton('Delete'));
    expect(onAction.mock.calls).toEqual([
      ['reply', READ_EMAIL],
      ['flag', READ_EMAIL],
      ['delete', READ_EMAIL, expect.any(Function)],
    ]);
    await act(async () => undefined);
    expect(deleted).not.toHaveBeenCalled();
    finishAnimations();
    await act(async () => undefined);
    expect(deleted).toHaveBeenCalledTimes(1);
  });

  it('toggles read on a full swipe right and deletes on a full swipe left', () => {
    holdTimingCallbacks();
    const { onAction } = setup({ email: UNREAD_EMAIL });
    startSwipe();
    swipeFully('left');
    closeSwipe();
    startSwipe();
    swipeFully('right');
    expect(onAction.mock.calls).toEqual([
      ['markRead', UNREAD_EMAIL],
      ['delete', UNREAD_EMAIL, expect.any(Function)],
    ]);
  });

  it('keeps the read action on its button until the card has closed after a full swipe', () => {
    const { onAction, showEmail } = setup({ email: UNREAD_EMAIL });
    startSwipe();
    swipeFully('left');
    expect(onAction).toHaveBeenCalledWith('markRead', UNREAD_EMAIL);
    showEmail({ ...UNREAD_EMAIL, isSeen: true });
    expect(swipeButton('Read')).toBeOnTheScreen();
    closeSwipe();
    startSwipe();
    expect(swipeButton('Unread')).toBeOnTheScreen();
  });

  it('asks before the card slides away and only closes the swipe when the delete is cancelled', async () => {
    const timing = jest.spyOn(reanimated, 'withTiming');
    const { onAction } = setup({ onAction: jest.fn(async () => false) });
    startSwipe();
    swipeFully('right');
    await act(async () => undefined);
    expect(onAction).toHaveBeenCalledWith('delete', READ_EMAIL, expect.any(Function));
    expect(timing).not.toHaveBeenCalled();
    expect(swipeableMethods.close).toHaveBeenCalled();
  });

  it('brings the card back closed when the delete fails after it slid away', async () => {
    const animatedStyles: (() => object)[] = [];
    jest.spyOn(reanimated, 'useSharedValue').mockImplementation((initial) => useState(() => ({ value: initial }))[0]);
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      animatedStyles.push(updater);
      return {};
    });
    setup({
      onAction: jest.fn(async (_action: string, _email: EmailSummary, slideAway?: SlideAway) => {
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

  it('ignores the swipe buttons while the card slides away', () => {
    const finishAnimations = holdTimingCallbacks();
    const { onAction } = setup({ onAction: slidingAway() });
    startSwipe();
    swipeFully('right');
    fireEvent.press(swipeButton('Reply'));
    fireEvent.press(swipeButton('Flag'));
    fireEvent.press(swipeButton('Delete'));
    finishAnimations();
    expect(onAction.mock.calls.map(([action]) => action)).toEqual(['delete']);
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

  it('mounts the swipe buttons only from the start of a drag until the card has closed', () => {
    setup();
    expect(screen.queryByLabelText('Unread', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByLabelText('Delete', { includeHiddenElements: true })).toBeNull();
    expect(screen.UNSAFE_root.findAll((node) => node.props.armed !== undefined)).toHaveLength(0);
    startSwipe();
    expect(swipeButton('Unread')).toBeOnTheScreen();
    expect(swipeButton('Delete')).toBeOnTheScreen();
    closeSwipe();
    expect(screen.queryByLabelText('Unread', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByLabelText('Delete', { includeHiddenElements: true })).toBeNull();
  });

  it('keeps room for the buttons while they are not mounted so a drag can reveal them', () => {
    setup();
    expect(placeholderStyles().map((style) => style.width)).toEqual([70, 190]);
  });

  it('centres the swipe circles on the part of a tall card the screen shows when the drag starts', () => {
    const flushReactions = runAnimatedReactions();
    const visibleInsets = { value: { top: 0, bottom: 0 } } as SharedValue<VisibleInsets>;
    setup({ visibleInsets });
    visibleInsets.value = { top: 100, bottom: Dimensions.get('window').height - 760 };
    const offset = trailingBandOffsetAfterDrag(screen.UNSAFE_root, { pageY: -300, height: 1200 }, flushReactions);
    expect(offset).toBe(130);
  });

  it('offers the swipe actions to screen readers on the card header', () => {
    const { onAction } = setup();
    const header = screen.getByHintText('Shows the full message');
    expect(header.props.accessibilityActions).toEqual([
      { name: 'markUnread', label: 'Unread' },
      { name: 'reply', label: 'Reply' },
      { name: 'flag', label: 'Flag' },
      { name: 'delete', label: 'Delete' },
    ]);
    for (const actionName of ['markUnread', 'reply', 'flag', 'delete']) {
      fireEvent(header, 'accessibilityAction', { nativeEvent: { actionName } });
    }
    expect(onAction.mock.calls).toEqual([
      ['markUnread', READ_EMAIL],
      ['reply', READ_EMAIL],
      ['flag', READ_EMAIL],
      ['delete', READ_EMAIL, expect.any(Function)],
    ]);
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('offers Archive on the trailing swipe and accessibility actions when enabled, falling back to Delete when unavailable', () => {
    useSettingsStore.setState({ readerSwipe: 'archive' });
    const { onAction } = setup({ canArchive: true });
    startSwipe();
    const trailing = screen.UNSAFE_getAllByProps({ side: 'right' }).find((node) => node.props.items)?.props.items;
    expect(trailing.map((item: { label: string }) => item.label)).toEqual(['Reply', 'Flag', 'Archive']);
    expect(screen.getByHintText('Shows the full message').props.accessibilityActions.map(({ name }: { name: string }) => name)).toEqual([
      'markUnread',
      'reply',
      'flag',
      'archive',
    ]);
    fireEvent.press(swipeButton('Archive'));
    expect(swipeableMethods.close).toHaveBeenCalled();
    expect(onAction).toHaveBeenCalledWith('archive', READ_EMAIL);

    screen.unmount();
    setup({ canArchive: false });
    startSwipe();
    const fallback = screen.UNSAFE_getAllByProps({ side: 'right' }).find((node) => node.props.items)?.props.items;
    expect(fallback.map((item: { label: string }) => item.label)).toEqual(['Reply', 'Flag', 'Delete']);
    expect(screen.getByHintText('Shows the full message').props.accessibilityActions.map(({ name }: { name: string }) => name)).toEqual([
      'markUnread',
      'reply',
      'flag',
      'delete',
    ]);
  });

  it('names the opposite read and flag actions for screen readers on an open unread flagged card', () => {
    const email = makeEmail({ id: 'email-9', isSeen: false, isFlagged: true });
    setup({ email, expanded: true });
    const header = screen.getByHintText('Collapses the message');
    expect(header.props.accessibilityActions.map(({ name }: { name: string }) => name)).toEqual([
      'details',
      'markRead',
      'reply',
      'unflag',
      'delete',
    ]);
  });

  it('keeps the circle width out of the per-frame swipe styles until a full swipe arms', () => {
    const updaters: (() => Record<string, unknown>)[] = [];
    jest.spyOn(reanimated, 'useAnimatedStyle').mockImplementation((updater) => {
      updaters.push(updater as () => Record<string, unknown>);
      return {};
    });
    setup();
    startSwipe();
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
  it('dims the header of a collapsed read card only', () => {
    setup({ email: READ_EMAIL });
    expect(StyleSheet.flatten(screen.getByTestId('message-header').props.style).opacity).toBe(0.55);
    screen.unmount();
    setup({ email: UNREAD_EMAIL });
    expect(StyleSheet.flatten(screen.getByTestId('message-header').props.style).opacity).toBe(1);
    screen.unmount();
    setup({ email: READ_EMAIL, expanded: true });
    expect(StyleSheet.flatten(screen.getByTestId('message-header').props.style).opacity).toBe(1);
  });

  it('shows the subject of an open card, or a placeholder without one', () => {
    setup({ expanded: true });
    expect(screen.getByTestId('message-subject')).toHaveTextContent('Lancement du projet Atlas');
    screen.unmount();
    setup({ email: makeEmail({ subject: '' }), expanded: true });
    expect(screen.getByTestId('message-subject')).toHaveTextContent('No Subject');
    screen.unmount();
    setup();
    expect(screen.queryByTestId('message-subject')).toBeNull();
  });

  it('keeps the body from rendering again when only the flags of its message change', () => {
    const { showEmail } = setup({ email: UNREAD_EMAIL, expanded: true });
    const { onCloseZoom } = screen.UNSAFE_getByType(MessageBody).props;
    showEmail({ ...UNREAD_EMAIL, isFlagged: !UNREAD_EMAIL.isFlagged });
    expect(screen.UNSAFE_getByType(MessageBody).props.onCloseZoom).toBe(onCloseZoom);
  });

  it('offers to zoom beside the subject only when the mail has its own layout', async () => {
    queryClient.setQueryData(queryKeys.body(UNREAD_EMAIL.id), { html: '<p>Hello</p>', text: 'Hello' });
    setup({ email: UNREAD_EMAIL, expanded: true });
    expect(screen.getByRole('button', { name: i18n.t('reader.zoom') })).toBeOnTheScreen();
    screen.unmount();
    queryClient.setQueryData(queryKeys.body(UNREAD_EMAIL.id), { text: 'Hello' });
    setup({ email: UNREAD_EMAIL, expanded: true });
    expect(screen.queryByRole('button', { name: i18n.t('reader.zoom') })).toBeNull();
    screen.unmount();
    queryClient.removeQueries({ queryKey: queryKeys.body(UNREAD_EMAIL.id) });
  });

  it('names the first recipient and counts the others on the To line', () => {
    setup({
      email: makeEmail({
        to: [{ name: 'Clément Roy', email: 'clement@example.com' }],
        cc: [
          { name: 'Charlotte Vial', email: 'charlotte@example.com' },
          { name: 'Kilian Noel', email: 'kilian@example.com' },
        ],
      }),
      expanded: true,
    });
    expect(screen.getByText('Clément Roy & 2 more')).toBeOnTheScreen();
    screen.unmount();
    setup({ email: makeEmail({ to: [{ name: 'Clément Roy', email: 'clement@example.com' }] }), expanded: true });
    expect(screen.getByText('Clément Roy')).toBeOnTheScreen();
  });

  it('writes the To line the way Chinese and Dutch readers count the other recipients', async () => {
    const clement = { name: 'Clément Roy', email: 'clement@example.com' };
    const charlotte = { name: 'Charlotte Vial', email: 'charlotte@example.com' };
    const kilian = { name: 'Kilian Noel', email: 'kilian@example.com' };
    const toLine = async (language: string, cc: EmailSummary['cc']) => {
      await i18n.changeLanguage(language);
      setup({ email: makeEmail({ to: [clement], cc }), expanded: true });
      const detailsLabel = screen.getByHintText(i18n.t('reader.collapseHint')).props.accessibilityActions[0].label;
      expect(screen.getByText(detailsLabel)).toBeOnTheScreen();
      screen.unmount();
      return detailsLabel;
    };
    try {
      expect(await toLine('zh', [charlotte, kilian])).toBe('收件人：Clément Roy 和另外 2 人');
      expect(await toLine('nl', [charlotte, kilian])).toBe('Aan: Clément Roy en 2 anderen');
      expect(await toLine('nl', [charlotte])).toBe('Aan: Clément Roy en 1 ander');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('names undisclosed recipients on the To line of a message sent to Bcc only and still opens the details', () => {
    setup({ email: makeEmail({ to: [], cc: [] }), expanded: true });
    const secondLine = screen.getByTestId('message-second-line');
    expect(within(secondLine).getByText('To:')).toBeOnTheScreen();
    expect(within(secondLine).getByText('Undisclosed recipients')).toBeOnTheScreen();
    expect(screen.getByHintText('Collapses the message').props.accessibilityActions[0]).toEqual({
      name: 'details',
      label: 'To: Undisclosed recipients',
    });
    fireEvent.press(screen.getByText('Undisclosed recipients'));
    expect(screen.getByRole('button', { name: 'Claire Dubois <claire@atlas.example>' })).toBeOnTheScreen();
  });

  it('styles the To label apart from the recipients', () => {
    setup({ expanded: true });
    expect(screen.getByText('To:')).toHaveStyle({ color: lightTheme.colors.text });
    expect(screen.getByText('Alice Martin')).toHaveStyle({ color: lightTheme.colors.textSecondary });
  });

  it('puts the date on the sender line and the paperclip at the end of the line under it', () => {
    const date = formatListDate(READ_EMAIL.receivedAt);
    for (const [expanded, secondLineText] of [[false, "Voici l'ordre du jour de jeudi."], [true, 'To:']] as const) {
      setup({ email: makeEmail({ hasAttachment: true }), expanded });
      const senderLine = screen.getByTestId('message-sender-line');
      expect(within(senderLine).getByText('Claire Dubois')).toBeOnTheScreen();
      expect(within(senderLine).getByText(date)).toBeOnTheScreen();
      expect(within(senderLine).queryByTestId('message-attachment')).toBeNull();
      const secondLine = screen.getByTestId('message-second-line');
      expect(StyleSheet.flatten(secondLine.props.style).flexDirection).toBe('row');
      expect(within(secondLine).getByText(secondLineText)).toBeOnTheScreen();
      expect(within(secondLine).getByTestId('message-attachment')).toBeOnTheScreen();
      expect(within(secondLine).queryByText(date)).toBeNull();
      screen.unmount();
    }
  });

  it('keeps the date on the sender line with or without a paperclip', () => {
    setup();
    const dateStyle = StyleSheet.flatten(screen.getByText(formatListDate(READ_EMAIL.receivedAt)).props.style);
    const senderStyle = StyleSheet.flatten(screen.getByText('Claire Dubois').props.style);
    expect(dateStyle.lineHeight).toBe(senderStyle.lineHeight);
    expect(within(screen.getByTestId('message-sender-line')).getByText(formatListDate(READ_EMAIL.receivedAt))).toBeOnTheScreen();
  });

  it('lets the collapsed preview run under the date to the card edge', () => {
    setup();
    expect(StyleSheet.flatten(screen.getByText("Voici l'ordre du jour de jeudi.").props.style).flex).toBe(1);
    expect(screen.queryByTestId('message-trailing')).toBeNull();
  });

  it('shows the paperclip on a collapsed card only with an attachment', () => {
    setup({ email: makeEmail({ hasAttachment: true }) });
    expect(screen.getByTestId('message-attachment')).toBeOnTheScreen();
    screen.unmount();
    setup();
    expect(screen.queryByTestId('message-attachment')).toBeNull();
  });

  it('rounds the card corners like Apple Mail', () => {
    setup();
    expect(StyleSheet.flatten(screen.getByTestId('message-card').props.style).borderRadius).toBe(10);
  });

  it('marks attachments and answered messages', () => {
    setup({ email: makeEmail({ hasAttachment: true, isAnswered: true }) });
    expect(screen.getByTestId('message-attachment')).toHaveAccessibleName('Attachment');
    expect(screen.getByTestId('message-answered')).toHaveAccessibleName('Replied');
    screen.unmount();
    setup();
    expect(screen.queryByTestId('message-attachment')).toBeNull();
    expect(screen.queryByTestId('message-answered')).toBeNull();
  });

  it('dims the reply arrow with the header and reads it as part of the header', () => {
    setup({ email: makeEmail({ isSeen: true, isAnswered: true }) });
    const answered = within(screen.getByTestId('message-header')).getByTestId('message-answered');
    expect(answered.props.accessible).not.toBe(true);
    expect(screen.queryByLabelText('Replied', { exact: true })).toBe(answered);
  });

  it('reads the reply arrow on its own in the address details, where no header reads it', () => {
    setup({ email: makeEmail({ isSeen: true, isAnswered: true }), expanded: true });
    expect(within(screen.getByTestId('message-header')).getByTestId('message-answered').props.accessible).not.toBe(true);
    fireEvent.press(screen.getByText('Alice Martin'));
    const answered = screen.getByTestId('message-answered');
    expect(answered).toHaveAccessibleName('Replied');
    expect(answered.props.accessible).toBe(true);
  });
});
