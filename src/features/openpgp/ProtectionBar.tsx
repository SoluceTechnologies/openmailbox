import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Lock, PenLine } from 'lucide-react-native';

import { Chip, Typography } from '@/ui/components';

import type { useProtection } from './useProtection';
import type { useRecipientKeys } from './useRecipientKeys';

interface Props {
  protection: ReturnType<typeof useProtection>;
  recipientKeys: ReturnType<typeof useRecipientKeys>;
}

/** The Sign and Encrypt switches of the composer, and the keys the message would be encrypted to. */
export function ProtectionBar({ protection, recipientKeys }: Props) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  if (!protection.available) return null;

  // choose the key as soon as it is needed, rather than when sending
  const toggle = async (on: boolean, flip: () => void) => {
    try {
      if (on || (await protection.ownKey())) flip();
    } catch (error) {
      Alert.alert(t('openpgp.keyFailed'), String(error));
    }
  };

  const choose = async (address: string) => {
    try {
      await recipientKeys.choose(address);
    } catch (error) {
      Alert.alert(t('openpgp.keyFailed'), String(error));
    }
  };

  const icon = (Icon: typeof Lock, on: boolean) => <Icon size={14} color={on ? colors.primaryText : colors.textSecondary} />;

  return (
    <View style={styles.bar}>
      <View style={styles.chips}>
        <Chip
          small
          rounded
          active={protection.sign}
          icon={icon(PenLine, protection.sign)}
          onPress={() => void toggle(protection.sign, protection.toggleSign)}
        >
          {t('openpgp.sign')}
        </Chip>
        <Chip
          small
          rounded
          active={protection.encrypt}
          icon={icon(Lock, protection.encrypt)}
          onPress={() => void toggle(protection.encrypt, protection.toggleEncrypt)}
        >
          {t('openpgp.encrypt')}
        </Chip>
      </View>
      {!protection.encrypt && recipientKeys.everyoneHasKey ? (
        <Pressable accessibilityRole="button" onPress={() => void toggle(false, protection.toggleEncrypt)}>
          <Typography variant="caption" color="primary" weight="600">
            {t('openpgp.canEncrypt')}
          </Typography>
        </Pressable>
      ) : null}
      {protection.encrypt ? (
        <>
          {recipientKeys.recipients.map(({ address, key }) =>
            key === undefined ? (
              <Typography key={address} variant="caption" color="secondary">
                {t('openpgp.lookingForKey', { address })}
              </Typography>
            ) : key === null ? (
              <Pressable key={address} accessibilityRole="button" onPress={() => void choose(address)}>
                <Typography variant="caption" style={{ color: colors.warning }}>
                  {t('openpgp.noRecipientKey', { address })}
                </Typography>
              </Pressable>
            ) : (
              <Typography key={address} variant="caption" color="secondary" style={key.mismatch ? { color: colors.warning } : undefined}>
                {t(key.mismatch ? 'openpgp.keyMismatch' : 'openpgp.recipientKey', { address, owner: key.owner })}
              </Typography>
            ),
          )}
          <Typography variant="caption" color="secondary">
            {t(protection.hideSubject ? 'openpgp.addressesNotEncrypted' : 'openpgp.subjectNotEncrypted')}
          </Typography>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { gap: 4, paddingHorizontal: 16, paddingVertical: 8 },
  chips: { flexDirection: 'row', gap: 8 },
});
