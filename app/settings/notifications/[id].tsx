import { useLocalSearchParams, useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useAccounts } from '@/core/hooks';
import { accountName } from '@/features/accounts/accountName';
import { CATEGORIES, PRESENTATION, filterOf, notifiedCategories, withNotifiedCategory } from '@/features/categories/categories';
import { SettingsPage } from '@/features/settings/components/SettingsPage';
import { useSettingsStore } from '@/stores/settingsStore';
import { FormSection, ListRow, Toggle } from '@/ui/components';

export default function AccountNotificationsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const { dark } = useTheme();
  const account = useAccounts().find((candidate) => candidate.id === id);
  const accountNames = useSettingsStore((state) => state.accountNames);
  const notified = useSettingsStore((state) => !state.silencedAccountIds.includes(id));
  const categoriesEnabled = useSettingsStore((state) => state.categoriesEnabled);
  const chosen = useSettingsStore((state) => notifiedCategories(state.notificationCategories, id));
  const setAccountNotified = useSettingsStore((state) => state.setAccountNotified);
  const setNotificationCategories = useSettingsStore((state) => state.setNotificationCategories);

  if (!account) return <SettingsPage title="">{null}</SettingsPage>;

  return (
    <SettingsPage title={accountName(account, accountNames)}>
      <FormSection>
        <ListRow
          title={t('settings.notifyThisAccount')}
          trailing={
            <Toggle
              value={notified}
              onValueChange={(value) => setAccountNotified(id, value)}
              accessibilityLabel={t('settings.notifyThisAccount')}
            />
          }
        />
      </FormSection>
      {notified && categoriesEnabled ? (
        <FormSection title={t('settings.notifiedCategories')}>
          {CATEGORIES.map((category) => {
            const { label, Icon, tint } = PRESENTATION[filterOf(category)];
            return (
              <ListRow
                key={category}
                title={t(label)}
                leading={<Icon size={22} color={tint[dark ? 'dark' : 'light']} />}
                trailing={
                  <Toggle
                    value={chosen.includes(category)}
                    onValueChange={(value) => setNotificationCategories(id, withNotifiedCategory(chosen, category, value))}
                    accessibilityLabel={t(label)}
                  />
                }
              />
            );
          })}
        </FormSection>
      ) : null}
    </SettingsPage>
  );
}
