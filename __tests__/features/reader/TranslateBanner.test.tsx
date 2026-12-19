import { ActivityIndicator } from 'react-native';
import { fireEvent, screen } from '@testing-library/react-native';

import { TranslateBanner } from '@/features/reader/components/TranslateBanner';
import type { TranslationOffer, TranslationState } from '@/features/reader/useMessageTranslation';
import i18n from '@/utils/i18n';

import { renderWithProviders } from '../../helpers/render';

const IN_PLACE: TranslationOffer = {
  sourceLanguage: 'da',
  sourceName: 'Danish',
  targetLanguage: 'en',
  targetName: 'English',
  mode: 'inPlace',
};
const HAND_OFF: TranslationOffer = { ...IN_PLACE, targetLanguage: null, targetName: null, mode: 'handOff' };

const onTranslate = jest.fn();
const onShowOriginal = jest.fn();

function show(state: TranslationState, offer = IN_PLACE) {
  renderWithProviders(<TranslateBanner offer={offer} state={state} onTranslate={onTranslate} onShowOriginal={onShowOriginal} />);
}

describe('TranslateBanner', () => {
  beforeAll(() => i18n.changeLanguage('en'));
  beforeEach(() => jest.clearAllMocks());

  it('offers to translate the message into the target language', () => {
    show('idle');

    expect(screen.getByText('This email is in Danish.')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Translate to English' }));

    expect(onTranslate).toHaveBeenCalledTimes(1);
  });

  it('shows a spinner and no action while translating', () => {
    show('translating');

    expect(screen.getByText('This email is in Danish.')).toBeOnTheScreen();
    expect(screen.UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers the original back once translated', () => {
    show('translated');

    expect(screen.getByText('Translated from Danish.')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Show Original' }));

    expect(onShowOriginal).toHaveBeenCalledTimes(1);
    expect(onTranslate).not.toHaveBeenCalled();
  });

  it('offers a plain Translate when another app does the translation', () => {
    show('idle', HAND_OFF);

    expect(screen.getByText('This email is in Danish.')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Translate' }));

    expect(onTranslate).toHaveBeenCalledTimes(1);
  });

  it('says when translation is unavailable, with no action', () => {
    show('unavailable');

    expect(screen.getByText("Translation isn't available for Danish.")).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
  });
});
