import type { ReactNode } from 'react';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, ChevronsUpDown, CircleUserRound, ImageOff, Languages, Reply, TextAlignStart, Tags } from 'lucide-react-native';

import { SettingsPage } from '@/features/settings/components/SettingsPage';
import { READER_SWIPE_CHOICES } from '@/features/reader/messageActions';
import { SWIPE_CHOICES, type SwipeChoice } from '@/features/threads/threadActions';
import { PREVIEW_LINES, useSettingsStore, type PreviewLines } from '@/stores/settingsStore';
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

function SwipeSelect({
  title,
  icon,
  value,
  onChange,
  choices = SWIPE_CHOICES,
}: {
  title: string;
  icon: ReactNode;
  value: SwipeChoice;
  onChange: (choice: SwipeChoice) => void;
  choices?: SwipeChoice[];
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <Select<SwipeChoice>
      value={value}
      options={choices.map((choice) => ({ value: choice, label: t(SWIPE_LABELS[choice]) }))}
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

function PreviewSelect() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const previewLines = useSettingsStore((state) => state.previewLines);
  const setPreviewLines = useSettingsStore((state) => state.setPreviewLines);
  const label = (lines: PreviewLines) => (lines === 0 ? t('settings.previewNone') : t('settings.previewLines', { count: lines }));
  return (
    <Select<PreviewLines>
      value={previewLines}
      options={PREVIEW_LINES.map((lines) => ({ value: lines, label: label(lines) }))}
      onChange={setPreviewLines}
      accessibilityLabel={t('settings.preview')}
      trigger={
        <ListRow
          title={t('settings.preview')}
          detail={label(previewLines)}
          leading={<TextAlignStart size={22} color={colors.primary} />}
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
  const translationEnabled = useSettingsStore((state) => state.translationEnabled);
  const setTranslationEnabled = useSettingsStore((state) => state.setTranslationEnabled);
  const categoriesEnabled = useSettingsStore((state) => state.categoriesEnabled);
  const setCategoriesEnabled = useSettingsStore((state) => state.setCategoriesEnabled);
  const contactPictures = useSettingsStore((state) => state.contactPictures);
  const setContactPictures = useSettingsStore((state) => state.setContactPictures);
  const swipeLeft = useSettingsStore((state) => state.swipeLeft);
  const setSwipeLeft = useSettingsStore((state) => state.setSwipeLeft);
  const swipeRight = useSettingsStore((state) => state.swipeRight);
  const setSwipeRight = useSettingsStore((state) => state.setSwipeRight);
  const readerSwipe = useSettingsStore((state) => state.readerSwipe);
  const setReaderSwipe = useSettingsStore((state) => state.setReaderSwipe);

  return (
    <SettingsPage title={t('settings.reading')}>
      <FormSection footer={t('settings.inboxCategoriesHint')}>
        <ListRow
          title={t('settings.inboxCategories')}
          leading={<Tags size={22} color={colors.primary} />}
          trailing={<Toggle value={categoriesEnabled} onValueChange={setCategoriesEnabled} accessibilityLabel={t('settings.inboxCategories')} />}
        />
      </FormSection>

      <FormSection>
        <PreviewSelect />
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
        <SwipeSelect
          title={t('settings.readerSwipe')}
          icon={<Reply size={22} color={colors.primary} />}
          value={readerSwipe}
          onChange={(choice) => setReaderSwipe(choice === 'archive' ? 'archive' : 'delete')}
          choices={READER_SWIPE_CHOICES}
        />
      </FormSection>

      <FormSection footer={t('settings.loadRemoteImagesHint')}>
        <ListRow
          title={t('settings.loadRemoteImages')}
          leading={<ImageOff size={22} color={colors.primary} />}
          trailing={<Toggle value={loadRemoteImages} onValueChange={setLoadRemoteImages} accessibilityLabel={t('settings.loadRemoteImages')} />}
        />
      </FormSection>

      <FormSection footer={t('settings.translationHint')}>
        <ListRow
          title={t('settings.translation')}
          leading={<Languages size={22} color={colors.primary} />}
          trailing={<Toggle value={translationEnabled} onValueChange={setTranslationEnabled} accessibilityLabel={t('settings.translation')} />}
        />
      </FormSection>

      <FormSection footer={t('settings.contactPicturesHint')}>
        <ListRow
          title={t('settings.contactPictures')}
          leading={<CircleUserRound size={22} color={colors.primary} />}
          trailing={<Toggle value={contactPictures} onValueChange={setContactPictures} accessibilityLabel={t('settings.contactPictures')} />}
        />
      </FormSection>
    </SettingsPage>
  );
}
