import { Profiler } from 'react';
import { Alert, Platform } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';

import { mailCore } from '@/core/mailCore';
import { openAttachment } from '@/features/attachments/openAttachment';
import { HtmlBody } from '@/features/reader/components/HtmlBody';
import { BodyContent, MessageBody } from '@/features/reader/components/MessageBody';
import { useSettingsStore } from '@/stores/settingsStore';
import i18n from '@/utils/i18n';
import { handOffTranslation, TranslationHost } from '../../modules/mail-translate';

import { core } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

jest.mock('@/features/attachments/openAttachment', () => ({ openAttachment: jest.fn(async () => undefined) }));
jest.mock('@/features/reader/components/HtmlBody', () => ({ HtmlBody: jest.fn(() => null) }));
jest.mock('expo-localization', () => ({ getLocales: () => [{ languageCode: 'en' }] }));
jest.mock('../../modules/mail-translate', () => ({
  translationAvailability: jest.fn(async () => 'ready'),
  languageName: jest.fn((code: string) => ({ da: 'Danish', en: 'English' })[code] ?? code),
  canHandOffTranslation: jest.fn(() => true),
  handOffTranslation: jest.fn(() => true),
  TranslationHost: jest.fn(() => require('react').createElement(require('react-native').View, { testID: 'translation-host' })),
}));

const detectLanguage = mailCore().detectLanguage as jest.Mock;

const PDF = { index: 0, filename: 'Facture.pdf', mimeType: 'application/pdf', size: 245_760 };

describe('MessageBody links', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  it('opens links of plain-text mail after asking', async () => {
    core.body.mockResolvedValue({ text: 'Docs: https://openmailbox.eu/help.', bcc: [], hasRemoteContent: false, attachments: [] });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    renderWithProviders(<MessageBody emailId="email-links" />);

    fireEvent.press(await screen.findByText('https://openmailbox.eu/help'));

    expect(alert).toHaveBeenCalledWith('Open this link?', 'openmailbox.eu', expect.any(Array));
  });
});

describe('MessageBody attachments', () => {
  beforeAll(() => i18n.changeLanguage('en'));
  beforeEach(() => {
    jest.clearAllMocks();
    core.body.mockResolvedValue({ text: 'Ci-joint la facture.', bcc: [], hasRemoteContent: false, attachments: [PDF] });
  });

  it('lists attachments with their size and opens them in place', async () => {
    renderWithProviders(<MessageBody emailId="email-1" />);
    const chip = await screen.findByRole('button', { name: 'Open Facture.pdf' });
    expect(screen.getByText('240 KB')).toBeOnTheScreen();

    await act(async () => fireEvent.press(chip));

    expect(openAttachment).toHaveBeenCalledWith('email-1', PDF);
  });

  it('says when an attachment cannot be opened', async () => {
    (openAttachment as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    renderWithProviders(<MessageBody emailId="email-1" />);

    await act(async () => fireEvent.press(await screen.findByRole('button', { name: 'Open Facture.pdf' })));

    expect(alert).toHaveBeenCalledWith(i18n.t('reader.attachmentFailed'));
  });
});

describe('BodyContent translation', () => {
  const danishText = 'Hej, se https://x.dk';
  const lastHostProps = () => (TranslationHost as jest.Mock).mock.lastCall[0];
  const lastHtmlBodyProps = () => (HtmlBody as unknown as jest.Mock).mock.lastCall[0];
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

  async function show(body: { html?: string; text: string; hasRemoteContent?: boolean } = { text: danishText }) {
    renderWithProviders(<BodyContent hasRemoteContent={false} attachments={[]} onOpen={jest.fn()} {...body} />);
    await settle();
  }

  beforeAll(() => i18n.changeLanguage('en'));
  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, 'OS', 'ios');
    useSettingsStore.setState({ translationEnabled: true, language: 'en', loadRemoteImages: false });
    detectLanguage.mockReturnValue('da');
  });
  afterEach(() => {
    act(() => useSettingsStore.setState({ translationEnabled: false }));
    detectLanguage.mockReset();
    jest.restoreAllMocks();
  });

  it('renders as before with the setting off: no detection, no banner, no host, no extra render', async () => {
    useSettingsStore.setState({ translationEnabled: false });
    const onRender = jest.fn();
    renderWithProviders(
      <Profiler id="body" onRender={onRender}>
        <BodyContent text={danishText} hasRemoteContent={false} attachments={[]} onOpen={jest.fn()} />
      </Profiler>,
    );
    await settle();
    act(() => useSettingsStore.setState({ language: 'fr' }));
    await settle();

    expect(onRender).toHaveBeenCalledTimes(1);
    expect(detectLanguage).not.toHaveBeenCalled();
    expect(TranslationHost).not.toHaveBeenCalled();
    expect(screen.queryByText('This email is in Danish.')).toBeNull();
  });

  it('shows no banner when the language is not detected', async () => {
    detectLanguage.mockReturnValue(undefined);

    await show();

    expect(screen.queryByText('This email is in Danish.')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('translates a plain-text message in place, links included, and shows the original again', async () => {
    await show();
    expect(screen.queryByTestId('translation-host')).toBeNull();

    fireEvent.press(screen.getByRole('button', { name: 'Translate to English' }));
    expect(screen.getByTestId('translation-host')).toBeOnTheScreen();
    expect(lastHostProps()).toMatchObject({ source: 'da', target: 'en', texts: [danishText] });

    act(() => lastHostProps().onTranslated(['Hi, see https://x.dk']));
    expect(screen.queryByTestId('translation-host')).toBeNull();
    expect(screen.getByText('Translated from Danish.')).toBeOnTheScreen();
    expect(screen.getByText('Hi, see', { exact: false })).toBeOnTheScreen();
    expect(screen.getByText('https://x.dk')).toBeOnTheScreen();
    expect(screen.queryByText('Hej, se', { exact: false })).toBeNull();

    fireEvent.press(screen.getByRole('button', { name: 'Show Original' }));
    expect(screen.getByText('Hej, se', { exact: false })).toBeOnTheScreen();
    expect(screen.getByText('This email is in Danish.')).toBeOnTheScreen();
  });

  it('shows the untranslated end of a very long plain-text message after its translated start', async () => {
    const start = 'Hej med dig. '.repeat(1_500);
    const end = `\n${'Vi ses i morgen. '.repeat(40)}`;
    await show({ text: start + end });
    fireEvent.press(screen.getByRole('button', { name: 'Translate to English' }));
    expect(lastHostProps().texts).toEqual([start]);

    act(() => lastHostProps().onTranslated(['Hi there.']));

    expect(screen.getByText(`Hi there.${end}`)).toBeOnTheScreen();
  });

  it('says translation is unavailable and drops the host when Apple fails', async () => {
    await show();
    fireEvent.press(screen.getByRole('button', { name: 'Translate to English' }));

    act(() => lastHostProps().onFailed('The language download was declined.'));

    expect(screen.getByText("Translation isn't available for Danish.")).toBeOnTheScreen();
    expect(screen.queryByText('The language download was declined.')).toBeNull();
    expect(screen.queryByTestId('translation-host')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('translates the texts the HTML body collects and never mounts the host for blank ones', async () => {
    await show({ html: '<p>Hej med dig</p>', text: 'Hej med dig' });
    fireEvent.press(screen.getByRole('button', { name: 'Translate to English' }));
    expect(lastHtmlBodyProps().collectRequested).toBe(true);
    expect(screen.queryByTestId('translation-host')).toBeNull();

    act(() => lastHtmlBodyProps().onTextsCollected(['Hej', ' ', 'med dig']));
    expect(lastHostProps().texts).toEqual(['Hej', 'med dig']);

    act(() => lastHostProps().onTranslated(['Hi', 'with you']));
    expect(lastHtmlBodyProps().translatedTexts).toEqual(['Hi', ' ', 'with you']);

    fireEvent.press(screen.getByRole('button', { name: 'Show Original' }));
    expect(lastHtmlBodyProps().restoreRequested).toBe(true);

    fireEvent.press(screen.getByRole('button', { name: 'Translate to English' }));
    (TranslationHost as jest.Mock).mockClear();
    act(() => lastHtmlBodyProps().onTextsCollected([' ', '\n']));
    expect(TranslationHost).not.toHaveBeenCalled();
    expect(screen.getByText("Translation isn't available for Danish.")).toBeOnTheScreen();
  });

  it('shows the translate banner above the remote images banner', async () => {
    await show({ html: '<p>Hej med dig</p>', text: 'Hej med dig', hasRemoteContent: true });

    const banners = screen.getAllByText(/^(This email is in Danish\.|Remote images are blocked\.)$/);

    expect(banners.map((banner) => banner.props.children)).toEqual(['This email is in Danish.', 'Remote images are blocked.']);
  });

  it('hands the message to the translation app on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await show();

    fireEvent.press(screen.getByRole('button', { name: 'Translate' }));

    expect(handOffTranslation).toHaveBeenCalledWith(danishText);
    expect(screen.queryByTestId('translation-host')).toBeNull();
  });

  it('re-renders only the message being translated', async () => {
    const renders: Record<string, number> = { first: 0, second: 0 };
    const count = (id: string) => (renders[id] += 1);
    renderWithProviders(
      <>
        <Profiler id="first" onRender={count}>
          <BodyContent text={danishText} hasRemoteContent={false} attachments={[]} onOpen={jest.fn()} />
        </Profiler>
        <Profiler id="second" onRender={count}>
          <BodyContent text="Tak for sidst, vi ses" hasRemoteContent={false} attachments={[]} onOpen={jest.fn()} />
        </Profiler>
      </>,
    );
    await settle();
    const secondBefore = renders.second;

    fireEvent.press(screen.getAllByRole('button', { name: 'Translate to English' })[0]);

    expect(renders.second).toBe(secondBefore);
    expect(screen.getByTestId('translation-host')).toBeOnTheScreen();
  });
});
