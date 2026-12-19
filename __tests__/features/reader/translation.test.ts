import { isForeignLanguage, mergeTranslations, translationTarget } from '@/features/reader/translation';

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
