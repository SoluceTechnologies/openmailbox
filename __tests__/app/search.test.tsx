import { Alert } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { FlashList } from '@shopify/flash-list';
import { Destination, Keyword, MailboxRole } from '@openmailbox/mail-core';

import SearchScreen from '../../app/search';
import { queryClient, queryKeys } from '@/core/queryClient';
import { UNDO_HOLD_MS } from '@/features/threads/moves';
import { useUndoStore } from '@/stores/undoStore';
import i18n from '@/utils/i18n';

import { core, makeEmail, makeMailbox } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

const mockParams: { query?: string } = {};
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush }),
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

    afterEach(() => {
      expect(core.moveThread).not.toHaveBeenCalled();
      expect(core.setThreadKeywords).not.toHaveBeenCalled();
    });

    const movedEmails = () => core.moveEmails.mock.calls.map(([emailIds, fromMailboxId]) => [emailIds, fromMailboxId]);
    const keywordedEmails = () => core.setKeywords.mock.calls.flatMap(([emailIds]) => emailIds);

    it('opens the message that was found, not only its conversation', async () => {
      renderWithProviders(<SearchScreen />);
      fireEvent.press(await screen.findByText('Devis signé'));
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/thread/[threadId]',
        params: { threadId: 'thread-7', mailboxId: 'mailbox-inbox', emailId: 'email-7' },
      });
    });

    it('archives only the selected messages of two accounts, each from its own mailbox', async () => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      expect(screen.getAllByRole('checkbox')).toHaveLength(3);

      fireEvent.press(screen.getByText('Re: Devis signé'));
      fireEvent.press(screen.getByText('Relance facture'));
      expect(screen.getByText('2 selected')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Move…' })).toBeDisabled();

      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

      expect(movedEmails()).toEqual([
        [['email-8'], 'mailbox-inbox'],
        [['email-9'], 'bob-inbox'],
      ]);
      expect(Destination.Archive.instanceOf(core.moveEmails.mock.calls[0][2])).toBe(true);
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      expect(screen.queryByText('Relance facture')).toBeNull();
      expect(screen.queryByText('Re: Devis signé')).toBeNull();
      expect(screen.getByText('Devis signé')).toBeOnTheScreen();
      expect(screen.getByLabelText('Search')).toHaveProp('value', 'claire');
    });

    it('keeps an archived message out of the results when the search finds its archived copy, until undone', async () => {
      core.moveEmails.mockResolvedValueOnce({ emailIds: ['email-9'], targetMailboxId: 'bob-archive' });
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Relance facture'));

      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));
      core.search.mockResolvedValue([quote, quoteReply, { ...reminder, mailboxId: 'bob-archive' }]);
      await act(() => queryClient.invalidateQueries({ queryKey: ['search'] }));

      expect(screen.queryByText('Relance facture')).toBeNull();
      expect(screen.getByText('Devis signé')).toBeOnTheScreen();

      core.search.mockResolvedValue([quote, quoteReply, reminder]);
      await act(() => useUndoStore.getState().undo());
      await act(() => queryClient.invalidateQueries({ queryKey: ['search'] }));

      expect(screen.getByText('Relance facture')).toBeOnTheScreen();
    });

    it('shows a message again when its archive fails', async () => {
      core.moveEmails.mockRejectedValueOnce(new Error('connection lost'));
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Relance facture'));

      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

      expect(screen.getByText('Relance facture')).toBeOnTheScreen();
    });

    it('keeps the last results reachable above the selection toolbar', async () => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      expect(screen.UNSAFE_getByType(FlashList).props.contentContainerStyle).toBeUndefined();

      fireEvent.press(screen.getByRole('button', { name: 'Select' }));

      expect(screen.UNSAFE_getByType(FlashList).props.contentContainerStyle).toEqual({ paddingBottom: 120 });
    });

    it.each([
      ['Read', [Keyword.Seen], []],
      ['Unread', [], [Keyword.Seen]],
      ['Flag', [Keyword.Flagged], []],
      ['Unflag', [], [Keyword.Flagged]],
    ])('marks %s only the selected messages', async (label, add, remove) => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Devis signé'));

      fireEvent.press(screen.getByRole('button', { name: 'Mark' }));
      await act(async () => fireEvent.press(await screen.findByText(label)));

      expect(core.setKeywords.mock.calls).toEqual([[['email-7'], add, remove]]);
    });

    it('marks a message listed in two mailboxes once', async () => {
      core.search.mockResolvedValue([quote, quoteReply, reminder, { ...reminder, mailboxId: 'bob-archive' }]);
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Devis signé');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByRole('button', { name: 'Select All' }));
      expect(screen.getByText('4 selected')).toBeOnTheScreen();

      fireEvent.press(screen.getByRole('button', { name: 'Mark' }));
      await act(async () => fireEvent.press(await screen.findByText('Read')));

      expect(keywordedEmails().sort()).toEqual(['email-7', 'email-8', 'email-9']);
    });

    it('moves only the selected message to the folder picked from Move…', async () => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Devis signé'));
      fireEvent.press(screen.getByRole('button', { name: 'Move…' }));

      await waitFor(() => expect(screen.getAllByRole('button', { name: 'Archive' }).length).toBeGreaterThan(1));
      await act(async () => fireEvent.press(screen.getAllByRole('button', { name: 'Archive' }).at(-1)!));

      expect(movedEmails()).toEqual([[['email-7'], 'mailbox-inbox']]);
      const [, , destination, hold] = core.moveEmails.mock.calls[0];
      expect(Destination.Mailbox.instanceOf(destination) && destination.inner.mailboxId).toBe('mailbox-archive');
      expect(hold).toBe(UNDO_HOLD_MS);
    });

    it('waits for the confirmation before deleting for good, and keeps everything on cancel', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      const trashed = { email: makeEmail({ id: 'email-5', threadId: 'thread-7', subject: 'Ancien devis' }), mailboxId: 'mailbox-trash' };
      queryClient.setQueryData(queryKeys.mailboxes, [
        makeMailbox({ role: MailboxRole.Inbox }),
        makeMailbox({ id: 'mailbox-trash', name: 'Trash', role: MailboxRole.Trash }),
      ]);
      core.search.mockResolvedValue([quote, trashed]);
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Ancien devis');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByRole('button', { name: 'Select All' }));

      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Delete' })));
      await act(async () => alert.mock.calls[0][2]!.find((button) => button.style === 'cancel')!.onPress!());

      expect(core.moveEmails).not.toHaveBeenCalled();
      expect(screen.getByText('2 selected')).toBeOnTheScreen();

      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Delete' })));
      expect(screen.getByText('2 selected')).toBeOnTheScreen();
      await act(async () => alert.mock.calls[1][2]!.find((button) => button.style === 'destructive')!.onPress!());

      expect(core.moveEmails.mock.calls.map(([emailIds, fromMailboxId, , hold]) => [emailIds, fromMailboxId, hold])).toEqual([
        [['email-5'], 'mailbox-trash', 0],
        [['email-7'], 'mailbox-inbox', UNDO_HOLD_MS],
      ]);
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      expect(screen.queryByText('Devis signé')).toBeNull();
      expect(screen.getByLabelText('Search')).toHaveProp('value', 'claire');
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

      expect(movedEmails()).toEqual([[['email-9'], 'bob-inbox']]);
    });

    it('keeps a way out of selection when the edited query finds nothing', async () => {
      renderWithProviders(<SearchScreen />);
      await screen.findByText('Relance facture');
      fireEvent.press(screen.getByRole('button', { name: 'Select' }));
      fireEvent.press(screen.getByText('Devis signé'));

      core.search.mockResolvedValue([]);
      fireEvent.changeText(screen.getByLabelText('Search'), 'claire zzz');
      await screen.findByText('No Results');
      expect(screen.getByText('0 selected')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Select All' })).toBeNull();

      fireEvent.press(screen.getByRole('button', { name: 'Done' }));

      expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
      expect(core.moveEmails).not.toHaveBeenCalled();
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
      expect(core.moveEmails).not.toHaveBeenCalled();
      expect(core.setKeywords).not.toHaveBeenCalled();
    });
  });
});
