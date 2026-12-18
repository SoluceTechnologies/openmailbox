import { act, Profiler, type ComponentProps } from 'react';
import { fireEvent, screen } from '@testing-library/react-native';
import { Category } from '@openmailbox/mail-core';

import { loadAvatar } from '@/features/avatars/avatarCache';
import { useSwipedCard } from '@/features/threads/components/SwipeActions';
import { ThreadRow } from '@/features/threads/components/ThreadRow';
import { useSettingsStore } from '@/stores/settingsStore';
import i18n from '@/utils/i18n';

import { makeEmail, makeThread, NOW } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

jest.mock('@/features/avatars/avatarCache', () => ({ cachedAvatar: jest.fn(), loadAvatar: jest.fn(async () => null) }));

function Row(props: Omit<ComponentProps<typeof ThreadRow>, 'surface'>) {
  const { style } = useSwipedCard();
  return <ThreadRow surface={{ style }} {...props} />;
}

describe('ThreadRow', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW });
    await i18n.changeLanguage('en');
  });

  beforeEach(() => useSettingsStore.setState({ previewLines: 2 }));

  afterAll(() => jest.useRealTimers());

  it('shows the sender, subject and preview of the latest message', () => {
    renderWithProviders(<Row thread={makeThread()} onOpen={jest.fn()} />);
    expect(screen.getByText('Claire Dubois')).toBeOnTheScreen();
    expect(screen.getByText('Lancement du projet Atlas')).toBeOnTheScreen();
    expect(screen.getByText("Voici l'ordre du jour de jeudi.")).toBeOnTheScreen();
  });

  it.each([[2, 2], [1, 1], [3, 3]] as const)('limits the preview to the chosen lines (%s)', (previewLines, expectedLines) => {
    useSettingsStore.setState({ previewLines });
    renderWithProviders(<Row thread={makeThread()} onOpen={jest.fn()} />);
    expect(screen.getByText("Voici l'ordre du jour de jeudi.").props.numberOfLines).toBe(expectedLines);
  });

  it('does not render again when an unrelated setting changes', () => {
    const onRender = jest.fn();
    renderWithProviders(
      <Profiler id="row" onRender={onRender}>
        <Row thread={makeThread()} onOpen={jest.fn()} />
      </Profiler>,
    );
    const rendersBefore = onRender.mock.calls.length;
    act(() => useSettingsStore.setState({ hapticsEnabled: false }));
    expect(onRender).toHaveBeenCalledTimes(rendersBefore);
    act(() => useSettingsStore.setState({ previewLines: 3 }));
    expect(onRender.mock.calls.length).toBeGreaterThan(rendersBefore);
  });

  it('shows no preview when the preview is none', () => {
    useSettingsStore.setState({ previewLines: 0 });
    renderWithProviders(<Row thread={makeThread()} onOpen={jest.fn()} />);
    expect(screen.getByText('Lancement du projet Atlas')).toBeOnTheScreen();
    expect(screen.queryByText("Voici l'ordre du jour de jeudi.")).toBeNull();
  });

  it('shows a due reminder in place of the date and reads it out', () => {
    renderWithProviders(<Row thread={makeThread({ reminded: true })} onOpen={jest.fn()} />);
    expect(screen.getByText('Reminder')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /^Unread, Reminder, Claire Dubois/ })).toBeOnTheScreen();
  });

  it('shows when a pending reminder is due under the preview', () => {
    const tomorrowMorning = new Date(NOW);
    tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
    tomorrowMorning.setHours(8, 0, 0, 0);
    renderWithProviders(<Row thread={makeThread({ remindAt: tomorrowMorning.getTime() })} onOpen={jest.fn()} />);
    expect(screen.getByText('Tomorrow 8:00 AM')).toBeOnTheScreen();
    expect(screen.queryByText('Reminder')).toBeNull();
  });

  it('names the recipients instead of the sender for sent mail and drafts', () => {
    const latest = makeEmail({ to: [{ name: 'Bob Martin', email: 'bob@example.org' }], cc: [{ email: 'carol@example.org' }] });
    renderWithProviders(<Row thread={makeThread({ latest })} onOpen={jest.fn()} showRecipients />);
    expect(screen.getByText('Bob Martin, carol@example.org')).toBeOnTheScreen();
    expect(screen.queryByText('Claire Dubois')).toBeNull();
  });

  it('draws a business thread with a building avatar, except when showing recipients', () => {
    const thread = makeThread({ category: Category.Promotions });
    renderWithProviders(<Row thread={thread} onOpen={jest.fn()} />);
    expect(screen.getByTestId('avatar-business')).toBeOnTheScreen();
    screen.unmount();

    renderWithProviders(<Row thread={thread} onOpen={jest.fn()} showRecipients />);
    expect(screen.queryByTestId('avatar-business')).toBeNull();
  });

  it('says when a draft has no recipient yet', () => {
    const latest = makeEmail({ to: [], cc: [] });
    renderWithProviders(<Row thread={makeThread({ latest })} onOpen={jest.fn()} showRecipients />);
    expect(screen.getByText(i18n.t('threads.noRecipients'))).toBeOnTheScreen();
  });

  it('reads out unread threads as such', () => {
    renderWithProviders(<Row thread={makeThread()} onOpen={jest.fn()} />);
    expect(screen.getByRole('button').props.accessibilityLabel).toMatch(/^Unread, Claire Dubois, Lancement du projet Atlas, /);
  });

  it('counts the messages of a conversation next to the sender', () => {
    renderWithProviders(<Row thread={makeThread({ messageCount: 3 })} onOpen={jest.fn()} />);
    expect(screen.getByText('3')).toBeOnTheScreen();
  });

  it('falls back to the address, then to placeholders, when headers are missing', () => {
    const latest = makeEmail({ from: [{ email: 'noreply@example.com' }], subject: undefined, preview: undefined });
    renderWithProviders(<Row thread={makeThread({ latest })} onOpen={jest.fn()} />);
    expect(screen.getByText('noreply@example.com')).toBeOnTheScreen();
    expect(screen.getByText(i18n.t('reader.noSubject'))).toBeOnTheScreen();
  });

  it('opens the thread it shows', () => {
    const thread = makeThread();
    const onOpen = jest.fn();
    renderWithProviders(<Row thread={thread} onOpen={onOpen} />);
    fireEvent.press(screen.getByRole('button'));
    expect(onOpen).toHaveBeenCalledWith(thread);
  });

  it('looks up the picture of the sender behind a SimpleLogin alias', () => {
    useSettingsStore.setState({ contactPictures: true });
    const latest = makeEmail({ from: [{ name: 'Claire', email: 'reply+abc@simplelogin.co' }], originalSender: 'claire@atlas.example' });
    renderWithProviders(<Row thread={makeThread({ latest })} onOpen={jest.fn()} />);
    expect(loadAvatar).toHaveBeenCalledWith('claire@atlas.example');
  });
});
