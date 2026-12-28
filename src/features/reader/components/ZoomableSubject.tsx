import { StyleSheet, View } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ZoomIn } from 'lucide-react-native';

import { IconButton, Typography } from '@/ui/components';

interface ZoomableSubjectProps {
  subject: string;
  selectable?: boolean;
  onZoom?: () => void;
}

export function ZoomableSubject({ subject, selectable, onZoom }: ZoomableSubjectProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <Typography testID="message-subject" selectable={selectable} style={[styles.subject, { color: colors.text }]}>
        {subject}
      </Typography>
      {onZoom ? (
        <View style={styles.button}>
          <IconButton variant="plain" size={44} accessibilityLabel={t('reader.zoom')} onPress={onZoom}>
            <ZoomIn size={22} color={colors.primary} />
          </IconButton>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 4, paddingHorizontal: 16 },
  subject: { flex: 1, fontSize: 22, lineHeight: 28, fontWeight: '700' },
  button: { marginVertical: -8, marginRight: -11 },
});
