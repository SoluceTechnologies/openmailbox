import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Alert, Dimensions, Linking, ScrollView, StyleSheet } from 'react-native';
import { Stack } from 'expo-router';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { Category, Destination, Keyword, MailboxRole, UnsubscribeOutcome } from '@openmailbox/mail-core';

import ThreadScreen from '../../app/thread/[threadId]';
import { queryClient, queryKeys } from '@/core/queryClient';
import { ContactAvatar } from '@/features/avatars/ContactAvatar';
import { MessageBody } from '@/features/reader/components/MessageBody';
import { MESSAGE_CARD_RADIUS, MessageCard } from '@/features/reader/components/MessageCard';
import { ThreadActionSheet } from '@/features/threads/components/ThreadActionSheet';
import { UNDO_HOLD_MS } from '@/features/threads/moves';
import { useSettingsStore } from '@/stores/settingsStore';
import { useUndoStore } from '@/stores/undoStore';
import i18n from '@/utils/i18n';

import { core, makeEmail, makeMailbox, NOW } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';
import { runAnimatedReactions, trailingBandOffsetAfterDrag } from '../helpers/swipeReactions';

const reanimated = jest.requireMock<{ withTiming: (target: number, config?: object, callback?: (finished: boolean) => void) => number }>(
  'react-native-reanimated',
);
const { swipeableMethods } = jest.requireMock<{ swipeableMethods: { close: jest.Mock } }>('react-native-gesture-handler/ReanimatedSwipeable');

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
let mockParams: { threadId: string; mailboxId: string; emailId?: string; unified?: string } = { threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
let mockFocused = true;
let mockNativeChrome = false;
jest.mock('@/ui/nativeChrome', () => ({
  get NATIVE_CHROME() {
    return mockNativeChrome;
  },
  LIQUID_GLASS: false,
  translucentHeader: () => ({}),
}));
jest.mock('@expo/ui/swift-ui', () => ({ Host: () => null, Menu: () => null, Button: () => null }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Stack: { Screen: () => null, Toolbar: () => null },
  useRouter: () => mockRouter,
  router: {
    back: () => mockRouter.back(),
    push: (href: unknown) => mockRouter.push(href),
    replace: (href: string) => mockRouter.replace(href),
    canGoBack: () => true,
  },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
  useIsFocused: () => mockFocused,
}));

const FIRST = makeEmail({ id: 'email-1', isSeen: true, receivedAt: NOW - 7_200_000, preview: 'Bonjour à tous.' });
const REPLY = makeEmail({
  id: 'email-2',
  subject: 'Re: Lancement du projet Atlas',
  from: [{ name: 'Nadia Benali', email: 'nadia@example.org' }],
  isSeen: false,
  receivedAt: NOW - 3_600_000,
  preview: 'Jeudi me convient.',
});

const conversation = (count: number, isSeen: boolean) =>
  Array.from({ length: count }, (_, index) =>
    makeEmail({
      id: `email-${index + 1}`,
      isSeen,
      from: [{ name: `Sender ${index + 1}`, email: `sender-${index + 1}@example.org` }],
      receivedAt: NOW - (count - index) * 60_000,
    }),
  );

async function chooseMessageAction(expandedCardIndex: number, label: string) {
  fireEvent.press(screen.getAllByRole('button', { name: 'Message Actions' })[expandedCardIndex]);
  await act(async () => fireEvent.press(await screen.findByText(label)));
}

describe('reader', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    await i18n.changeLanguage('en');
  });

  afterAll(() => jest.useRealTimers());

  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { threadId: 'thread-1', mailboxId: 'mailbox-inbox' };
    mockFocused = true;
    useUndoStore.setState({ entry: null });
    useSettingsStore.setState({ readerSwipe: 'delete' });
    queryClient.clear();
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox(),
      makeMailbox({ id: 'mailbox-archive', name: 'Archive', role: MailboxRole.Archive }),
      makeMailbox({ id: 'mailbox-junk', name: 'Junk', role: MailboxRole.Junk }),
      makeMailbox({ id: 'mailbox-trash', name: 'Trash', role: MailboxRole.Trash }),
    ]);
    core.threadEmails.mockResolvedValue([FIRST, REPLY]);
  });

  it('shows the conversation and marks its unread messages as read', async () => {
    renderWithProviders(<ThreadScreen />);
    expect(await screen.findByText('Re: Lancement du projet Atlas')).toBeOnTheScreen();
    expect(screen.getByText('Claire Dubois')).toBeOnTheScreen();
    expect(screen.getByText('Nadia Benali')).toBeOnTheScreen();
    await waitFor(() =>
      expect(core.setThreadKeywords).toHaveBeenCalledWith('mailbox-inbox', 'thread-1', [Keyword.Seen], []),
    );
  });

  it('titles the header with the message count only for a conversation', async () => {
    core.threadEmails.mockResolvedValue(conversation(3, true));
    renderWithProviders(<ThreadScreen />);
    expect(await screen.findByText('3 Messages')).toBeOnTheScreen();
    expect(screen.queryByText('Inbox')).toBeNull();
    screen.unmount();
    queryClient.clear();
    core.threadEmails.mockResolvedValue(conversation(1, true));
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Sender 1');
    expect(screen.queryByText(/^\d+ Messages?$/)).toBeNull();
  });

  it('opens the latest message and leaves read ones collapsed to their preview', async () => {
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    expect(screen.getByText('Bonjour à tous.')).toBeOnTheScreen();
    expect(screen.queryByText('Jeudi me convient.')).toBeNull();
  });

  it('archives the thread from More and goes back to the list', async () => {
    core.moveThread.mockResolvedValue({ emailIds: ['email-1', 'email-2'], targetMailboxId: 'mailbox-archive' });
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await act(async () => fireEvent.press(await screen.findByRole('button', { name: 'Archive' })));
    const [, , destination, hold] = core.moveThread.mock.calls[0];
    expect(Destination.Archive.instanceOf(destination)).toBe(true);
    expect(hold).toBe(5000);
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it('archives the thread from a message card swipe and goes back to the list', async () => {
    useSettingsStore.setState({ readerSwipe: 'archive' });
    core.moveThread.mockResolvedValue({ emailIds: ['email-1', 'email-2'], targetMailboxId: 'mailbox-archive' });
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    const [header] = screen.getAllByHintText('Shows the full message');
    await act(async () => fireEvent(header, 'accessibilityAction', { nativeEvent: { actionName: 'archive' } }));
    const [, , destination, hold] = core.moveThread.mock.calls[0];
    expect(Destination.Archive.instanceOf(destination)).toBe(true);
    expect(hold).toBe(UNDO_HOLD_MS);
    expect(useUndoStore.getState().entry?.label).toBe('Archived');
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it('stays in the thread when archiving from a message card fails', async () => {
    useSettingsStore.setState({ readerSwipe: 'archive' });
    core.moveThread.mockRejectedValue(new Error('offline'));
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    const [header] = screen.getAllByHintText('Shows the full message');
    await act(async () => fireEvent(header, 'accessibilityAction', { nativeEvent: { actionName: 'archive' } }));
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it('draws the sender in More with the shape of the latest message category', async () => {
    core.threadEmails.mockResolvedValue([FIRST, { ...REPLY, category: Category.Transactions }]);
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await screen.findByRole('button', { name: 'Archive' });
    expect(screen.UNSAFE_getByType(ThreadActionSheet).findByType(ContactAvatar.type).props.business).toBe(true);
  });

  it('offers to remove the reminder of a reminded thread instead of setting another one', async () => {
    core.threadReminder.mockResolvedValue({ remindAt: NOW + 3_600_000, reminded: false });
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await act(async () => fireEvent.press(await screen.findByRole('button', { name: 'Remove Reminder' })));
    expect(screen.queryByRole('button', { name: 'Remind Me…' })).toBeNull();
    expect(core.clearThreadReminders).toHaveBeenCalledWith('thread-1');
  });

  it('folds a run of older read messages into one row that opens them', async () => {
    core.threadEmails.mockResolvedValue(conversation(10, true));
    renderWithProviders(<ThreadScreen />);
    const fold = await screen.findByText('6 more messages');
    expect(screen.getByText('Sender 1')).toBeOnTheScreen();
    expect(screen.queryByText('Sender 4')).toBeNull();
    await act(async () => fireEvent.press(fold));
    for (const sender of ['Sender 2', 'Sender 3', 'Sender 4', 'Sender 5', 'Sender 6', 'Sender 7']) {
      expect(screen.getByText(sender)).toBeOnTheScreen();
    }
    expect(screen.queryByText('6 more messages')).toBeNull();
  });

  it('rounds the fold row exactly like the message cards', async () => {
    core.threadEmails.mockResolvedValue(conversation(10, true));
    renderWithProviders(<ThreadScreen />);
    const fold = await screen.findByRole('button', { name: '6 more messages' });
    const [card] = screen.getAllByTestId('message-card');
    expect(StyleSheet.flatten(fold.props.style).borderRadius).toBe(MESSAGE_CARD_RADIUS);
    expect(StyleSheet.flatten(card.props.style).borderRadius).toBe(MESSAGE_CARD_RADIUS);
  });

  it('mounts only the first unread and the latest body of a long unread thread', async () => {
    core.threadEmails.mockResolvedValue(conversation(24, false));
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Sender 24');
    expect(screen.UNSAFE_getAllByType(MessageBody.type)).toHaveLength(2);
    expect(screen.queryByText(/more message/)).toBeNull();
  });

  it('marks one message unread and never marks it read again during the visit', async () => {
    renderWithProviders(<ThreadScreen />);
    await waitFor(() => expect(core.setThreadKeywords).toHaveBeenCalledTimes(1));
    core.threadEmails.mockResolvedValue([FIRST, { ...REPLY, isSeen: true }]);
    await act(() => queryClient.invalidateQueries({ queryKey: ['thread'] }));
    await waitFor(() => expect(screen.queryByLabelText('Unread')).toBeNull());
    core.threadEmails.mockResolvedValue([FIRST, REPLY]);

    await chooseMessageAction(0, 'Unread');

    expect(core.setKeywords).toHaveBeenCalledWith(['email-2'], [], [Keyword.Seen]);
    expect(await screen.findByLabelText('Unread')).toBeOnTheScreen();
    expect(core.setThreadKeywords).toHaveBeenCalledTimes(1);
    expect(core.setKeywords).not.toHaveBeenCalledWith(expect.anything(), [Keyword.Seen], []);
  });

  it('marks a message and every later one unread from its menu', async () => {
    renderWithProviders(<ThreadScreen />);
    fireEvent.press(await screen.findByText('Claire Dubois'));
    await chooseMessageAction(0, 'Mark as Unread from Here');
    expect(core.setKeywords).toHaveBeenCalledWith(['email-1', 'email-2'], [], [Keyword.Seen]);
  });

  it('marks nothing unread from a message that left the conversation while its menu was open', async () => {
    renderWithProviders(<ThreadScreen />);
    fireEvent.press(await screen.findByText('Claire Dubois'));
    const chooseFromStaleMenu = screen.UNSAFE_root.findAll(
      (node) => node.props.email?.id === 'email-1' && 'isLast' in node.props && !('onToggle' in node.props),
    )[0].props.onAction;
    core.threadEmails.mockResolvedValue([REPLY]);
    await act(() => queryClient.invalidateQueries({ queryKey: ['thread'] }));
    await waitFor(() => expect(screen.queryByText('Claire Dubois')).toBeNull());

    await act(async () => chooseFromStaleMenu('markUnreadFromHere'));

    expect(core.setKeywords).not.toHaveBeenCalledWith(['email-2'], [], [Keyword.Seen]);
  });

  it('replies to and shows the source of the message whose menu is used', async () => {
    core.saveSource.mockResolvedValue('/cache/attachments/1-source/Atlas.txt');
    renderWithProviders(<ThreadScreen />);
    fireEvent.press(await screen.findByText('Claire Dubois'));
    await chooseMessageAction(0, 'Reply');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/compose',
      params: { mode: 'reply', emailId: 'email-1', threadId: 'thread-1', mailboxId: 'mailbox-inbox' },
    });
    await chooseMessageAction(0, 'View Source');
    expect(core.saveSource).toHaveBeenCalledWith('email-1', '/cache/attachments');
  });

  it('moves one message to the trash, offers undo and stays on the rest of the thread', async () => {
    const move = {
      sourceMailboxId: 'mailbox-inbox',
      relocation: { emailIds: ['email-2'], targetMailboxId: 'mailbox-trash' },
    };
    core.moveMessages.mockResolvedValue([move]);
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    core.threadEmails.mockResolvedValue([FIRST]);

    await chooseMessageAction(0, 'Delete');

    const [emailIds, contextMailboxId, destination, hold] = core.moveMessages.mock.calls[0];
    expect([emailIds, contextMailboxId, hold]).toEqual([['email-2'], 'mailbox-inbox', UNDO_HOLD_MS]);
    expect(Destination.Trash.instanceOf(destination)).toBe(true);
    expect(useUndoStore.getState().entry).toEqual({ label: 'Moved to Trash', moves: [move] });
    await waitFor(() => expect(screen.queryByText('Nadia Benali')).toBeNull());
    expect(screen.getByText('Claire Dubois')).toBeOnTheScreen();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it('trashes a message held in several mailboxes without offering undo', async () => {
    core.moveMessages.mockResolvedValue(
      ['mailbox-inbox', 'mailbox-archive'].map((sourceMailboxId) => ({
        sourceMailboxId,
        relocation: { emailIds: ['email-2'], targetMailboxId: 'mailbox-trash' },
      })),
    );
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    swipeableMethods.close.mockClear();

    await chooseMessageAction(0, 'Delete');

    expect(core.moveMessages).toHaveBeenCalledTimes(1);
    expect(useUndoStore.getState().entry).toBeNull();
    expect(swipeableMethods.close).not.toHaveBeenCalled();
  });

  it('puts a message back and offers no undo when deleting it moves nothing', async () => {
    core.moveMessages.mockResolvedValue([]);
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    swipeableMethods.close.mockClear();

    await chooseMessageAction(0, 'Delete');

    expect(core.moveMessages).toHaveBeenCalledTimes(1);
    expect(swipeableMethods.close).toHaveBeenCalled();
    expect(useUndoStore.getState().entry).toBeNull();
    expect(screen.getByText('Nadia Benali')).toBeOnTheScreen();
  });

  it('asks before a message slides out of the trash and deletes it for good once it has', async () => {
    mockParams = { threadId: 'thread-1', mailboxId: 'mailbox-trash' };
    core.moveMessages.mockResolvedValue([
      { sourceMailboxId: 'mailbox-trash', relocation: { emailIds: ['email-2'], targetMailboxId: undefined } },
    ]);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const timing = jest.spyOn(reanimated, 'withTiming');
    const slides = () => timing.mock.calls.filter(([target]) => target === -Dimensions.get('window').width);
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    swipeableMethods.close.mockClear();

    await chooseMessageAction(0, 'Delete');

    expect(alert).toHaveBeenCalledWith('Delete permanently?', expect.any(String), expect.any(Array));
    expect(slides()).toHaveLength(0);
    expect(core.moveMessages).not.toHaveBeenCalled();
    await act(async () => alert.mock.calls[0][2]!.find((button) => button.style === 'destructive')!.onPress!());
    expect(slides()).toHaveLength(1);
    const slideOrder = timing.mock.invocationCallOrder[timing.mock.calls.indexOf(slides()[0])];
    expect(slideOrder).toBeLessThan(core.moveMessages.mock.invocationCallOrder[0]);
    const [emailIds, contextMailboxId, destination, hold] = core.moveMessages.mock.calls[0];
    expect([emailIds, contextMailboxId, hold]).toEqual([['email-2'], 'mailbox-trash', 0]);
    expect(Destination.Trash.instanceOf(destination)).toBe(true);
    expect(useUndoStore.getState().entry).toBeNull();
    expect(swipeableMethods.close).not.toHaveBeenCalled();
  });

  it('puts a message back when deleting it from the trash only moves it into the trash', async () => {
    mockParams = { threadId: 'thread-1', mailboxId: 'mailbox-trash' };
    core.moveMessages.mockResolvedValue([
      { sourceMailboxId: 'mailbox-sent', relocation: { emailIds: ['email-2'], targetMailboxId: 'mailbox-trash' } },
    ]);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    swipeableMethods.close.mockClear();

    await chooseMessageAction(0, 'Delete');
    await act(async () => alert.mock.calls[0][2]!.find((button) => button.style === 'destructive')!.onPress!());

    expect(core.moveMessages).toHaveBeenCalledTimes(1);
    expect(swipeableMethods.close).toHaveBeenCalled();
    expect(screen.getByText('Nadia Benali')).toBeOnTheScreen();
  });

  it('leaves a message in place and closes its swipe when deleting it for good is cancelled', async () => {
    mockParams = { threadId: 'thread-1', mailboxId: 'mailbox-trash' };
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const timing = jest.spyOn(reanimated, 'withTiming');
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    swipeableMethods.close.mockClear();

    await chooseMessageAction(0, 'Delete');
    await act(async () => alert.mock.calls[0][2]!.find((button) => button.style === 'cancel')!.onPress!());

    expect(timing.mock.calls.filter(([target]) => target === -Dimensions.get('window').width)).toHaveLength(0);
    expect(core.moveMessages).not.toHaveBeenCalled();
    expect(swipeableMethods.close).toHaveBeenCalled();
    expect(screen.getByText('Nadia Benali')).toBeOnTheScreen();
  });

  it('frames the first unread message right under the header', async () => {
    core.threadEmails.mockResolvedValue(conversation(8, true).map((email, index) => (index >= 5 ? { ...email, isSeen: false } : email)));
    renderWithProviders(
      <HeaderHeightContext.Provider value={100}>
        <ThreadScreen />
      </HeaderHeightContext.Provider>,
    );
    await screen.findByText('Sender 6');
    const scrollTo = jest.spyOn(screen.UNSAFE_getByType(ScrollView).instance, 'scrollTo');
    fireEvent(screen.UNSAFE_getByType(ScrollView), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 700 } } });
    fireEvent(screen.getByText('Sender 6'), 'layout', { nativeEvent: { layout: { x: 0, y: 420, width: 390, height: 300 } } });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ y: 320, animated: false });
  });

  it('does not scroll when the first unread message is already fully visible', async () => {
    core.threadEmails.mockResolvedValue(conversation(8, true).map((email, index) => (index >= 5 ? { ...email, isSeen: false } : email)));
    renderWithProviders(
      <HeaderHeightContext.Provider value={100}>
        <ThreadScreen />
      </HeaderHeightContext.Provider>,
    );
    await screen.findByText('Sender 6');
    const scrollTo = jest.spyOn(screen.UNSAFE_getByType(ScrollView).instance, 'scrollTo');
    fireEvent(screen.UNSAFE_getByType(ScrollView), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 1200 } } });
    fireEvent(screen.getByText('Sender 6'), 'layout', { nativeEvent: { layout: { x: 0, y: 100, width: 390, height: 300 } } });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  const openUnreadThread = async () => {
    core.threadEmails.mockResolvedValue(conversation(8, true).map((email, index) => (index >= 5 ? { ...email, isSeen: false } : email)));
    renderWithProviders(
      <HeaderHeightContext.Provider value={100}>
        <ThreadScreen />
      </HeaderHeightContext.Provider>,
    );
    await screen.findByText('Sender 6');
    return jest.spyOn(screen.UNSAFE_getByType(ScrollView).instance, 'scrollTo');
  };
  const layoutOf = (y: number, height: number) => ({ nativeEvent: { layout: { x: 0, y, width: 390, height } } });

  it('waits for the scroll view to be measured before framing a message laid out first', async () => {
    const scrollTo = await openUnreadThread();
    fireEvent(screen.getByText('Sender 6'), 'layout', layoutOf(420, 300));
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent(screen.UNSAFE_getByType(ScrollView), 'layout', layoutOf(0, 700));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ y: 320, animated: false });
  });

  it('does not scroll once the scroll view is measured when the message laid out first is fully visible', async () => {
    const scrollTo = await openUnreadThread();
    fireEvent(screen.getByText('Sender 6'), 'layout', layoutOf(100, 300));
    fireEvent(screen.UNSAFE_getByType(ScrollView), 'layout', layoutOf(0, 1200));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('frames a message taller than the viewport once', async () => {
    const scrollTo = await openUnreadThread();
    fireEvent(screen.getByText('Sender 6'), 'layout', layoutOf(420, 2000));
    fireEvent(screen.UNSAFE_getByType(ScrollView), 'layout', layoutOf(0, 700));
    fireEvent(screen.UNSAFE_getByType(ScrollView), 'layout', layoutOf(0, 700));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ y: 320, animated: false });
  });

  describe('swipe buttons', () => {
    afterEach(() => jest.restoreAllMocks());

    it('centres those of every card on the list between the in-screen header and the bottom toolbar', async () => {
      const flushReactions = runAnimatedReactions();
      renderWithProviders(<ThreadScreen />);
      await screen.findByText('Nadia Benali');
      fireEvent(screen.UNSAFE_getByType(ScrollView), 'layout', layoutOf(120, 600));
      const tallCard = { pageY: -300, height: 1200 };
      const offsets = screen.UNSAFE_getAllByType(MessageCard.type).map((card) => trailingBandOffsetAfterDrag(card, tallCard, flushReactions));
      expect(offsets).toEqual([120, 120]);
    });
  });

  describe('under the native iOS header and toolbar', () => {
    beforeEach(() => {
      mockNativeChrome = true;
    });
    afterEach(() => {
      mockNativeChrome = false;
    });

    it('titles the native header and sets the swipe insets to it and the toolbar over the safe area', async () => {
      core.threadEmails.mockResolvedValue(conversation(3, true));
      renderWithProviders(
        <HeaderHeightContext.Provider value={100}>
          <ThreadScreen />
        </HeaderHeightContext.Provider>,
      );
      await screen.findByText('Sender 3');
      expect(screen.UNSAFE_getByType(Stack.Screen).props.options).toMatchObject({ headerShown: true, title: '3 Messages' });
      expect(screen.queryByText('3 Messages')).toBeNull();
      const underChrome = { top: 100, bottom: 34 + 56 };
      const visibleInsets = () => screen.UNSAFE_getAllByType(MessageCard.type).map((card) => card.props.visibleInsets.value);
      expect(visibleInsets()).toEqual([underChrome, underChrome, underChrome]);
      fireEvent(screen.UNSAFE_getByType(ScrollView), 'layout', layoutOf(0, 844));
      expect(visibleInsets()).toEqual([underChrome, underChrome, underChrome]);
    });
  });

  it('measures the list without re-rendering a card', async () => {
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    const cardProps = () => screen.UNSAFE_getAllByType(MessageCard.type).map((card) => card.props);
    const before = cardProps();
    fireEvent(screen.UNSAFE_getByType(ScrollView), 'layout', layoutOf(120, 600));
    cardProps().forEach((props, index) => expect(props).toBe(before[index]));
  });

  it('opens the message that was tapped even when a later reply of mine follows it', async () => {
    mockParams = { threadId: 'thread-1', mailboxId: 'mailbox-inbox', emailId: 'email-1' };
    core.threadEmails.mockResolvedValue([FIRST, { ...REPLY, isSeen: true }]);
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    expect(screen.queryByText('Bonjour à tous.')).toBeNull();
    expect(screen.getByText('Jeudi me convient.')).toBeOnTheScreen();
    expect(screen.UNSAFE_getAllByType(MessageBody.type)).toHaveLength(1);
  });

  it('expands and marks read the message of a notification that syncs after the conversation opened', async () => {
    const LATE = makeEmail({ id: 'email-3', from: [{ name: 'Paul Girard', email: 'paul@example.org' }], isSeen: false, preview: 'Je confirme.' });
    mockParams = { threadId: 'thread-1', mailboxId: 'mailbox-inbox', emailId: 'email-3' };
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    core.threadEmails.mockResolvedValue([FIRST, REPLY, LATE]);
    await act(() => queryClient.invalidateQueries({ queryKey: ['thread'] }));
    await screen.findByText('Paul Girard');
    expect(screen.queryByText('Je confirme.')).toBeNull();
    await waitFor(() => expect(core.setKeywords).toHaveBeenCalledWith(['email-3'], [Keyword.Seen], []));
  });

  it('opens on fresh messages instead of a stale cached conversation', async () => {
    queryClient.setQueryData(queryKeys.thread('thread-1', 'mailbox-inbox'), [FIRST]);
    await queryClient.invalidateQueries({ queryKey: ['thread'], refetchType: 'none' });
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    await waitFor(() =>
      expect(core.setThreadKeywords).toHaveBeenCalledWith('mailbox-inbox', 'thread-1', [Keyword.Seen], []),
    );
    expect(screen.queryByText('Jeudi me convient.')).toBeNull();
    expect(core.setKeywords).not.toHaveBeenCalled();
  });

  it('leaves messages that arrived during the visit unread after marking the thread unread', async () => {
    const LATE = makeEmail({ id: 'email-3', from: [{ name: 'Paul Girard', email: 'paul@example.org' }], isSeen: false });
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    core.threadEmails.mockResolvedValue([FIRST, REPLY, LATE]);
    await act(() => queryClient.invalidateQueries({ queryKey: ['thread'] }));
    fireEvent.press(await screen.findByText('Paul Girard'));
    await waitFor(() => expect(core.setKeywords).toHaveBeenCalledTimes(1));

    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    const threadUnread = (await screen.findAllByRole('button', { name: 'Unread' })).at(-1)!;
    await act(async () => fireEvent.press(threadUnread));
    expect(mockRouter.back).toHaveBeenCalled();
    core.threadEmails.mockResolvedValue([{ ...FIRST, isSeen: false }, REPLY, LATE]);
    await act(() => queryClient.invalidateQueries({ queryKey: ['thread'] }));
    await waitFor(() => expect(screen.getByText('Claire Dubois')).toHaveStyle({ fontWeight: '700' }));

    expect(core.setThreadKeywords).toHaveBeenLastCalledWith('mailbox-inbox', 'thread-1', [], [Keyword.Seen]);
    expect(core.setKeywords).toHaveBeenCalledTimes(1);
  });

  it('shows a message that arrives during the visit unread and marks it read once it is expanded', async () => {
    const LATE = makeEmail({
      id: 'email-3',
      from: [{ name: 'Paul Girard', email: 'paul@example.org' }],
      isSeen: false,
      receivedAt: NOW - 60_000,
    });
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    core.threadEmails.mockResolvedValue([FIRST, REPLY, LATE]);
    await act(() => queryClient.invalidateQueries({ queryKey: ['thread'] }));
    expect(await screen.findByText('Paul Girard')).toBeOnTheScreen();
    await act(async () => undefined);
    expect(core.setKeywords).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText('Paul Girard'));

    await waitFor(() => expect(core.setKeywords).toHaveBeenCalledWith(['email-3'], [Keyword.Seen], []));
  });

  it('keeps a message that arrives under another screen unread when the thread is shown again', async () => {
    const LATE = makeEmail({
      id: 'email-3',
      from: [{ name: 'Paul Girard', email: 'paul@example.org' }],
      isSeen: false,
      receivedAt: NOW - 60_000,
    });
    const { rerender } = renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    mockFocused = false;
    core.threadEmails.mockResolvedValue([FIRST, REPLY, LATE]);
    await act(() => queryClient.invalidateQueries({ queryKey: ['thread'] }));
    expect(await screen.findByText('Paul Girard')).toBeOnTheScreen();
    expect(core.setKeywords).not.toHaveBeenCalled();

    mockFocused = true;
    rerender(<ThreadScreen />);
    await act(async () => undefined);
    expect(core.setKeywords).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText('Paul Girard'));

    await waitFor(() => expect(core.setKeywords).toHaveBeenCalledWith(['email-3'], [Keyword.Seen], []));
  });

  it('keeps delete last in the Android reader bar', async () => {
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    const barLabels = ['Move…', 'Flag', 'Reply', 'More', 'Delete'];
    const shown = screen.getAllByRole('button').map((button) => button.props.accessibilityLabel);
    expect(shown.filter((label) => barLabels.includes(label)).slice(-barLabels.length)).toEqual(barLabels);
  });

  it('reads, flags and deletes the conversation in every inbox when opened from All Inboxes', async () => {
    mockParams = { threadId: 'thread-1', mailboxId: 'mailbox-inbox', unified: '1' };
    core.moveUnifiedThread.mockResolvedValue([
      { sourceMailboxId: 'mailbox-inbox', relocation: { emailIds: ['email-1'], targetMailboxId: 'mailbox-trash' } },
    ]);
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    await waitFor(() =>
      expect(core.setUnifiedThreadKeywords).toHaveBeenCalledWith('mailbox-inbox', 'thread-1', [Keyword.Seen], []),
    );

    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Flag' })));
    expect(core.setUnifiedThreadKeywords).toHaveBeenLastCalledWith('mailbox-inbox', 'thread-1', [Keyword.Flagged], []);
    expect(core.setThreadKeywords).not.toHaveBeenCalled();

    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Delete' })));
    expect(core.moveUnifiedThread.mock.calls[0].slice(0, 2)).toEqual(['mailbox-inbox', 'thread-1']);
    expect(core.moveThread).not.toHaveBeenCalled();
  });

  it('deletes from the toolbar and goes back', async () => {
    core.moveThread.mockResolvedValue({ emailIds: ['email-1'], targetMailboxId: 'mailbox-trash' });
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Delete' })));
    expect(Destination.Trash.instanceOf(core.moveThread.mock.calls[0][2])).toBe(true);
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it('goes back once when the conversation disappears after leaving', async () => {
    core.moveThread.mockResolvedValue({ emailIds: ['email-1'], targetMailboxId: 'mailbox-trash' });
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    core.threadEmails.mockResolvedValue([]);
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Delete' })));
    await act(() => queryClient.invalidateQueries({ queryKey: ['thread'] }));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  it('goes back when the conversation is no longer there', async () => {
    core.threadEmails.mockResolvedValue([]);
    renderWithProviders(<ThreadScreen />);
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
  });

  it('offers Not Junk when reading junk', async () => {
    mockParams = { threadId: 'thread-1', mailboxId: 'mailbox-junk' };
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    expect(await screen.findByRole('button', { name: 'Not Junk' })).toBeOnTheScreen();
  });

  describe('mailing lists', () => {
    const LIST_BODY = {
      text: 'Les nouvelles de la semaine.',
      bcc: [], hasRemoteContent: false,
      attachments: [],
      unsubscribe: { httpsUrl: 'https://lists.example/leave', mailto: undefined, oneClick: false },
    };

    it('says nothing for an ordinary message', async () => {
      renderWithProviders(<ThreadScreen />);
      await screen.findByText('Nadia Benali');
      expect(screen.queryByText(i18n.t('reader.mailingList'))).toBeNull();
    });

    it('opens the unsubscribe page when the list only has one', async () => {
      core.body.mockResolvedValue(LIST_BODY);
      core.unsubscribe.mockResolvedValue(new UnsubscribeOutcome.OpenInBrowser({ url: 'https://lists.example/leave' }));
      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
      const alert = jest.spyOn(Alert, 'alert');
      renderWithProviders(<ThreadScreen />);
      fireEvent.press(await screen.findByRole('button', { name: i18n.t('reader.unsubscribe') }));
      await act(async () => alert.mock.calls[0][2]!.find((button) => button.style !== 'cancel')!.onPress!());

      expect(core.unsubscribe).toHaveBeenCalledWith('email-2');
      expect(openURL).toHaveBeenCalledWith('https://lists.example/leave');
    });

    it('confirms once the list has been told', async () => {
      core.body.mockResolvedValue(LIST_BODY);
      core.unsubscribe.mockResolvedValue(new UnsubscribeOutcome.Done());
      const alert = jest.spyOn(Alert, 'alert');
      renderWithProviders(<ThreadScreen />);
      fireEvent.press(await screen.findByRole('button', { name: i18n.t('reader.unsubscribe') }));
      await act(async () => alert.mock.calls[0][2]!.find((button) => button.style !== 'cancel')!.onPress!());

      expect(await screen.findByText(i18n.t('reader.unsubscribed'))).toBeOnTheScreen();
    });

    it('remembers the unsubscription when the message is opened again', async () => {
      core.body.mockResolvedValue({ ...LIST_BODY, unsubscribe: { httpsUrl: undefined, mailto: 'mailto:leave@news.example', oneClick: false } });
      core.unsubscribe.mockResolvedValue(new UnsubscribeOutcome.Done());
      const alert = jest.spyOn(Alert, 'alert');
      const first = renderWithProviders(<ThreadScreen />);
      fireEvent.press(await screen.findByRole('button', { name: i18n.t('reader.unsubscribe') }));
      await act(async () => alert.mock.calls[0][2]!.find((button) => button.style !== 'cancel')!.onPress!());
      await screen.findByText(i18n.t('reader.unsubscribed'));
      first.unmount();

      renderWithProviders(<ThreadScreen />);

      expect(await screen.findByText(i18n.t('reader.unsubscribed'))).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: i18n.t('reader.unsubscribe') })).toBeNull();
    });
  });

  it('offers reply, reply all and forward from the reply button', async () => {
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    fireEvent.press(screen.getByRole('button', { name: 'Reply' }));
    fireEvent.press(await screen.findByText('Reply All'));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/compose',
      params: { mode: 'replyAll', emailId: 'email-2', threadId: 'thread-1', mailboxId: 'mailbox-inbox' },
    });
  });

  it('shows the source of the only message as plain text from the More menu', async () => {
    core.threadEmails.mockResolvedValue(conversation(1, true));
    core.saveSource.mockResolvedValue('/cache/attachments/2-source/Re: Atlas.txt');
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Sender 1');
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await act(async () => fireEvent.press(await screen.findByText('View Source')));
    expect(core.saveSource).toHaveBeenCalledWith('email-1', '/cache/attachments');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/attachment',
      params: { uri: 'file:///cache/attachments/2-source/Re%3A%20Atlas.txt', name: 'Message Source', mimeType: 'text/plain' },
    });
  });

  it('leaves the source to each message when the thread holds several', async () => {
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Nadia Benali');
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    expect(await screen.findByText('Categorize Sender')).toBeOnTheScreen();
    expect(screen.queryByText('View Source')).toBeNull();
  });

  it('says so when the source cannot be downloaded', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    core.threadEmails.mockResolvedValue(conversation(1, true));
    core.saveSource.mockRejectedValue(new Error('offline'));
    renderWithProviders(<ThreadScreen />);
    await screen.findByText('Sender 1');
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await act(async () => fireEvent.press(await screen.findByText('View Source')));
    expect(alert).toHaveBeenCalledWith("The message couldn't be downloaded.");
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});
