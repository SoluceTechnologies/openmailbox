import { useMemo } from 'react';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ChevronsUpDown, ShieldCheck } from 'lucide-react-native';

import { useSettingsStore } from '@/stores/settingsStore';
import { FormSection, ListRow, Select } from '@/ui/components';

import { openPgp } from '../../../modules/openpgp';

/** Choice of the app which checks signatures. Hidden where there is no OpenPGP support. */
export function OpenPgpSetting() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const provider = useSettingsStore((state) => state.openPgpProvider);
  const setProvider = useSettingsStore((state) => state.setOpenPgpProvider);
  const providers = useMemo(() => openPgp?.listProviders() ?? [], []);
  if (!openPgp) return null;

  const options = [
    { value: '', label: t('openpgp.off') },
    ...providers.map(({ packageName, label }) => ({ value: packageName, label })),
  ];
  const detail = options.find((option) => option.value === provider)?.label ?? t('openpgp.unavailable');

  return (
    <FormSection footer={t(providers.length > 0 ? 'openpgp.settingHint' : 'openpgp.noProvider')}>
      <Select<string>
        value={provider}
        options={options}
        onChange={setProvider}
        accessibilityLabel={t('openpgp.setting')}
        trigger={
          <ListRow
            title={t('openpgp.setting')}
            detail={detail}
            leading={<ShieldCheck size={22} color={colors.primary} />}
            trailing={<ChevronsUpDown size={16} color={colors.textTertiary} />}
          />
        }
      />
    </FormSection>
  );
}
