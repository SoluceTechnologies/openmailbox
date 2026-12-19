import { isForeignLanguage, mergeTranslations, splitAtTranslationLimit, translationTarget } from '@/features/reader/translation';

const appleSupports = (code: string) => code !== 'oc';

describe('isForeignLanguage', () => {
  it('flags a Danish message for an English app on an English phone', () => {
    expect(isForeignLanguage('da', 'en', ['en'])).toBe(true);
  });

  it('leaves a Danish message alone when Danish is one of the phone languages', () => {
    expect(isForeignLanguage('da', 'en', ['da', 'en'])).toBe(false);
  });

  it('leaves a message in the app language alone', () => {
    expect(isForeignLanguage('fr', 'fr', [])).toBe(false);
  });
});

describe('translationTarget', () => {
  it('translates into the app language when it is supported', () => {
    expect(translationTarget('en', ['fr'], appleSupports)).toBe('en');
  });

  it('falls back to the first supported phone language when the app language is not supported', () => {
    expect(translationTarget('oc', ['fr'], appleSupports)).toBe('fr');
    expect(translationTarget('oc', ['oc', 'de', 'fr'], appleSupports)).toBe('de');
  });

  it('has no target when neither the app nor the phone languages are supported', () => {
    expect(translationTarget('oc', ['oc'], appleSupports)).toBeNull();
  });
});

describe('mergeTranslations', () => {
  it('puts each translation back in place of its original and keeps blank texts', () => {
    expect(mergeTranslations(['Hej', '  ', 'Tak'], ['Hi', 'Thanks'])).toEqual(['Hi', '  ', 'Thanks']);
  });

  it('keeps the original when a translation is missing', () => {
    expect(mergeTranslations(['Hej', 'Tak'], ['Hi'])).toEqual(['Hi', 'Tak']);
  });
});

describe('splitAtTranslationLimit', () => {
  it('keeps a text of up to 20 000 characters whole', () => {
    const text = 'a'.repeat(20_000);

    expect(splitAtTranslationLimit(text)).toEqual([text]);
  });

  it('cuts a longer text at its last line break before 20 000 characters', () => {
    const line = `${'a'.repeat(99)}\n`;
    const text = line.repeat(300);

    const [translated, untranslated] = splitAtTranslationLimit(text);

    expect(translated).toHaveLength(19_999);
    expect(untranslated.startsWith('\n')).toBe(true);
    expect(translated + untranslated).toBe(text);
  });

  it('cuts a longer text without line breaks at 20 000 characters', () => {
    const text = 'a'.repeat(25_000);

    expect(splitAtTranslationLimit(text)).toEqual(['a'.repeat(20_000), 'a'.repeat(5_000)]);
  });
});
