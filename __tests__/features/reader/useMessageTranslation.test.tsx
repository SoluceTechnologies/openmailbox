import { act, renderHook, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { getLocales } from 'expo-localization';

import { mailCore } from '@/core/mailCore';
import { useMessageTranslation } from '@/features/reader/useMessageTranslation';
import { useSettingsStore } from '@/stores/settingsStore';
import {
  canHandOffTranslation,
  handOffTranslation,
  languageName,
  translationAvailability,
} from '../../../modules/mail-translate';

jest.mock('expo-localization', () => ({ getLocales: jest.fn(() => [{ languageCode: 'en' }]) }));

jest.mock('../../../modules/mail-translate', () => ({
  translationAvailability: jest.fn(),
  languageName: jest.fn(),
  canHandOffTranslation: jest.fn(),
  handOffTranslation: jest.fn(),
}));

const LANGUAGE_NAMES: Record<string, string> = { da: 'Danish', de: 'German', en: 'English', fr: 'French' };

const detectLanguage = mailCore().detectLanguage as jest.Mock;
const mockGetLocales = getLocales as jest.Mock;
const mockAvailability = translationAvailability as jest.Mock;
const mockLanguageName = languageName as jest.Mock;
const mockCanHandOff = canHandOffTranslation as jest.Mock;
const mockHandOff = handOffTranslation as jest.Mock;

const danishHtml = { html: '<p>Hej med dig</p>', text: 'Hej med dig' };
const danishText = { html: undefined, text: 'Hej med dig, hvordan har du det?' };

function phoneLanguages(...codes: string[]) {
  mockGetLocales.mockReturnValue(codes.map((languageCode) => ({ languageCode })));
}

function settle() {
  return act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

async function renderTranslation(body: { html?: string; text: string } = danishHtml) {
  const rendered = renderHook(() => useMessageTranslation(body));
  await settle();
  return rendered;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, 'OS', 'ios');
  useSettingsStore.setState({ translationEnabled: true, language: 'en' });
  detectLanguage.mockReturnValue('da');
  phoneLanguages('en');
  mockAvailability.mockResolvedValue('ready');
  mockLanguageName.mockImplementation((code: string) => LANGUAGE_NAMES[code] ?? code);
  mockCanHandOff.mockReturnValue(true);
  mockHandOff.mockReturnValue(true);
});

afterEach(() => jest.restoreAllMocks());

describe('useMessageTranslation when the setting is off', () => {
  beforeEach(() => useSettingsStore.setState({ translationEnabled: false }));

  it('detects nothing, asks no native module and offers nothing', async () => {
    const { result } = await renderTranslation();

    expect(result.current.offer).toBeNull();
    expect(result.current.state).toBe('idle');
    expect(detectLanguage).not.toHaveBeenCalled();
    expect(mockGetLocales).not.toHaveBeenCalled();
    expect(mockAvailability).not.toHaveBeenCalled();
    expect(mockLanguageName).not.toHaveBeenCalled();
    expect(mockCanHandOff).not.toHaveBeenCalled();
  });

  it('renders once and ignores changes of the app language', async () => {
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return useMessageTranslation(danishHtml);
    });
    await settle();
    act(() => useSettingsStore.setState({ language: 'fr' }));
    await settle();

    expect(renders).toBe(1);
  });

  it('does nothing when asked to translate', async () => {
    const { result } = await renderTranslation();

    act(() => result.current.translate());

    expect(result.current.state).toBe('idle');
    expect(result.current.collectRequested).toBe(false);
    expect(mockHandOff).not.toHaveBeenCalled();
  });
});

describe('useMessageTranslation offer', () => {
  it('reads the legacy Android code in as Indonesian when it falls back to a phone language', async () => {
    useSettingsStore.setState({ language: 'oc' });
    phoneLanguages('in');
    mockAvailability.mockImplementation(async (_source: string, target: string) => (target === 'oc' ? 'unsupported' : 'ready'));

    const { result } = await renderTranslation();

    expect(result.current.offer).toMatchObject({ targetLanguage: 'id' });
  });

  it('offers to translate a Danish message in place on iOS', async () => {
    const { result } = await renderTranslation();

    expect(result.current.offer).toEqual({
      sourceLanguage: 'da',
      sourceName: 'Danish',
      targetLanguage: 'en',
      targetName: 'English',
      mode: 'inPlace',
    });
    expect(mockAvailability).toHaveBeenCalledWith('da', 'en');
    expect(mockLanguageName).toHaveBeenCalledWith('da', 'en');
    expect(mockLanguageName).toHaveBeenCalledWith('en', 'en');
  });

  it('offers nothing when Apple cannot translate the pair', async () => {
    mockAvailability.mockResolvedValue('unsupported');

    const { result } = await renderTranslation();

    expect(result.current.offer).toBeNull();
  });

  it('offers when the language still has to be downloaded', async () => {
    mockAvailability.mockResolvedValue('downloadable');

    const { result } = await renderTranslation();

    expect(result.current.offer?.mode).toBe('inPlace');
  });

  it('hands off on Android when a translation app is installed, without a target', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');

    const { result } = await renderTranslation();

    expect(result.current.offer).toEqual({
      sourceLanguage: 'da',
      sourceName: 'Danish',
      targetLanguage: null,
      targetName: null,
      mode: 'handOff',
    });
    expect(mockAvailability).not.toHaveBeenCalled();
  });

  it('offers nothing on Android without a translation app', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    mockCanHandOff.mockReturnValue(false);

    const { result } = await renderTranslation();

    expect(result.current.offer).toBeNull();
  });

  it('offers to translate an English message into a French app on an English phone', async () => {
    useSettingsStore.setState({ language: 'fr' });
    detectLanguage.mockReturnValue('en');
    phoneLanguages('en');

    const { result } = await renderTranslation();

    expect(result.current.offer).toMatchObject({ sourceLanguage: 'en', targetLanguage: 'fr', mode: 'inPlace' });
    expect(mockAvailability).toHaveBeenCalledWith('en', 'fr');
  });

  it('never falls back to the language the message is written in', async () => {
    useSettingsStore.setState({ language: 'oc' });
    phoneLanguages('da', 'fr');
    mockAvailability.mockImplementation(async (_source: string, target: string) => (target === 'oc' ? 'unsupported' : 'ready'));

    const { result } = await renderTranslation();

    expect(result.current.offer).toMatchObject({ targetLanguage: 'fr' });
    expect(mockAvailability).not.toHaveBeenCalledWith('da', 'da');
  });

  it('offers nothing and asks no native module for a message in the app language', async () => {
    useSettingsStore.setState({ language: 'fr' });
    detectLanguage.mockReturnValue('fr');

    const { result } = await renderTranslation();

    expect(result.current.offer).toBeNull();
    expect(mockAvailability).not.toHaveBeenCalled();
  });

  it('offers nothing when the language is not detected', async () => {
    detectLanguage.mockReturnValue(undefined);

    const { result } = await renderTranslation();

    expect(result.current.offer).toBeNull();
    expect(mockGetLocales).not.toHaveBeenCalled();
    expect(mockAvailability).not.toHaveBeenCalled();
  });

  it('translates into the first supported phone language when Apple cannot translate into the app language', async () => {
    useSettingsStore.setState({ language: 'oc' });
    phoneLanguages('fr');
    mockAvailability.mockImplementation(async (_source: string, target: string) => (target === 'oc' ? 'unsupported' : 'ready'));

    const { result } = await renderTranslation();

    expect(result.current.offer).toMatchObject({ targetLanguage: 'fr', targetName: 'French' });
    expect(mockLanguageName).toHaveBeenCalledWith('fr', 'oc');
  });

  it('offers nothing when no language of the app or the phone can be a target', async () => {
    useSettingsStore.setState({ language: 'oc' });
    phoneLanguages('oc');
    mockAvailability.mockImplementation(async (_source: string, target: string) => (target === 'oc' ? 'unsupported' : 'ready'));

    const { result } = await renderTranslation();

    expect(result.current.offer).toBeNull();
  });

  it('hides the offer as soon as the setting is turned off', async () => {
    const { result } = await renderTranslation();
    expect(result.current.offer).not.toBeNull();

    act(() => useSettingsStore.setState({ translationEnabled: false }));

    expect(result.current.offer).toBeNull();
  });

  it('keeps the offer of a new body when the previous body is answered last', async () => {
    const answerAvailability: Record<string, () => void> = {};
    mockAvailability.mockImplementation(
      (source: string) => new Promise((resolve) => (answerAvailability[source] = () => resolve('ready'))),
    );
    detectLanguage.mockImplementation((_html: string | undefined, text: string) => (text.startsWith('Hallo') ? 'de' : 'da'));
    const germanText = { html: undefined, text: 'Hallo, wie geht es dir?' };
    const { result, rerender } = renderHook((body: { html?: string; text: string }) => useMessageTranslation(body), {
      initialProps: danishText,
    });
    await settle();
    rerender(germanText);
    await settle();

    answerAvailability.de();
    await settle();
    answerAvailability.da();
    await settle();

    expect(result.current.offer).toMatchObject({ sourceLanguage: 'de', sourceName: 'German' });
  });

  it('detects once per body and sends at most 64 KB of HTML and 16 KB of text', async () => {
    const body = { html: `<p>${'a'.repeat(100_000)}</p>`, text: 'b'.repeat(20_000) };
    const { rerender } = renderHook(() => useMessageTranslation(body));
    await settle();
    rerender({});
    await settle();

    expect(detectLanguage).toHaveBeenCalledTimes(1);
    const [html, text] = detectLanguage.mock.calls[0];
    expect(html).toHaveLength(64 * 1024);
    expect(text).toHaveLength(16 * 1024);
  });
});

describe('useMessageTranslation in place', () => {
  it('collects the HTML texts, translates them and restores the original', async () => {
    const { result } = await renderTranslation();

    act(() => result.current.translate());
    expect(result.current.state).toBe('translating');
    expect(result.current.collectRequested).toBe(true);
    expect(result.current.textsToTranslate).toBeNull();

    act(() => result.current.onTextsCollected(['Hej', '  ', 'Tak']));
    expect(result.current.collectRequested).toBe(false);
    expect(result.current.textsToTranslate).toEqual(['Hej', 'Tak']);

    act(() => result.current.onTranslated(['Hi', 'Thanks']));
    expect(result.current.state).toBe('translated');
    expect(result.current.textsToTranslate).toBeNull();
    expect(result.current.translatedTexts).toEqual(['Hi', '  ', 'Thanks']);

    act(() => result.current.showOriginal());
    expect(result.current.state).toBe('idle');
    expect(result.current.translatedTexts).toBeNull();
    expect(result.current.restoreRequested).toBe(true);

    act(() => result.current.translate());
    expect(result.current.state).toBe('translating');
    expect(result.current.restoreRequested).toBe(false);
    expect(result.current.collectRequested).toBe(true);
  });

  it('becomes unavailable when the collected texts are all blank', async () => {
    const { result } = await renderTranslation();

    act(() => result.current.translate());
    act(() => result.current.onTextsCollected([' ', '\n']));

    expect(result.current.state).toBe('unavailable');
    expect(result.current.textsToTranslate).toBeNull();
  });

  it('becomes unavailable when the translation fails', async () => {
    const { result } = await renderTranslation();

    act(() => result.current.translate());
    act(() => result.current.onTextsCollected(['Hej']));
    act(() => result.current.onTranslationFailed());

    expect(result.current.state).toBe('unavailable');
    expect(result.current.textsToTranslate).toBeNull();
  });

  it('ignores texts and translations nobody asked for', async () => {
    const { result } = await renderTranslation();

    act(() => result.current.onTextsCollected(['Hej']));
    act(() => result.current.onTranslated(['Hi']));

    expect(result.current.state).toBe('idle');
    expect(result.current.textsToTranslate).toBeNull();
    expect(result.current.translatedTexts).toBeNull();
  });

  it('translates a plain-text body directly without collecting', async () => {
    const { result } = await renderTranslation(danishText);

    act(() => result.current.translate());
    expect(result.current.collectRequested).toBe(false);
    expect(result.current.textsToTranslate).toEqual([danishText.text]);

    act(() => result.current.onTranslated(['Hi there, how are you?']));
    expect(result.current.state).toBe('translated');
    expect(result.current.translatedTexts).toEqual(['Hi there, how are you?']);
  });
});

describe('useMessageTranslation plain-text limit', () => {
  it('translates at most 20 000 characters of a plain-text body and keeps the rest as written', async () => {
    const line = `${'Hej med dig. '.repeat(7)}\n`;
    const longText = { html: undefined, text: line.repeat(250) };
    const { result } = await renderTranslation(longText);

    act(() => result.current.translate());
    const [translatedPart] = result.current.textsToTranslate!;
    expect(result.current.textsToTranslate).toHaveLength(1);
    expect(translatedPart.length).toBeLessThanOrEqual(20_000);
    expect(longText.text.startsWith(translatedPart)).toBe(true);

    act(() => result.current.onTranslated(['Hi there.']));
    expect(result.current.translatedTexts).toEqual(['Hi there.', longText.text.slice(translatedPart.length)]);
  });
});

describe('useMessageTranslation hand-off', () => {
  beforeEach(() => jest.replaceProperty(Platform, 'OS', 'android'));

  it('hands the plain text of a plain-text body to the translation app and stays idle', async () => {
    const { result } = await renderTranslation(danishText);

    act(() => result.current.translate());

    expect(mockHandOff).toHaveBeenCalledWith(danishText.text);
    expect(result.current.state).toBe('idle');
    expect(result.current.collectRequested).toBe(false);
    expect(result.current.textsToTranslate).toBeNull();
  });

  it('hands the text the reader shows to the translation app for an HTML body', async () => {
    const { result } = await renderTranslation({ html: '<p>Hej</p><p>med dig</p>', text: 'View this email in your browser.' });

    act(() => result.current.translate());

    expect(mockHandOff).not.toHaveBeenCalled();
    expect(result.current.collectRequested).toBe(true);

    act(() => result.current.onTextsCollected(['Hej', 'med dig']));

    expect(mockHandOff).toHaveBeenCalledWith('Hej\nmed dig');
    expect(result.current.state).toBe('idle');
    expect(result.current.collectRequested).toBe(false);
  });

  it('becomes unavailable when no app takes the collected text', async () => {
    mockHandOff.mockReturnValue(false);
    const { result } = await renderTranslation();

    act(() => result.current.translate());
    act(() => result.current.onTextsCollected(['Hej']));

    expect(result.current.state).toBe('unavailable');
  });

  it('becomes unavailable when no app takes the text', async () => {
    mockHandOff.mockReturnValue(false);
    const { result } = await renderTranslation(danishText);

    act(() => result.current.translate());

    expect(result.current.state).toBe('unavailable');
  });
});

describe('useMessageTranslation timeout', () => {
  const thirtySeconds = 30_000;

  afterEach(() => jest.useRealTimers());

  it('becomes unavailable when Apple never answers once the languages are ready', async () => {
    const { result } = await renderTranslation(danishText);
    jest.useFakeTimers();

    act(() => result.current.translate());
    act(() => result.current.onTranslationPrepared());
    act(() => jest.advanceTimersByTime(thirtySeconds));

    expect(result.current.state).toBe('unavailable');
    expect(result.current.textsToTranslate).toBeNull();
  });

  it('waits without a limit while Apple asks to download the languages', async () => {
    const { result } = await renderTranslation(danishText);
    jest.useFakeTimers();

    act(() => result.current.translate());
    act(() => jest.advanceTimersByTime(10 * 60_000));

    expect(result.current.state).toBe('translating');
  });

  it('keeps a translation that arrives before the limit', async () => {
    const { result } = await renderTranslation(danishText);
    jest.useFakeTimers();

    act(() => result.current.translate());
    act(() => result.current.onTranslationPrepared());
    act(() => jest.advanceTimersByTime(thirtySeconds - 1));
    act(() => result.current.onTranslated(['Hi there, how are you?']));
    act(() => jest.advanceTimersByTime(thirtySeconds));

    expect(result.current.state).toBe('translated');
  });

  it('becomes unavailable when the message view never returns its texts', async () => {
    const { result } = await renderTranslation(danishHtml);
    jest.useFakeTimers();

    act(() => result.current.translate());
    act(() => jest.advanceTimersByTime(thirtySeconds));

    expect(result.current.state).toBe('unavailable');
    expect(result.current.collectRequested).toBe(false);
  });

  it('becomes unavailable on Android when the message view never returns the text to hand off', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const { result } = await renderTranslation(danishHtml);
    jest.useFakeTimers();

    act(() => result.current.translate());
    act(() => jest.advanceTimersByTime(thirtySeconds));

    expect(result.current.state).toBe('unavailable');
    expect(mockHandOff).not.toHaveBeenCalled();
  });
});
