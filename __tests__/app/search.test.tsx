import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { FlashList } from '@shopify/flash-list';
import { Keyword, MailboxRole } from '@openmailbox/mail-core';

import SearchScreen from '../../app/search';
import { queryClient, queryKeys } from '@/core/queryClient';
import i18n from '@/utils/i18n';

import { core, makeEmail, makeMailbox } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

const mockParams: { query?: string } = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));

describe('search screen', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  beforeEach(() => {
    jest.clearAllMocks();
    queryClient.clear();
    queryClient.setQueryData(queryKeys.mailboxes, [makeMailbox({ role: MailboxRole.Inbox })]);
    core.search.mockResolvedValue([{ email: makeEmail(), mailboxId: 'mailbox-inbox' }]);
  });

  it('opens on the messages of a sender when given one', async () => {
    mockParams.query = 'claire@example.com';
    renderWithProviders(<SearchScreen />);
    expect(screen.getByLabelText('Search')).toHaveProp('value', 'claire@example.com');
    await screen.findByText('Claire Dubois');
    expect(core.search).toHaveBeenCalledWith('claire@example.com', expect.any(Number), []);
  });

  it('starts empty otherwise', () => {
    delete mockParams.query;
    renderWithProviders(<SearchScreen />);
    expect(screen.getByLabelText('Search')).toHaveProp('value', '');
    expect(core.search).not.toHaveBeenCalled();
  });

  describe('selection', () => {
    const quote = { email: makeEmail({ id: 'email-7', threadId: 'thread-7', subject: 'Devis signé' }), mailboxId: 'mailbox-inbox' };
    const quoteReply = { email: makeEmail({ id: 'email-8', threadId: 'thread-7', subject: 'Re: Devis signé' }), mailboxId: 'mailbox-inbox' };
    const reminder = {
      email: makeEmail({ id: 'email-9', threadId: 'thread-9', accountId: 'account-2', subject: 'Relance facture' }),
      mailboxId: 'bob-inbox',
    };

    beforeEach(() => {
      mockParams.query = 'claire';
      queryClient.setQueryData(queryKeys.mailboxes, [
        makeMailbox({ role: MailboxRole.Inbox }),
        makeMailbox({ id: 'mailbox-archive', name: 'Archive', role: MailboxRole.Archive }),
        makeMailbox({ id: 'bob-inbox', accountId: 'account-2' }),
        makeMailbox({ id: 'bob-archive', accountId: 'account-2', name: 'Archive', role: MailboxRole.Archive }),
      ]);
      core.search.mockResolvedValue([quote, quoteReply, reminder]);
    });

    it('archives the selected results of two accounts, each in its own mailbox', async () => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      expect(screen.getAllByRole('checkbox')).toHaveLength(3);

      fireEvent.press(screen.getByText('Re: Devis signé'));
      fireEvent.press(screen.getByText('Relance facture'));
      expect(screen.getByText('2 selected')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Move…' })).toBeDisabled();

      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

      expect(core.moveThread.mock.calls.map(([mailboxId, threadId]) => [mailboxId, threadId])).toEqual([
        ['mailbox-inbox', 'thread-7'],
        ['bob-inbox', 'thread-9'],
      ]);
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      expect(screen.getByText('Relance facture')).toBeOnTheScreen();
      expect(screen.getByLabelText('Search')).toHaveProp('value', 'claire');
    });

    it('keeps the last results reachable above the selection toolbar', async () => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      expect(screen.UNSAFE_getByType(FlashList).props.contentContainerStyle).toBeUndefined();

      fireEvent.press(screen.getByRole('button', { name: 'Select' }));

      expect(screen.UNSAFE_getByType(FlashList).props.contentContainerStyle).toEqual({ paddingBottom: 120 });
    });

    it('marks a conversation read once when several of its results are selected', async () => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByRole('button', { name: 'Select All' }));
      expect(screen.getByText('3 selected')).toBeOnTheScreen();

      fireEvent.press(screen.getByRole('button', { name: 'Mark' }));
      await act(async () => fireEvent.press(await screen.findByText('Read')));

      expect(core.setThreadKeywords.mock.calls.map(([mailboxId, threadId, add]) => [mailboxId, threadId, add])).toEqual([
        ['mailbox-inbox', 'thread-7', [Keyword.Seen]],
        ['bob-inbox', 'thread-9', [Keyword.Seen]],
      ]);
    });

    it('leaves out a selected result that is no longer listed', async () => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Devis signé'));
      fireEvent.press(screen.getByText('Relance facture'));

      core.search.mockResolvedValue([quoteReply, reminder]);
      await act(() => queryClient.invalidateQueries({ queryKey: ['search'] }));
      await waitFor(() => expect(screen.queryByText('Devis signé')).toBeNull());
      expect(screen.getByText('1 selected')).toBeOnTheScreen();

      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

      expect(core.moveThread.mock.calls.map(([mailboxId, threadId]) => [mailboxId, threadId])).toEqual([['bob-inbox', 'thread-9']]);
    });

    it('goes back to the results when done', async () => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Devis signé'));

      fireEvent.press(screen.getByRole('button', { name: 'Done' }));

      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      expect(screen.getByText('Devis signé')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Select' })).toBeOnTheScreen();
      expect(screen.getByLabelText('Search')).toHaveProp('value', 'claire');
      expect(core.moveThread).not.toHaveBeenCalled();
      expect(core.setThreadKeywords).not.toHaveBeenCalled();
    });
  });
});
