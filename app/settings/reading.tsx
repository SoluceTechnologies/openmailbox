import type { ReactNode } from 'react';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, ChevronsUpDown, CircleUserRound, ImageOff, Tags, Type } from 'lucide-react-native';

import { SettingsPage } from '@/features/settings/components/SettingsPage';
import { SWIPE_CHOICES, type SwipeChoice } from '@/features/threads/threadActions';
import { useSettingsStore } from '@/stores/settingsStore';
import { FormSection, ListRow, Select, Toggle } from '@/ui/components';

const SWIPE_LABELS: Record<SwipeChoice, string> = {
  none: 'settings.swipeNone',
  read: 'settings.swipeRead',
  flag: 'threads.flag',
  remind: 'reminders.title',
  move: 'settings.swipeMove',
  archive: 'threads.archive',
  delete: 'threads.delete',
};

function SwipeSelect({ title, icon, value, onChange }: { title: string; icon: ReactNode; value: SwipeChoice; onChange: (choice: SwipeChoice) => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <Select<SwipeChoice>
      value={value}
      options={SWIPE_CHOICES.map((choice) => ({ value: choice, label: t(SWIPE_LABELS[choice]) }))}
      onChange={onChange}
      accessibilityLabel={title}
      trigger={
        <ListRow
          title={title}
          detail={t(SWIPE_LABELS[value])}
          leading={icon}
          trailing={<ChevronsUpDown size={16} color={colors.textTertiary} />}
        />
      }
    />
  );
}

export default function ReadingSettingsScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const loadRemoteImages = useSettingsStore((state) => state.loadRemoteImages);
  const setLoadRemoteImages = useSettingsStore((state) => state.setLoadRemoteImages);
  const sameTextSize = useSettingsStore((state) => state.sameTextSize);
  const setSameTextSize = useSettingsStore((state) => state.setSameTextSize);
  const categoriesEnabled = useSettingsStore((state) => state.categoriesEnabled);
  const setCategoriesEnabled = useSettingsStore((state) => state.setCategoriesEnabled);
  const contactPictures = useSettingsStore((state) => state.contactPictures);
  const setContactPictures = useSettingsStore((state) => state.setContactPictures);
  const swipeLeft = useSettingsStore((state) => state.swipeLeft);
  const setSwipeLeft = useSettingsStore((state) => state.setSwipeLeft);
  const swipeRight = useSettingsStore((state) => state.swipeRight);
  const setSwipeRight = useSettingsStore((state) => state.setSwipeRight);

  return (
    <SettingsPage title={t('settings.reading')}>
      <FormSection footer={t('settings.inboxCategoriesHint')}>
        <ListRow
          title={t('settings.inboxCategories')}
          leading={<Tags size={22} color={colors.primary} />}
          trailing={<Toggle value={categoriesEnabled} onValueChange={setCategoriesEnabled} accessibilityLabel={t('settings.inboxCategories')} />}
        />
      </FormSection>

      <FormSection title={t('settings.swipe')} footer={t('settings.swipeHint')}>
        <SwipeSelect
          title={t('settings.swipeLeft')}
          icon={<ArrowLeft size={22} color={colors.primary} />}
          value={swipeLeft}
          onChange={setSwipeLeft}
        />
        <SwipeSelect
          title={t('settings.swipeRight')}
          icon={<ArrowRight size={22} color={colors.primary} />}
          value={swipeRight}
          onChange={setSwipeRight}
        />
      </FormSection>

      <FormSection footer={t('settings.loadRemoteImagesHint')}>
        <ListRow
          title={t('settings.loadRemoteImages')}
          leading={<ImageOff size={22} color={colors.primary} />}
          trailing={<Toggle value={loadRemoteImages} onValueChange={setLoadRemoteImages} accessibilityLabel={t('settings.loadRemoteImages')} />}
        />
      </FormSection>

      <FormSection footer={t('settings.contactPicturesHint')}>
        <ListRow
          title={t('settings.contactPictures')}
          leading={<CircleUserRound size={22} color={colors.primary} />}
          trailing={<Toggle value={contactPictures} onValueChange={setContactPictures} accessibilityLabel={t('settings.contactPictures')} />}
        />
      </FormSection>

      <FormSection footer={t('settings.sameTextSizeHint')}>
        <ListRow
          title={t('settings.sameTextSize')}
          leading={<Type size={22} color={colors.primary} />}
          trailing={<Toggle value={sameTextSize} onValueChange={setSameTextSize} accessibilityLabel={t('settings.sameTextSize')} />}
        />
      </FormSection>
    </SettingsPage>
  );
}
