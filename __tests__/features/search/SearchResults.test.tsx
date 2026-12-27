import { Alert } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import ReanimatedSwipeable, { SwipeDirection } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { Category, Destination, Keyword, MailboxRole } from '@openmailbox/mail-core';

import { queryClient, queryKeys } from '@/core/queryClient';
import { SearchResults } from '@/features/search/SearchResults';
import { UNDO_HOLD_MS } from '@/features/threads/moves';
import i18n from '@/utils/i18n';

import { core, makeEmail, makeMailbox, NOW } from '../../helpers/fixtures';
import { renderWithProviders } from '../../helpers/render';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useRouter: () => ({ push: jest.fn() }) }));

const hit = { email: makeEmail({ id: 'email-7', threadId: 'thread-7' }), mailboxId: 'mailbox-inbox' };

function swipeResult() {
  act(() => screen.UNSAFE_getByType(ReanimatedSwipeable).props.onSwipeableOpenStartDrag?.(SwipeDirection.LEFT));
}

describe('SearchResults', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW });
    await i18n.changeLanguage('en');
  });
  afterAll(() => jest.useRealTimers());

  beforeEach(() => {
    jest.clearAllMocks();
    queryClient.clear();
    queryClient.setQueryData(queryKeys.mailboxes, [
      makeMailbox(),
      makeMailbox({ id: 'mailbox-archive', name: 'Archive', role: MailboxRole.Archive }),
      makeMailbox({ id: 'mailbox-trash', name: 'Trash', role: MailboxRole.Trash }),
      makeMailbox({ id: 'mailbox-junk', name: 'Junk', role: MailboxRole.Junk }),
    ]);
    core.search.mockResolvedValue([hit]);
    core.moveThread.mockResolvedValue({ targetMailboxId: undefined, emailIds: [] });
  });

  afterEach(() => {
    expect(core.setThreadKeywords).not.toHaveBeenCalled();
    expect(core.moveThread).not.toHaveBeenCalled();
  });

  it('swipes a result to mark it read or archive only that message', async () => {
    renderWithProviders(<SearchResults query="atlas" />);
    await screen.findByText('Claire Dubois');
    swipeResult();

    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Read' })));
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

    expect(core.setKeywords).toHaveBeenCalledWith(['email-7'], [Keyword.Seen], []);
    expect(core.moveEmails).toHaveBeenCalledWith(['email-7'], 'mailbox-inbox', expect.any(Destination.Archive), UNDO_HOLD_MS);
  });

  it.each([
    ['Flag', () => expect(core.setKeywords).toHaveBeenCalledWith(['email-7'], [Keyword.Flagged], [])],
    ['Read', () => expect(core.setKeywords).toHaveBeenCalledWith(['email-7'], [Keyword.Seen], [])],
    ['Archive', () => expect(core.moveEmails).toHaveBeenCalledWith(['email-7'], 'mailbox-inbox', expect.any(Destination.Archive), UNDO_HOLD_MS)],
    ['Delete', () => expect(core.moveEmails).toHaveBeenCalledWith(['email-7'], 'mailbox-inbox', expect.any(Destination.Trash), UNDO_HOLD_MS)],
    ['Move to Junk', () => expect(core.moveEmails).toHaveBeenCalledWith(['email-7'], 'mailbox-inbox', expect.any(Destination.Junk), UNDO_HOLD_MS)],
  ])('applies %s from More to the shown message only', async (label, expectCall) => {
    renderWithProviders(<SearchResults query="atlas" />);
    await screen.findByText('Claire Dubois');
    swipeResult();
    fireEvent.press(screen.getByRole('button', { name: 'More' }));

    await screen.findByText('Move…');
    await act(async () => fireEvent.press(screen.getAllByText(label).at(-1)!));

    expectCall();
  });

  it('moves only the shown message to the folder picked from Move…', async () => {
    renderWithProviders(<SearchResults query="atlas" />);
    await screen.findByText('Claire Dubois');
    swipeResult();
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    fireEvent.press(await screen.findByText('Move…'));

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Archive' }).length).toBeGreaterThan(1));
    await act(async () => fireEvent.press(screen.getAllByRole('button', { name: 'Archive' }).at(-1)!));

    const [emailIds, fromMailboxId, destination] = core.moveEmails.mock.calls[0];
    expect([emailIds, fromMailboxId]).toEqual([['email-7'], 'mailbox-inbox']);
    expect(Destination.Mailbox.instanceOf(destination) && destination.inner.mailboxId).toBe('mailbox-archive');
  });

  it('deletes only the shown message for good from the trash, once confirmed', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    queryClient.setQueryData(queryKeys.mailboxes, [makeMailbox(), makeMailbox({ id: 'mailbox-trash', name: 'Trash', role: MailboxRole.Trash })]);
    core.search.mockResolvedValue([{ ...hit, mailboxId: 'mailbox-trash' }]);
    renderWithProviders(<SearchResults query="atlas" />);
    await screen.findByText('Claire Dubois');
    swipeResult();
    fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await screen.findByText('Move…');
    await act(async () => fireEvent.press(screen.getAllByText('Delete').at(-1)!));
    expect(core.moveEmails).not.toHaveBeenCalled();

    await act(async () => alert.mock.calls[0][2]!.find((button) => button.style === 'destructive')!.onPress!());

    expect(core.moveEmails).toHaveBeenCalledWith(['email-7'], 'mailbox-trash', expect.any(Destination.Trash), 0);
  });

  it('draws a result from a business with a building avatar', async () => {
    core.search.mockResolvedValue([{ ...hit, email: makeEmail({ id: 'email-8', threadId: 'thread-8', category: Category.Updates }) }]);
    renderWithProviders(<SearchResults query="atlas" />);

    expect(await screen.findByTestId('avatar-business')).toBeOnTheScreen();
  });

  it('offers the swipe actions of a result to screen readers', async () => {
    renderWithProviders(<SearchResults query="atlas" />);
    await screen.findByText('Claire Dubois');
    const result = screen.getAllByRole('button').find((button) => button.props.accessibilityActions);
    expect(result?.props.accessibilityActions.map(({ label }: { label: string }) => label)).toEqual(['Read', 'More', 'Flag', 'Archive']);
  });

  it('opens the other actions from More, without sorting into categories', async () => {
    renderWithProviders(<SearchResults query="atlas" />);
    await screen.findByText('Claire Dubois');
    swipeResult();

    fireEvent.press(screen.getByRole('button', { name: 'More' }));

    expect(await screen.findByText('Move…')).toBeOnTheScreen();
    expect(screen.queryByText(i18n.t('threads.categorize'))).toBeNull();
  });

  it('narrows the results to unread messages once the unread chip is on', async () => {
    renderWithProviders(<SearchResults query="atlas" />);
    await screen.findByText('Claire Dubois');
    expect(core.search).toHaveBeenLastCalledWith('atlas', expect.any(Number), []);

    fireEvent.press(screen.getByRole('button', { name: 'Unread' }));

    await waitFor(() => expect(core.search).toHaveBeenLastCalledWith('atlas is:unread', expect.any(Number), []));
    expect(screen.getByRole('button', { name: 'Unread' }).props.accessibilityState.selected).toBe(true);
  });

  it('clears the selection when the search scope changes', async () => {
    renderWithProviders(<SearchResults query="atlas" currentMailboxIds={['mailbox-inbox']} />);
    await screen.findByText('Claire Dubois');
    fireEvent.press(screen.getByRole('button', { name: 'Select' }));
    fireEvent.press(screen.getByRole('checkbox'));
    expect(screen.getByText('1 selected')).toBeOnTheScreen();

    fireEvent.press(screen.getByText('Current Mailbox'));

    expect(await screen.findByText('0 selected')).toBeOnTheScreen();
    expect(core.search).toHaveBeenLastCalledWith('atlas', expect.any(Number), ['mailbox-inbox']);
  });
});
