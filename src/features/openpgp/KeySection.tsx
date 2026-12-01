import { Alert } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react-native';

import { useSettingsStore } from '@/stores/settingsStore';
import { FormSection, ListRow, Toggle } from '@/ui/components';

import { openPgp } from '../../../modules/openpgp';

import { selectKey } from './selectKey';

/** The key used for each address of an account. Hidden until an OpenPGP app is chosen. */
export function KeySection({ addresses }: { addresses: string[] }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const provider = useSettingsStore((state) => state.openPgpProvider);
  const keys = useSettingsStore((state) => state.openPgpKeys);
  const setKey = useSettingsStore((state) => state.setOpenPgpKey);
  if (!openPgp || provider === '') return null;

  const choose = async (address: string) => {
    try {
      const keyId = await selectKey(provider, address);
      if (keyId) setKey(address, { keyId, signByDefault: keys[address.toLowerCase()]?.signByDefault ?? false });
    } catch (error) {
      Alert.alert(t('openpgp.keyFailed'), String(error));
    }
  };

  return (
    <FormSection title={t('openpgp.keys')} footer={t('openpgp.keysHint')}>
      {addresses.flatMap((address) => {
        const key = keys[address.toLowerCase()];
        const rows = [
          <ListRow
            key={address}
            title={address}
            subtitle={key ? `0x${key.keyId}` : t('openpgp.noKey')}
            leading={<KeyRound size={20} color={colors.primary} />}
            onPress={() => void choose(address)}
          />,
        ];
        if (key) {
          rows.push(
            <ListRow
              key={`${address}-sign`}
              title={t('openpgp.signByDefault')}
              trailing={
                <Toggle
                  value={key.signByDefault}
                  onValueChange={(signByDefault) => setKey(address, { ...key, signByDefault })}
                  accessibilityLabel={`${t('openpgp.signByDefault')}, ${address}`}
                />
              }
            />,
          );
        }
        return rows;
      })}
    </FormSection>
  );
}
