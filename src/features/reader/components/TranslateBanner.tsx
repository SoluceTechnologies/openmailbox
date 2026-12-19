import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Languages } from 'lucide-react-native';

import { Spinner, Typography } from '@/ui/components';

import type { TranslationOffer, TranslationState } from '../useMessageTranslation';

const MESSAGE_KEYS: Record<TranslationState, string> = {
  idle: 'reader.translation.inLanguage',
  translating: 'reader.translation.inLanguage',
  translated: 'reader.translation.translatedFrom',
  unavailable: 'reader.translation.unavailable',
};

export function TranslateBanner({
  offer,
  state,
  onTranslate,
  onShowOriginal,
}: {
  offer: TranslationOffer;
  state: TranslationState;
  onTranslate: () => void;
  onShowOriginal: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const translateTitle =
    offer.mode === 'handOff' ? t('reader.translation.translate') : t('reader.translation.translateTo', { language: offer.targetName });
  const action =
    state === 'idle'
      ? { title: translateTitle, onPress: onTranslate }
      : state === 'translated'
        ? { title: t('reader.translation.showOriginal'), onPress: onShowOriginal }
        : null;

  return (
    <View style={[styles.banner, { backgroundColor: colors.surface }]}>
      <Languages size={16} color={colors.textSecondary} />
      <Typography variant="caption" color="secondary" style={styles.message}>
        {t(MESSAGE_KEYS[state], { language: offer.sourceName })}
      </Typography>
      {state === 'translating' ? <Spinner size="small" /> : null}
      {action ? (
        <Pressable accessibilityRole="button" accessibilityLabel={action.title} hitSlop={10} onPress={action.onPress}>
          <Typography variant="caption" color="primary" weight="600">
            {action.title}
          </Typography>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 10 },
  message: { flex: 1 },
});
