import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { MailboxRole, type Mailbox } from '@openmailbox/mail-core';

import MailboxesScreen from '../../app/index';
import { EMPTY_THREAD_FILTER } from '@/core/hooks';
import { queryClient, queryKeys, UNIFIED_SCOPE } from '@/core/queryClient';
import { useSettingsStore } from '@/stores/settingsStore';
import { useSyncStore } from '@/stores/syncStore';
import i18n from '@/utils/i18n';

import { core, makeAccount, makeMailbox } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
let mockNativeChrome = false;
jest.mock('@/ui/nativeChrome', () => ({
  get NATIVE_CHROME() {
    return mockNativeChrome;
  },
  LIQUID_GLASS: false,
  translucentHeader: () => ({}),
}));
const mockListRowRenders: string[] = [];
jest.mock('@/ui/components/ListRow', () => {
  const { createElement, memo } = jest.requireActual('react');
  const ActualListRow = jest.requireActual('@/ui/components/ListRow').default;
  return {
    __esModule: true,
    default: memo((props: { title: string }) => {
      mockListRowRenders.push(props.title);
      return createElement(ActualListRow, props);
    }),
  };
});
jest.mock('expo-router', () => {
  const { cloneElement, createContext, createElement, useContext } = jest.requireActual('react');
  const { Pressable, Text } = jest.requireActual('react-native');
  const LinkHref = createContext('');
  const Link = ({ href, children }: { href: string; children?: unknown }) => createElement(LinkHref.Provider, { value: href }, children);
  const Trigger = ({ children }: { children: { props: { onPress?: (...args: unknown[]) => void } } }) => {
    const href = useContext(LinkHref);
    return cloneElement(children, {
      onPress: (...args: unknown[]) => {
        children.props.onPress?.(...args);
        mockRouter.push(href);
      },
    });
  };
  const passThrough = ({ children }: { children?: unknown }) => children;
  const MenuAction = ({ title, isOn, onPress }: { title: string; isOn?: boolean; onPress: () => void }) =>
    createElement(Pressable, { accessibilityRole: 'menuitem', accessibilityLabel: title, accessibilityState: { checked: isOn === true }, onPress });
  return {
    ...jest.requireActual('expo-router'),
    Stack: { Screen: () => null, SearchBar: () => null, Toolbar: () => null },
    Link: Object.assign(Link, { Trigger, Preview: () => createElement(Text, null, 'link preview'), Menu: passThrough, MenuAction }),
    useRouter: () => mockRouter,
    router: { back: () => mockRouter.back(), replace: (href: string) => mockRouter.replace(href), canGoBack: () => true },
    Redirect: ({ href }: { href: string }) => createElement(Text, null, `redirect ${href}`),
  };
});

const MAILBOX_ROW_TITLES = ['alice@example.com', 'Personal', 'Inbox', 'Archive', 'Clients'];
const ALICE = makeAccount();
const BOB = makeAccount({ id: 'account-2', email: 'bob@example.org', displayName: 'Bob', color: 1 });

describe('mailboxes', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  beforeEach(() => {
    jest.clearAllMocks();
    queryClient.clear();
    useSyncStore.setState({ statuses: {}, authRequired: {} });
    useSettingsStore.setState({ accountNames: { 'account-2': 'Personal' }, collapsedIds: [], accountOrder: [] });
    queryClient.setQueryData(queryKeys.accounts, [ALICE, BOB]);
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox({ unreadCount: 3 }),
      makeMailbox({ id: 'alice-archive', name: 'Archive', role: MailboxRole.Archive, unreadCount: 0 }),
      makeMailbox({ id: 'alice-clients', name: 'Clients', role: undefined, depth: 1, parentId: 'alice-archive', unreadCount: 2 }),
      makeMailbox({ id: 'bob-inbox', accountId: 'account-2', unreadCount: 4 }),
    ]);
  });

  it('opens the unified inbox once when the app starts with accounts', () => {
    const { unmount } = renderWithProviders(<MailboxesScreen />);
    unmount();
    renderWithProviders(<MailboxesScreen />);
    expect(mockRouter.push.mock.calls).toEqual([['/mailbox/unified']]);
  });

  it('sums the unread mail of every inbox', () => {
    renderWithProviders(<MailboxesScreen />);
    const allInboxes = screen.getByRole('button', { name: 'All Inboxes' });
    expect(allInboxes).toHaveTextContent(/7/);
  });

  it('groups the folders of each account under its name', () => {
    renderWithProviders(<MailboxesScreen />);
    fireEvent.press(screen.getByRole('button', { name: 'Clients' }));
    expect(mockRouter.push).toHaveBeenLastCalledWith('/mailbox/alice-clients');

    fireEvent.press(screen.getAllByRole('button', { expanded: true })[0]);
    expect(screen.queryByRole('button', { name: 'Clients' })).toBeNull();
    expect(useSettingsStore.getState().collapsedIds).toEqual(['account-1']);
  });

  it('folds a folder over its subfolders and keeps it folded', () => {
    const { unmount } = renderWithProviders(<MailboxesScreen />);
    fireEvent.press(screen.getByRole('button', { name: 'Archive', expanded: true }));
    expect(screen.queryByRole('button', { name: 'Clients' })).toBeNull();
    unmount();

    renderWithProviders(<MailboxesScreen />);
    expect(screen.getByRole('button', { name: 'Archive', expanded: false })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Clients' })).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Archive', expanded: false }));
    expect(screen.getByRole('button', { name: 'Clients' })).toBeOnTheScreen();
  });

  it('names each account by its account name, else its address, never the sender name', () => {
    renderWithProviders(<MailboxesScreen />);
    expect(screen.getAllByText('alice@example.com')).toHaveLength(2);
    expect(screen.getAllByText('Personal')).toHaveLength(2);
    expect(screen.queryByText('Bob')).toBeNull();
  });

  it('lists accounts in the order chosen in Settings', () => {
    useSettingsStore.setState({ accountOrder: ['account-2', 'account-1'] });
    renderWithProviders(<MailboxesScreen />);
    const names = screen.getAllByText(/^(Personal|alice@example\.com)$/).map((text) => text.props.children);
    expect(names).toEqual(['Personal', 'alice@example.com', 'Personal', 'alice@example.com']);
  });

  it('warns when an account needs its password again', () => {
    useSyncStore.setState({ authRequired: { 'account-2': true } });
    renderWithProviders(<MailboxesScreen />);
    fireEvent.press(screen.getByText(i18n.t('accounts.reconnectRequired')));
    expect(mockRouter.push).toHaveBeenLastCalledWith('/settings/account/account-2');
  });

  it('sends a fresh install to onboarding', () => {
    queryClient.setQueryData(queryKeys.accounts, []);
    renderWithProviders(<MailboxesScreen />);
    expect(screen.getByText('redirect /onboarding')).toBeOnTheScreen();
  });

  it('counts the unread mail of the folders shown in All Inboxes', () => {
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox({ unreadCount: 3 }),
      makeMailbox({ id: 'alice-newsletters', name: 'Newsletters', role: undefined, unreadCount: 5, inUnified: true }),
      makeMailbox({ id: 'bob-inbox', accountId: 'account-2', unreadCount: 4 }),
    ]);
    renderWithProviders(<MailboxesScreen />);
    expect(screen.getByRole('button', { name: 'All Inboxes' })).toHaveTextContent(/12/);
  });

  describe('showing a folder in All Inboxes', () => {
    const unifiedThreads = queryKeys.threads(UNIFIED_SCOPE, EMPTY_THREAD_FILTER);
    const showInAllInboxes = 'Show in All Inboxes';

    beforeEach(() => {
      queryClient.setQueryData(unifiedThreads, { pages: [{ threads: [] }], pageParams: [undefined] });
      queryClient.setQueryData(queryKeys.mailboxes, [
        ...(queryClient.getQueryData<Mailbox[]>(queryKeys.mailboxes) ?? []),
        makeMailbox({ id: 'alice-shared', name: 'Shared', role: undefined, selectable: false, unreadCount: 0 }),
      ]);
    });

    afterEach(() => core.listMailboxes.mockImplementation(async () => []));

    describe('on Android', () => {
      it('offers the option on a long press of a custom folder only', () => {
        renderWithProviders(<MailboxesScreen />);
        fireEvent(screen.getAllByText('alice@example.com')[0], 'longPress');
        fireEvent(screen.getByText('Archive'), 'longPress');
        fireEvent(screen.getByText('Shared'), 'longPress');
        expect(screen.queryByText(showInAllInboxes)).toBeNull();

        fireEvent(screen.getByRole('button', { name: 'Clients' }), 'longPress');
        expect(screen.getByRole('button', { name: showInAllInboxes }).props.accessibilityState).toEqual({ checked: false });
      });

      it('adds the folder, then refreshes the folders and All Inboxes', async () => {
        core.listMailboxes.mockResolvedValue([
          makeMailbox({ unreadCount: 3 }),
          makeMailbox({ id: 'alice-clients', name: 'Clients', role: undefined, unreadCount: 2, inUnified: true }),
        ]);
        renderWithProviders(<MailboxesScreen />);
        fireEvent(screen.getByRole('button', { name: 'Clients' }), 'longPress');
        fireEvent.press(screen.getByRole('button', { name: showInAllInboxes }));

        expect(core.setMailboxInUnified).toHaveBeenCalledWith('alice-clients', true);
        await waitFor(() => expect(screen.getByRole('button', { name: 'All Inboxes' })).toHaveTextContent(/5/));
        expect(queryClient.getQueryState(unifiedThreads)?.isInvalidated).toBe(true);
        expect(screen.queryByText(showInAllInboxes)).toBeNull();

        fireEvent(screen.getByRole('button', { name: 'Clients' }), 'longPress');
        expect(screen.getByRole('button', { name: showInAllInboxes }).props.accessibilityState).toEqual({ checked: true });
        fireEvent.press(screen.getByRole('button', { name: showInAllInboxes }));
        expect(core.setMailboxInUnified).toHaveBeenLastCalledWith('alice-clients', false);
      });

      it('offers the option to accessibility services on a custom folder', () => {
        renderWithProviders(<MailboxesScreen />);
        const clients = screen.getByRole('button', { name: 'Clients' });
        expect(clients.props.accessibilityActions).toEqual([{ name: 'longpress', label: showInAllInboxes }]);
        fireEvent(clients, 'accessibilityAction', { nativeEvent: { actionName: 'longpress' } });
        expect(screen.getByRole('button', { name: showInAllInboxes })).toBeOnTheScreen();
        expect(screen.getAllByRole('button', { name: /^(Inbox|Archive)$/ }).map((row) => row.props.accessibilityActions)).toEqual([undefined, undefined, undefined, undefined]);
      });

      it('draws no mailbox row again when the option opens and closes', () => {
        renderWithProviders(<MailboxesScreen />);
        mockListRowRenders.length = 0;
        fireEvent(screen.getByRole('button', { name: 'Clients' }), 'longPress');
        fireEvent.press(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByText(showInAllInboxes)).toBeNull();
        expect(mockListRowRenders.filter((title) => MAILBOX_ROW_TITLES.includes(title))).toEqual([]);
      });

      it('draws only the changed folder again once it is added', async () => {
        core.listMailboxes.mockImplementation(async () =>
          (queryClient.getQueryData<Mailbox[]>(queryKeys.mailboxes) ?? []).map((mailbox) =>
            mailbox.id === 'alice-clients' ? { ...mailbox, inUnified: true } : { ...mailbox },
          ),
        );
        renderWithProviders(<MailboxesScreen />);
        mockListRowRenders.length = 0;
        fireEvent(screen.getByRole('button', { name: 'Clients' }), 'longPress');
        fireEvent.press(screen.getByRole('button', { name: showInAllInboxes }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'All Inboxes' })).toHaveTextContent(/9/));
        expect(mockListRowRenders.filter((title) => MAILBOX_ROW_TITLES.includes(title))).toEqual(['Clients']);
      });

      it('shows the folders as they are when the option cannot be changed', async () => {
        core.setMailboxInUnified.mockRejectedValueOnce(new Error('refused'));
        core.listMailboxes.mockResolvedValue([makeMailbox({ unreadCount: 3 }), makeMailbox({ id: 'alice-clients', name: 'Clients', role: undefined })]);
        renderWithProviders(<MailboxesScreen />);
        fireEvent(screen.getByRole('button', { name: 'Clients' }), 'longPress');
        fireEvent.press(screen.getByRole('button', { name: showInAllInboxes }));

        await waitFor(() => expect(core.listMailboxes).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByRole('button', { name: 'All Inboxes' })).toHaveTextContent(/3/));
      });
    });

    describe('on iOS', () => {
      beforeEach(() => {
        mockNativeChrome = true;
      });
      afterEach(() => {
        mockNativeChrome = false;
      });

      it('puts the option with its checkmark in the context menu of each custom folder', () => {
        queryClient.setQueryData(queryKeys.mailboxes, [
          makeMailbox({ unreadCount: 3 }),
          makeMailbox({ id: 'alice-archive', name: 'Archive', role: MailboxRole.Archive, unreadCount: 0 }),
          makeMailbox({ id: 'alice-clients', name: 'Clients', role: undefined, unreadCount: 2, inUnified: true }),
          makeMailbox({ id: 'alice-receipts', name: 'Receipts', role: undefined, unreadCount: 0 }),
          makeMailbox({ id: 'alice-shared', name: 'Shared', role: undefined, selectable: false, unreadCount: 0 }),
        ]);
        renderWithProviders(<MailboxesScreen />);
        expect(screen.getAllByRole('menuitem', { name: showInAllInboxes }).map((item) => item.props.accessibilityState.checked)).toEqual([true, false]);
        expect(screen.queryByText('link preview')).toBeNull();

        fireEvent.press(screen.getAllByRole('menuitem', { name: showInAllInboxes })[1]);
        expect(core.setMailboxInUnified).toHaveBeenCalledWith('alice-receipts', true);

        fireEvent.press(screen.getByRole('button', { name: 'Receipts' }));
        expect(mockRouter.push.mock.calls.filter(([href]) => href === '/mailbox/alice-receipts')).toHaveLength(1);
      });
    });
  });

  describe('before the accounts are read', () => {
    beforeEach(() => queryClient.clear());

    it('waits for the accounts before choosing the welcome screen', () => {
      core.listAccounts.mockReturnValue(new Promise(() => undefined));
      renderWithProviders(<MailboxesScreen />);
      expect(screen.queryByText('redirect /onboarding')).toBeNull();
    });

    it('opens the welcome screen once no account is found', async () => {
      core.listAccounts.mockResolvedValue([]);
      renderWithProviders(<MailboxesScreen />);
      expect(await screen.findByText('redirect /onboarding')).toBeOnTheScreen();
    });

    it('offers a retry when the accounts cannot be read', async () => {
      core.listAccounts.mockRejectedValueOnce(new Error('locked')).mockResolvedValue([ALICE]);
      renderWithProviders(<MailboxesScreen />);
      fireEvent.press(await screen.findByRole('button', { name: 'Try Again' }));
      expect(await screen.findByRole('button', { name: 'All Inboxes' })).toBeOnTheScreen();
      expect(screen.queryByText('redirect /onboarding')).toBeNull();
    });
  });
});
