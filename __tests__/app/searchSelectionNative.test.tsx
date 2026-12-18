import { act, fireEvent, screen } from '@testing-library/react-native';
import { MailboxRole } from '@openmailbox/mail-core';

import MailboxesScreen from '../../app/index';
import MailboxScreen from '../../app/mailbox/[id]';
import { queryClient, queryKeys } from '@/core/queryClient';
import { SelectionToolbar } from '@/features/threads/components/SelectionToolbar';
import { DEFAULT_FILTER_CRITERIA } from '@/features/threads/threadFilter';
import { useSettingsStore } from '@/stores/settingsStore';
import i18n from '@/utils/i18n';

import { core, makeAccount, makeEmail, makeMailbox, makeThread, NOW } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

interface SearchBarProps {
  onFocus: () => void;
  onChangeText: (event: { nativeEvent: { text: string } }) => void;
}

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockSearchBars: SearchBarProps[] = [];
const mockSearchBarLife = { mounts: 0, unmounts: 0 };
jest.mock('@/ui/nativeChrome', () => ({ NATIVE_CHROME: true, LIQUID_GLASS: false, translucentHeader: () => ({}) }));
jest.mock('@expo/ui/swift-ui', () => ({ Host: () => null, Image: () => null, Picker: () => null, Text: () => null }));
jest.mock('@expo/ui/swift-ui/modifiers', () => ({ pickerStyle: () => ({}), tag: () => ({}) }));
jest.mock('expo-router', () => {
  const passThrough = ({ children }: { children?: unknown }) => children;
  return {
    ...jest.requireActual('expo-router'),
    Stack: {
      Screen: () => null,
      Toolbar: () => null,
      SearchBar: (props: SearchBarProps) => {
        mockSearchBars.push(props);
        jest.requireActual('react').useEffect(() => {
          mockSearchBarLife.mounts += 1;
          return () => {
            mockSearchBarLife.unmounts += 1;
          };
        }, []);
        return null;
      },
    },
    Link: Object.assign(passThrough, { Trigger: passThrough, Preview: () => null, Menu: () => null, MenuAction: () => null }),
    useRouter: () => mockRouter,
    router: { back: () => mockRouter.back(), replace: (href: string) => mockRouter.replace(href), canGoBack: () => true },
    useLocalSearchParams: () => ({ id: 'unified' }),
  };
});

const LISTED = makeThread({ latest: makeEmail({ id: 'email-1', threadId: 'thread-1', subject: 'Lancement du projet Atlas' }) });
const QUOTE = { email: makeEmail({ id: 'email-7', threadId: 'thread-7', subject: 'Devis signé' }), mailboxId: 'mailbox-inbox' };
const REMINDER = { email: makeEmail({ id: 'email-9', threadId: 'thread-9', subject: 'Relance facture' }), mailboxId: 'mailbox-inbox' };

function search(text: string) {
  const searchBar = mockSearchBars[mockSearchBars.length - 1];
  act(() => searchBar.onFocus());
  act(() => mockSearchBars[mockSearchBars.length - 1].onChangeText({ nativeEvent: { text } }));
}

describe('selecting search results on iOS', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    await i18n.changeLanguage('en');
  });
  afterAll(() => jest.useRealTimers());

  beforeEach(() => {
    jest.clearAllMocks();
    mockSearchBars.length = 0;
    Object.assign(mockSearchBarLife, { mounts: 0, unmounts: 0 });
    useSettingsStore.setState({ inboxFilter: 'primary', categorySeenAt: {}, filterEnabled: false, filterCriteria: DEFAULT_FILTER_CRITERIA, categoriesEnabled: true });
    queryClient.clear();
    queryClient.setQueryData(queryKeys.accounts, [makeAccount()]);
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox({ role: MailboxRole.Inbox }),
      makeMailbox({ id: 'mailbox-archive', name: 'Archive', role: MailboxRole.Archive }),
    ]);
    core.listThreads.mockResolvedValue({ threads: [LISTED] });
    core.search.mockResolvedValue([QUOTE, REMINDER]);
  });

  it('archives every result from the mailbox search without touching the threads listed under it', async () => {
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Lancement du projet Atlas');
    search('claire');
    await screen.findByText('Relance facture');

    fireEvent.press(screen.getByRole('button', { name: 'Select' }));
    expect(screen.UNSAFE_getByType(SelectionToolbar).props.inline).toBe(true);
    fireEvent.press(screen.getByRole('button', { name: 'Select All' }));
    expect(screen.getByText('2 selected')).toBeOnTheScreen();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);

    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

    expect(core.moveEmails.mock.calls.map(([emailIds, fromMailboxId]) => [emailIds, fromMailboxId])).toEqual([
      [['email-7'], 'mailbox-inbox'],
      [['email-9'], 'mailbox-inbox'],
    ]);
    expect(core.moveThread).not.toHaveBeenCalled();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByText('Devis signé')).toBeOnTheScreen();
    expect(mockSearchBarLife).toEqual({ mounts: 1, unmounts: 0 });
  });

  it('stays in the mailbox search results when done', async () => {
    renderWithProviders(<MailboxScreen />);
    await screen.findByText('Lancement du projet Atlas');
    search('claire');
    await screen.findByText('Relance facture');

    fireEvent.press(screen.getByRole('button', { name: 'Select' }));
    fireEvent.press(screen.getByText('Devis signé'));
    fireEvent.press(screen.getByRole('button', { name: 'Done' }));

    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByText('Relance facture')).toBeOnTheScreen();
    expect(mockSearchBarLife).toEqual({ mounts: 1, unmounts: 0 });
    expect(core.moveEmails).not.toHaveBeenCalled();
    expect(core.setKeywords).not.toHaveBeenCalled();
  });

  it('selects results from the search of the mailboxes screen', async () => {
    renderWithProviders(<MailboxesScreen />);
    search('claire');
    await screen.findByText('Relance facture');

    fireEvent.press(screen.getByRole('button', { name: 'Select' }));
    fireEvent.press(screen.getByText('Relance facture'));
    expect(screen.getByText('1 selected')).toBeOnTheScreen();
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

    expect(core.moveEmails.mock.calls.map(([emailIds, fromMailboxId]) => [emailIds, fromMailboxId])).toEqual([[['email-9'], 'mailbox-inbox']]);
    expect(core.moveThread).not.toHaveBeenCalled();
    expect(screen.getByText('Devis signé')).toBeOnTheScreen();
  });
});
