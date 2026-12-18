import { act, fireEvent, screen } from '@testing-library/react-native';
import ReanimatedSwipeable, { SwipeDirection } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { Category, Destination, Keyword, MailboxRole } from '@openmailbox/mail-core';

import { queryClient, queryKeys } from '@/core/queryClient';
import { SearchResults } from '@/features/search/SearchResults';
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
    queryClient.setQueryData(queryKeys.mailboxes, [makeMailbox(), makeMailbox({ id: 'mailbox-archive', name: 'Archive', role: MailboxRole.Archive })]);
    core.search.mockResolvedValue([hit]);
    core.moveThread.mockResolvedValue({ targetMailboxId: undefined, emailIds: [] });
  });

  it('swipes a result to mark it read or archive its conversation', async () => {
    renderWithProviders(<SearchResults query="atlas" />);
    await screen.findByText('Claire Dubois');
    swipeResult();

    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Read' })));
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Archive' })));

    expect(core.setThreadKeywords).toHaveBeenCalledWith('mailbox-inbox', 'thread-7', [Keyword.Seen], []);
    expect(core.moveThread).toHaveBeenCalledWith('mailbox-inbox', 'thread-7', expect.any(Destination.Archive), expect.any(Number));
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
