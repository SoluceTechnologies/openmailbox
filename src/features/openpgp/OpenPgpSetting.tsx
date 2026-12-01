import { useMemo } from 'react';
import { Alert } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ChevronsUpDown, ShieldCheck } from 'lucide-react-native';

import { useSettingsStore } from '@/stores/settingsStore';
import { FormSection, ListRow, Select, Toggle } from '@/ui/components';

import { openPgp } from '../../../modules/openpgp';

import { requestAccess } from './requestAccess';

/** Choice of the app which checks signatures. Hidden where there is no OpenPGP support. */
export function OpenPgpSetting() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const provider = useSettingsStore((state) => state.openPgpProvider);
  const setProvider = useSettingsStore((state) => state.setOpenPgpProvider);
  const encryptSubject = useSettingsStore((state) => state.openPgpEncryptSubject);
  const setEncryptSubject = useSettingsStore((state) => state.setOpenPgpEncryptSubject);
  const providers = useMemo(() => openPgp?.listProviders() ?? [], []);
  if (!openPgp) return null;

  const options = [
    { value: '', label: t('openpgp.off') },
    ...providers.map(({ packageName, label }) => ({ value: packageName, label })),
  ];
  const detail = options.find((option) => option.value === provider)?.label ?? t('openpgp.unavailable');

  // only choose a provider which lets the app in; otherwise keep what was set
  const choose = async (next: string) => {
    if (next !== '' && !(await requestAccess(next))) {
      Alert.alert(t('openpgp.accessDenied'));
      return;
    }
    setProvider(next);
    // the first time it is switched on, offer what is otherwise easy to miss
    if (next !== '' && !useSettingsStore.getState().openPgpSubjectAsked) {
      Alert.alert(t('openpgp.askSubjectTitle'), t('openpgp.encryptSubjectHint'), [
        { text: t('openpgp.notNow'), style: 'cancel', onPress: () => setEncryptSubject(false) },
        { text: t('openpgp.encryptSubject'), onPress: () => setEncryptSubject(true) },
      ]);
    }
  };

  return (
    <FormSection footer={t(providers.length > 0 ? 'openpgp.settingHint' : 'openpgp.noProvider')}>
      <Select<string>
        value={provider}
        options={options}
        onChange={choose}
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
      {provider !== '' ? (
        <ListRow
          title={t('openpgp.encryptSubject')}
          subtitle={t('openpgp.encryptSubjectHint')}
          trailing={<Toggle value={encryptSubject} onValueChange={setEncryptSubject} accessibilityLabel={t('openpgp.encryptSubject')} />}
        />
      ) : null}
    </FormSection>
  );
}
