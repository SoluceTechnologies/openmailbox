import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';
import ReanimatedSwipeable, { SwipeDirection } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { Category, Destination, Keyword, MailboxRole } from '@openmailbox/mail-core';

import MailboxScreen from '../../app/mailbox/[id]';
import { EMPTY_THREAD_FILTER } from '@/core/hooks';
import { queryClient, queryKeys } from '@/core/queryClient';
import { DEFAULT_FILTER_CRITERIA } from '@/features/threads/threadFilter';
import { useSettingsStore } from '@/stores/settingsStore';
import { useUndoStore } from '@/stores/undoStore';
import i18n from '@/utils/i18n';

import { core, makeAccount, makeEmail, makeMailbox, makeThread, NOW } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

const reanimated = jest.requireMock<{ withTiming: (target: number, config?: object, callback?: (finished: boolean) => void) => number }>(
  'react-native-reanimated',
);

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };

function swipeFirstRow() {
  act(() => screen.UNSAFE_getAllByType(ReanimatedSwipeable)[0].props.onSwipeableOpenStartDrag?.(SwipeDirection.LEFT));
}
let mockParams = { id: 'unified' };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => mockRouter,
  router: { back: () => mockRouter.back(), replace: (href: string) => mockRouter.replace(href), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
}));

const UNREAD = makeThread();
const READ = makeThread({
  key: 'mailbox-inbox:thread-2',
  latest: makeEmail({ id: 'email-2', threadId: 'thread-2', subject: 'Facture disponible', isSeen: true }),
});

describe('thread list', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    await i18n.changeLanguage('en');
  });

  afterAll(() => jest.useRealTimers());

  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { id: 'unified' };
    useSettingsStore.setState({ inboxFilter: 'primary', categorySeenAt: {}, filterEnabled: false, filterCriteria: DEFAULT_FILTER_CRITERIA, categoriesEnabled: true, inboxOnlyDefaultAccount: false, defaultAccountId: null });
    queryClient.clear();
    queryClient.setQueryData(queryKeys.accounts, [makeAccount()]);
    queryClient.setQueryData(queryKeys.mailboxes, [makeMailbox({ unreadCount: 1 })]);
    core.listThreads.mockImplementation(async (_scope, filter) => ({ threads: filter.unread ? [UNREAD] : [UNREAD, READ] }));
  });

  it('lists the threads of every inbox under the unread count', async () => {
    renderWithProviders(<MailboxScreen />);
    expect(screen.getByText('All Inboxes')).toBeOnTheScreen();
    expect(screen.getByText('1 unread')).toBeOnTheScreen();
    expect(await screen.findByText('Facture disponible')).toBeOnTheScreen();
    expect(screen.getByText('Lancement du projet Atlas')).toBeOnTheScreen();
  });

  it('shows only the default account in the unified inbox when the setting asks for it', async () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount(), makeAccount({ id: 'account-2', email: 'bob@example.com' })]);
    useSettingsStore.setState({ inboxOnlyDefaultAccount: true, defaultAccountId: 'account-2' });
    renderWithProviders(<MailboxScreen />);
    await waitFor(() => expect(core.listThreads.mock.calls.find((call) => call[4] === 50)).toBeDefined());
    expect(core.listThreads.mock.calls.find((call) => call[4] === 50)?.[1].accountIds).toEqual(['account-2']);
  });

  it('counts only the default account in the header when the inbox is narrowed', async () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount(), makeAccount({ id: 'account-2', email: 'bob@example.com' })]);
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox({ unreadCount: 1, inUnified: true }),
      makeMailbox({ id: 'mailbox-inbox-2', accountId: 'account-2', unreadCount: 2, inUnified: true }),
    ]);
    useSettingsStore.setState({ inboxOnlyDefaultAccount: true, defaultAccountId: 'account-2' });
    renderWithProviders(<MailboxScreen />);
    expect(await screen.findByText(/bob@example\.com · 2 unread/)).toBeOnTheScreen();
  });

  it('falls back to the first account when no default account has been chosen yet', async () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount(), makeAccount({ id: 'account-2', email: 'bob@example.com' })]);
    useSettingsStore.setState({ inboxOnlyDefaultAccount: true, defaultAccountId: null });
    renderWithProviders(<MailboxScreen />);
    await waitFor(() => expect(core.listThreads.mock.calls.find((call) => call[4] === 50)).toBeDefined());
    expect(core.listThreads.mock.calls.find((call) => call[4] === 50)?.[1].accountIds).toEqual(['account-1']);
  });

  it('falls back to the first account, as the settings do, when the stored default was removed', async () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount(), makeAccount({ id: 'account-2', email: 'bob@example.com' })]);
    useSettingsStore.setState({ inboxOnlyDefaultAccount: true, defaultAccountId: 'removed' });
    renderWithProviders(<MailboxScreen />);
    await waitFor(() => expect(core.listThreads.mock.calls.find((call) => call[4] === 50)).toBeDefined());
    expect(core.listThreads.mock.calls.find((call) => call[4] === 50)?.[1].accountIds).toEqual(['account-1']);
  });

  it('looks for new mail in the categories of the default account only', async () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount(), makeAccount({ id: 'account-2', email: 'bob@example.com' })]);
    useSettingsStore.setState({ inboxOnlyDefaultAccount: true, defaultAccountId: 'account-2' });
    renderWithProviders(<MailboxScreen />);
    await waitFor(() => expect(core.listThreads.mock.calls.some((call) => call[4] === 1)).toBe(true));
    const looked = core.listThreads.mock.calls.filter((call) => call[4] === 1).map((call) => call[1].accountIds);
    expect(looked.every((accountIds) => accountIds.join() === 'account-2')).toBe(true);
  });

  it('leaves every account in the unified inbox when the setting is off', async () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount(), makeAccount({ id: 'account-2', email: 'bob@example.com' })]);
    useSettingsStore.setState({ inboxOnlyDefaultAccount: false, defaultAccountId: 'account-2' });
    renderWithProviders(<MailboxScreen />);
    await waitFor(() => expect(core.listThreads.mock.calls.find((call) => call[4] === 50)).toBeDefined());
    expect(core.listThreads.mock.calls.find((call) => call[4] === 50)?.[1].accountIds).toEqual([]);
  });

  it('counts the unread mail of the folders shown in All Inboxes', async () => {
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox({ unreadCount: 1 }),
      makeMailbox({ id: 'newsletters', name: 'Newsletters', role: undefined, unreadCount: 2, inUnified: true }),
      makeMailbox({ id: 'receipts', name: 'Receipts', role: undefined, unreadCount: 5 }),
    ]);
    renderWithProviders(<MailboxScreen />);
    expect(screen.getByText('3 unread')).toBeOnTheScreen();
    expect(await screen.findByText('Facture disponible')).toBeOnTheScreen();
  });

  it('filters from the bottom pill and opens the filters sheet', async () => {
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Facture disponible');
    expect(screen.queryByText('Filtered by')).toBeNull();

    fireEvent.press(screen.getByRole('button', { name: 'Filter' }));
    await waitFor(() => expect(screen.queryByText('Facture disponible')).toBeNull());
    expect(core.listThreads).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ unread: true }), Category.Primary, undefined, 50);
    expect(useSettingsStore.getState().filterEnabled).toBe(true);

    fireEvent.press(screen.getByRole('button', { name: 'Filtered by Unread' }));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/filters', params: { unified: '1' } });
  });

  it('keeps mail received since local midnight for today', async () => {
    useSettingsStore.setState({ filterEnabled: true, filterCriteria: { ...DEFAULT_FILTER_CRITERIA, unread: false, today: true } });
    const dayLabel = jest.spyOn(Date.prototype, 'toDateString').mockReturnValue('day label');
    renderWithProviders(<MailboxScreen />);
    await waitFor(() => expect(core.listThreads).toHaveBeenCalled());
    const midnight = new Date(NOW);
    midnight.setHours(0, 0, 0, 0);
    expect(core.listThreads.mock.calls.find((call) => call[4] === 50)?.[1].since).toBe(midnight.getTime());
    dayLabel.mockRestore();
  });

  it('keeps an opened thread listed until the filter is turned off', async () => {
    useSettingsStore.setState({ filterEnabled: true });
    let read = false;
    core.listThreads.mockImplementation(async (_scope, filter) => ({
      threads: !filter.unread || !read || filter.keepThreadIds.includes(UNREAD.threadId) ? [UNREAD] : [],
    }));
    renderWithProviders(<MailboxScreen />);
    fireEvent.press(await screen.findByText('Lancement du projet Atlas'));
    read = true;
    await act(() => queryClient.invalidateQueries({ queryKey: ['threads'] }));
    expect(screen.getByText('Lancement du projet Atlas')).toBeOnTheScreen();
    expect(core.listThreads.mock.lastCall?.[1].keepThreadIds).toEqual([UNREAD.threadId]);

    fireEvent.press(screen.getByRole('button', { name: 'Filter' }));
    fireEvent.press(screen.getByRole('button', { name: 'Filter' }));
    expect(await screen.findByText('No Mail Matches the Filter')).toBeOnTheScreen();
    expect(core.listThreads.mock.lastCall?.[1].keepThreadIds).toEqual([]);
  });

  it('marks the categories that received unread mail since their list was last shown', async () => {
    const newUpdate = makeThread({ threadId: 'thread-update', lastReceivedAt: NOW });
    const oldPromotion = makeThread({ threadId: 'thread-promotion', lastReceivedAt: NOW - 60_000 });
    useSettingsStore.setState({ categorySeenAt: { updates: NOW - 120_000, promotions: NOW - 60_000 } });
    core.listThreads.mockImplementation(async (_scope, filter, category, _cursor, limit) => ({
      threads:
        limit === 1
          ? category === Category.Updates
            ? [newUpdate]
            : category === Category.Promotions
              ? [oldPromotion]
              : []
          : category === Category.Updates
            ? [newUpdate]
            : filter.unread
              ? [UNREAD]
              : [UNREAD, READ],
    }));
    renderWithProviders(<MailboxScreen />);
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Updates' })).toHaveAccessibilityValue({ text: 'New mail' }));
    expect(screen.getByRole('tab', { name: 'Promotions' })).not.toHaveAccessibilityValue({ text: 'New mail' });

    fireEvent.press(screen.getByRole('tab', { name: 'Updates' }));
    await waitFor(() => expect(useSettingsStore.getState().categorySeenAt.updates).toBe(NOW));
    fireEvent.press(screen.getByRole('tab', { name: 'Primary' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Updates' })).not.toHaveAccessibilityValue({ text: 'New mail' }));
  });

  it('shows one inbox category at a time and remembers the choice', async () => {
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Facture disponible');
    expect(core.listThreads).toHaveBeenCalledWith(expect.anything(), EMPTY_THREAD_FILTER, Category.Primary, undefined, 50);
    fireEvent.press(screen.getByRole('tab', { name: 'Promotions' }));
    await waitFor(() =>
      expect(core.listThreads).toHaveBeenCalledWith(expect.anything(), EMPTY_THREAD_FILTER, Category.Promotions, undefined, 50),
    );
    expect(useSettingsStore.getState().inboxFilter).toBe('promotions');
    fireEvent.press(screen.getByRole('tab', { name: 'All Mail' }));
    await waitFor(() => expect(core.listThreads).toHaveBeenCalledWith(expect.anything(), EMPTY_THREAD_FILTER, undefined, undefined, 50));
  });

  describe('with categories turned off', () => {
    beforeEach(() => useSettingsStore.setState({ categoriesEnabled: false }));

    it('lists every inbox thread without the category bar', async () => {
      renderWithProviders(<MailboxScreen />);
      await screen.findByText('Facture disponible');
      expect(core.listThreads).toHaveBeenCalledWith(expect.anything(), EMPTY_THREAD_FILTER, undefined, undefined, 50);
      expect(core.listThreads).not.toHaveBeenCalledWith(expect.anything(), EMPTY_THREAD_FILTER, Category.Primary, undefined, 50);
      expect(screen.queryByRole('tab', { name: 'Promotions' })).toBeNull();
    });

    it('remembers the tab for when categories come back', async () => {
      useSettingsStore.setState({ inboxFilter: 'promotions' });
      renderWithProviders(<MailboxScreen />);
      await waitFor(() => expect(core.listThreads).toHaveBeenCalledWith(expect.anything(), EMPTY_THREAD_FILTER, undefined, undefined, 50));
      act(() => useSettingsStore.setState({ categoriesEnabled: true }));
      await waitFor(() => expect(core.listThreads).toHaveBeenCalledWith(expect.anything(), EMPTY_THREAD_FILTER, Category.Promotions, undefined, 50));
      expect(screen.getByRole('tab', { name: 'Promotions' })).toBeSelected();
    });

    it('applies the filters the same way', async () => {
      useSettingsStore.setState({ filterEnabled: true });
      renderWithProviders(<MailboxScreen />);
      await waitFor(() => expect(screen.queryByText('Facture disponible')).toBeNull());
      expect(core.listThreads).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ unread: true }), undefined, undefined, 50);
    });

    it('offers no category for the sender', async () => {
      renderWithProviders(<MailboxScreen />);
      await screen.findByText('Facture disponible');
      swipeFirstRow();
      fireEvent.press(screen.getAllByRole('button', { name: 'More' })[0]);
      expect(await screen.findByText('Move…')).toBeOnTheScreen();
      expect(screen.queryByText(i18n.t('threads.categorize'))).toBeNull();
    });
  });

  it('offers a category for the sender of an inbox thread', async () => {
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Facture disponible');
    swipeFirstRow();
    fireEvent.press(screen.getAllByRole('button', { name: 'More' })[0]);
    expect(await screen.findByText(i18n.t('threads.categorize'))).toBeOnTheScreen();
  });

  it('lists every thread of other folders, without categories', async () => {
    mockParams = { id: 'mailbox-archive' };
    queryClient.setQueryData(queryKeys.mailboxes, [makeMailbox({ id: 'mailbox-archive', role: MailboxRole.Archive, name: 'Archive' })]);
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Facture disponible');
    expect(screen.queryByRole('tab', { name: 'Promotions' })).toBeNull();
    expect(core.listThreads).toHaveBeenCalledWith(expect.anything(), EMPTY_THREAD_FILTER, undefined, undefined, 50);
  });

  it('slides a row away before a full swipe archives its whole conversation from All Inboxes', async () => {
    useSettingsStore.setState({ swipeLeft: 'archive' });
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox({ unreadCount: 1 }),
      makeMailbox({ id: 'mailbox-archive', name: 'Archive', role: MailboxRole.Archive }),
    ]);
    core.moveUnifiedThread.mockResolvedValue([
      { sourceMailboxId: 'mailbox-inbox', relocation: { emailIds: ['email-1'], targetMailboxId: 'mailbox-archive' } },
      { sourceMailboxId: 'mailbox-projects', relocation: { emailIds: ['email-2'], targetMailboxId: 'mailbox-archive' } },
    ]);
    const timing = jest.spyOn(reanimated, 'withTiming');
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Lancement du projet Atlas');
    const row = screen.UNSAFE_getAllByType(ReanimatedSwipeable)[0];
    swipeFirstRow();
    act(() => screen.UNSAFE_getAllByProps({ side: 'right' }).find((node) => node.props.onArm)?.props.onArm('right'));

    await act(async () => row.props.onSwipeableWillOpen(SwipeDirection.LEFT));

    const slide = timing.mock.calls.findIndex(([target]) => target === -Dimensions.get('window').width);
    expect(slide).toBeGreaterThanOrEqual(0);
    expect(timing.mock.invocationCallOrder[slide]).toBeLessThan(core.moveUnifiedThread.mock.invocationCallOrder[0]);
    expect(core.moveUnifiedThread.mock.calls[0].slice(0, 2)).toEqual(['mailbox-inbox', 'thread-1']);
    expect(Destination.Archive.instanceOf(core.moveUnifiedThread.mock.calls[0][2])).toBe(true);
    expect(core.moveThread).not.toHaveBeenCalled();
    timing.mockRestore();

    await act(() => useUndoStore.getState().undo());
    expect(
      core.moveEmails.mock.calls.map(([emailIds, fromMailboxId, destination]) => [
        emailIds,
        fromMailboxId,
        Destination.Mailbox.instanceOf(destination) && destination.inner.mailboxId,
      ]),
    ).toEqual([
      [['email-1'], 'mailbox-archive', 'mailbox-inbox'],
      [['email-2'], 'mailbox-archive', 'mailbox-projects'],
    ]);
  });

  it('tells the row its archive failed so it slides back', async () => {
    mockParams = { id: 'mailbox-inbox' };
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox({ unreadCount: 1 }),
      makeMailbox({ id: 'mailbox-archive', name: 'Archive', role: MailboxRole.Archive }),
    ]);
    core.moveThread.mockRejectedValueOnce(new Error('connection lost'));
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Lancement du projet Atlas');
    const row = screen.UNSAFE_root.findAll((node) => typeof node.props.onAction === 'function' && node.props.thread)[0];

    const done = await act(() => row.props.onAction('archive', row.props.thread, async () => undefined));

    expect(core.moveThread).toHaveBeenCalledTimes(1);
    expect(done).toBe(false);
  });

  it('opens a thread of All Inboxes in the mailbox it was listed from, as part of All Inboxes', async () => {
    renderWithProviders(<MailboxScreen />);
    fireEvent.press(await screen.findByText('Facture disponible'));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/thread/[threadId]',
      params: { threadId: 'thread-2', mailboxId: 'mailbox-inbox', unified: '1' },
    });
  });

  it('opens a thread of a mailbox in that mailbox only', async () => {
    mockParams = { id: 'mailbox-inbox' };
    renderWithProviders(<MailboxScreen />);
    fireEvent.press(await screen.findByText('Facture disponible'));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/thread/[threadId]',
      params: { threadId: 'thread-2', mailboxId: 'mailbox-inbox' },
    });
  });

  it('reads a conversation of All Inboxes in every inbox from the swipe, and only in its mailbox elsewhere', async () => {
    useSettingsStore.setState({ swipeRight: 'read' });
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Lancement du projet Atlas');
    act(() => screen.UNSAFE_getAllByType(ReanimatedSwipeable)[0].props.onSwipeableOpenStartDrag?.(SwipeDirection.RIGHT));
    await act(async () => fireEvent.press(screen.getAllByRole('button', { name: 'Read' })[0]));
    expect(core.setUnifiedThreadKeywords).toHaveBeenCalledWith('mailbox-inbox', 'thread-1', [Keyword.Seen], []);
    expect(core.setThreadKeywords).not.toHaveBeenCalled();
    screen.unmount();

    mockParams = { id: 'mailbox-inbox' };
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Lancement du projet Atlas');
    act(() => screen.UNSAFE_getAllByType(ReanimatedSwipeable)[0].props.onSwipeableOpenStartDrag?.(SwipeDirection.RIGHT));
    await act(async () => fireEvent.press(screen.getAllByRole('button', { name: 'Read' })[0]));
    expect(core.setThreadKeywords).toHaveBeenCalledWith('mailbox-inbox', 'thread-1', [Keyword.Seen], []);
    expect(core.setUnifiedThreadKeywords).toHaveBeenCalledTimes(1);
  });

  it('opens a draft in the composer to keep writing it, listed under its recipients', async () => {
    mockParams = { id: 'mailbox-drafts' };
    queryClient.setQueryData(queryKeys.mailboxes, [makeMailbox({ id: 'mailbox-drafts', role: MailboxRole.Drafts, name: 'Drafts' })]);
    const draft = makeThread({
      key: 'mailbox-drafts:thread-9',
      mailboxId: 'mailbox-drafts',
      threadId: 'thread-9',
      latest: makeEmail({ id: 'draft-1', threadId: 'thread-9', subject: 'Budget', to: [{ name: 'Bob Martin', email: 'bob@example.org' }] }),
    });
    core.listThreads.mockResolvedValue({ threads: [draft] });
    renderWithProviders(<MailboxScreen />);
    fireEvent.press(await screen.findByText('Bob Martin'));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/compose',
      params: { mode: 'draft', emailId: 'draft-1', threadId: 'thread-9', mailboxId: 'mailbox-drafts', accountId: 'account-1' },
    });
  });

  it('says so when there is no mail', async () => {
    core.listThreads.mockResolvedValue({ threads: [] });
    renderWithProviders(<MailboxScreen />);
    expect(await screen.findByText(i18n.t('threads.empty'))).toBeOnTheScreen();
  });

  it('previews a thread on long press without marking it read', async () => {
    core.body.mockResolvedValue({ text: 'Bonjour, voici la facture du mois.', bcc: [], hasRemoteContent: false, attachments: [] });
    renderWithProviders(<MailboxScreen />);
    fireEvent(await screen.findByText('Facture disponible'), 'longPress');

    expect(await screen.findByText('Bonjour, voici la facture du mois.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Reply All' })).toBeOnTheScreen();
    expect(core.setThreadKeywords).not.toHaveBeenCalled();
    expect(core.setUnifiedThreadKeywords).not.toHaveBeenCalled();
  });

  it('moves junk back to the inbox from the preview', async () => {
    mockParams = { id: 'mailbox-junk' };
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox({ unreadCount: 1 }),
      makeMailbox({ id: 'mailbox-junk', name: 'Junk', role: MailboxRole.Junk }),
      makeMailbox({ id: 'mailbox-trash', name: 'Trash', role: MailboxRole.Trash }),
    ]);
    const junk = makeThread({ key: 'mailbox-junk:thread-9', mailboxId: 'mailbox-junk' });
    core.listThreads.mockResolvedValue({ threads: [junk] });
    core.moveThread.mockResolvedValue({ emailIds: ['email-1'], targetMailboxId: 'mailbox-inbox' });
    renderWithProviders(<MailboxScreen />);
    fireEvent(await screen.findByText('Lancement du projet Atlas'), 'longPress');

    await act(async () => fireEvent.press(await screen.findByRole('button', { name: 'Not Junk' })));

    const [mailboxId, , destination, hold] = core.moveThread.mock.calls[0];
    expect(mailboxId).toBe('mailbox-junk');
    expect(Destination.Inbox.instanceOf(destination)).toBe(true);
    expect(hold).toBe(5000);
  });

  it('moves a thread to the folder picked from Move…', async () => {
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox({ unreadCount: 1 }),
      makeMailbox({ id: 'mailbox-clients', name: 'Clients', role: undefined }),
    ]);
    core.moveUnifiedThread.mockResolvedValue([
      { sourceMailboxId: 'mailbox-inbox', relocation: { emailIds: ['email-1'], targetMailboxId: 'mailbox-clients' } },
    ]);
    renderWithProviders(<MailboxScreen />);
    fireEvent(await screen.findByText('Facture disponible'), 'longPress');
    fireEvent.press(await screen.findByRole('button', { name: 'Move…' }));

    await act(async () => fireEvent.press(await screen.findByRole('button', { name: 'Clients' })));

    const [, , destination] = core.moveUnifiedThread.mock.calls[0];
    expect(Destination.Mailbox.instanceOf(destination) && destination.inner.mailboxId).toBe('mailbox-clients');
  });

  describe('selection', () => {
    const OTHER_ACCOUNT_THREAD = makeThread({
      key: 'bob-inbox:thread-3',
      mailboxId: 'bob-inbox',
      accountId: 'account-2',
      latest: makeEmail({ id: 'email-3', threadId: 'thread-3', accountId: 'account-2', subject: 'Devis signé' }),
    });

    beforeEach(() => {
      queryClient.setQueryData(queryKeys.accounts, [makeAccount(), makeAccount({ id: 'account-2', email: 'bob@example.org' })]);
      queryClient.setQueryData(queryKeys.mailboxes, [
        makeMailbox({ unreadCount: 1 }),
        makeMailbox({ id: 'mailbox-archive', name: 'Archive', role: MailboxRole.Archive }),
        makeMailbox({ id: 'bob-inbox', accountId: 'account-2' }),
        makeMailbox({ id: 'bob-archive', accountId: 'account-2', name: 'Archive', role: MailboxRole.Archive }),
      ]);
      core.listThreads.mockResolvedValue({ threads: [UNREAD, READ, OTHER_ACCOUNT_THREAD] });
      core.moveUnifiedThread.mockImplementation(async (mailboxId) => [
        {
          sourceMailboxId: mailboxId,
          relocation: { emailIds: [`${mailboxId}-email`], targetMailboxId: mailboxId === 'bob-inbox' ? 'bob-archive' : 'mailbox-archive' },
        },
      ]);
    });

    it('turns rows into checkboxes', async () => {
      renderWithProviders(<MailboxScreen />);
      await screen.findByText('Devis signé');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      expect(screen.getAllByRole('checkbox')).toHaveLength(3);
      fireEvent.press(screen.getByText('Facture disponible'));
      expect(screen.getByText('1 selected')).toBeOnTheScreen();
      expect(mockRouter.push).not.toHaveBeenCalled();
    });

    it('selects and deselects every listed thread from the header', async () => {
      renderWithProviders(<MailboxScreen />);
      await screen.findByText('Devis signé');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();

      fireEvent.press(screen.getByRole('button', { name: 'Select All' }));
      expect(screen.getByText('3 selected')).toBeOnTheScreen();
      expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(3);

      fireEvent.press(screen.getByRole('button', { name: 'Deselect All' }));
      expect(screen.getByText('0 selected')).toBeOnTheScreen();

      fireEvent.press(screen.getByRole('button', { name: 'Done' }));
      expect(screen.getByRole('button', { name: 'Back' })).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Select' })).toBeOnTheScreen();
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    });

    it('clears the selection when switching category', async () => {
      const promotions = [1, 2, 3].map((n) =>
        makeThread({ latest: makeEmail({ id: `promo-email-${n}`, threadId: `promo-${n}`, subject: `Promo ${n}` }) }),
      );
      core.listThreads.mockImplementation(async (_scope, _filter, category) => ({
        threads: category === Category.Promotions ? promotions : [UNREAD, READ, OTHER_ACCOUNT_THREAD],
      }));
      renderWithProviders(<MailboxScreen />);
      await screen.findByText('Devis signé');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByRole('button', { name: 'Select All' }));
      fireEvent.press(screen.getByRole('tab', { name: 'Promotions' }));
      await screen.findByText('Promo 1');
      expect(screen.getByText('0 selected')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();

      fireEvent.press(screen.getByRole('button', { name: 'Select All' }));
      expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(3);
      expect(screen.getByRole('button', { name: 'Deselect All' })).toBeOnTheScreen();
    });

    it('leaves out a selected thread that is no longer listed', async () => {
      renderWithProviders(<MailboxScreen />);
      await screen.findByText('Devis signé');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Facture disponible'));
      fireEvent.press(screen.getByText('Devis signé'));

      core.listThreads.mockResolvedValue({ threads: [UNREAD, READ] });
      await act(() => queryClient.invalidateQueries({ queryKey: ['threads'] }));
      await waitFor(() => expect(screen.queryByText('Devis signé')).toBeNull());
      expect(screen.getByText('1 selected')).toBeOnTheScreen();

      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

      expect(core.moveUnifiedThread.mock.calls.map(([mailboxId, threadId]) => [mailboxId, threadId])).toEqual([['mailbox-inbox', 'thread-2']]);
    });

    it('marks the selected conversations of All Inboxes read in every inbox', async () => {
      renderWithProviders(<MailboxScreen />);
      await screen.findByText('Devis signé');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Facture disponible'));
      fireEvent.press(screen.getByText('Devis signé'));

      fireEvent.press(screen.getByRole('button', { name: 'Mark' }));
      await act(async () => fireEvent.press(await screen.findByText('Read')));

      expect(core.setUnifiedThreadKeywords.mock.calls).toEqual([
        ['mailbox-inbox', 'thread-2', [Keyword.Seen], []],
        ['bob-inbox', 'thread-3', [Keyword.Seen], []],
      ]);
      expect(core.setThreadKeywords).not.toHaveBeenCalled();
    });

    it('archives threads of two accounts with one undo', async () => {
      renderWithProviders(<MailboxScreen />);
      await screen.findByText('Devis signé');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Facture disponible'));
      fireEvent.press(screen.getByText('Devis signé'));
      expect(screen.getByRole('button', { name: 'Move…' })).toBeDisabled();

      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

      expect(core.moveUnifiedThread.mock.calls.map(([mailboxId, threadId]) => [mailboxId, threadId])).toEqual([
        ['mailbox-inbox', 'thread-2'],
        ['bob-inbox', 'thread-3'],
      ]);
      await act(() => useUndoStore.getState().undo());
      expect(core.moveEmails).toHaveBeenCalledTimes(2);
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    });
  });
});
