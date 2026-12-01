import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ShieldAlert, ShieldCheck, ShieldQuestionMark } from 'lucide-react-native';

import { Spinner, Typography } from '@/ui/components';

import { openPgp } from '../../../modules/openpgp';

import { presentSignature, type SignaturePresentation } from './signaturePresentation';
import { useSignature } from './useSignature';

const ICONS = { good: ShieldCheck, neutral: ShieldQuestionMark, warning: ShieldAlert };

/** Shown above a PGP signed message once a provider is chosen in the settings. */
export function SignatureBanner({ emailId, sender }: { emailId: string; sender: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { enabled, check } = useSignature(emailId, sender);
  if (!enabled) return null;

  const reply = check.data;
  const presentation: SignaturePresentation = check.isFetching
    ? { title: 'openpgp.checking', tone: 'neutral' }
    : check.isError || !reply
      ? { title: 'openpgp.failed', tone: 'neutral' }
      : presentSignature(reply);
  const color = { good: colors.primary, neutral: colors.textSecondary, warning: colors.warning }[presentation.tone];
  const Icon = ICONS[presentation.tone];
  const signer = !check.isFetching && reply?.kind === 'result' ? [reply.userId, reply.keyId].filter(Boolean).join('\n') : '';

  const act = async () => {
    const { action } = presentation;
    if (action) await openPgp?.openProviderScreen(action.screen);
    await check.refetch();
  };
  const actionLabel = presentation.action?.label ?? (check.isError ? 'openpgp.retry' : undefined);

  return (
    <View style={[styles.banner, { backgroundColor: colors.surface }]}>
      {check.isFetching ? <Spinner size="small" /> : <Icon size={16} color={color} />}
      <View style={styles.text}>
        <Typography variant="caption" weight="600" style={{ color }}>
          {t(presentation.title)}
        </Typography>
        {signer ? (
          <Typography variant="caption" color="secondary" selectable>
            {signer}
          </Typography>
        ) : null}
      </View>
      {actionLabel && !check.isFetching ? (
        <Pressable accessibilityRole="button" onPress={act} hitSlop={8}>
          <Typography variant="caption" color="primary" weight="600">
            {t(actionLabel)}
          </Typography>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 10, marginBottom: 8 },
  text: { flex: 1 },
});
