import { useEffect, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { useTheme } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Bell, Check, FileMusic, FolderOpen, Music, VolumeX } from 'lucide-react-native';

import { NotificationSound as NotificationSoundNative } from '../../../../modules/notification-sound';
import {
  cleanupUnusedNotificationSounds,
  pickCustomNotificationSound,
  pickSystemNotificationSound,
  playNotificationSoundPreview,
  stopNotificationSoundPreview,
  type NotificationSound,
} from '@/services/notificationSound';
import { IconTile, Item, List, Sheet } from '@/ui/components';
import { haptic } from '@/utils/haptics';

interface NotificationSoundSheetProps {
  visible: boolean;
  sound: NotificationSound;
  onChange: (sound: NotificationSound) => void;
  onClose: () => void;
}

export function NotificationSoundSheet({ visible, sound, onChange, onClose }: NotificationSoundSheetProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) stopNotificationSoundPreview();
    return () => stopNotificationSoundPreview();
  }, [visible]);

  const close = () => {
    stopNotificationSoundPreview();
    onClose();
  };

  const choosePreset = (next: NotificationSound) => {
    haptic();
    stopNotificationSoundPreview();
    void cleanupUnusedNotificationSounds(null);
    onChange(next);
    onClose();
  };

  const chooseSystemSound = async () => {
    if (busy) return;
    setBusy(true);
    stopNotificationSoundPreview();
    try {
      const picked = await pickSystemNotificationSound(t('settings.notificationSound'), sound);
      if (picked) {
        haptic();
        onChange(picked);
        onClose();
      }
    } catch {
      Alert.alert(t('settings.notificationSound'), t('settings.notificationSoundInvalid'));
    } finally {
      setBusy(false);
    }
  };

  const chooseAudioFile = async () => {
    if (busy) return;
    setBusy(true);
    stopNotificationSoundPreview();
    try {
      const picked = await pickCustomNotificationSound();
      if (picked) {
        haptic();
        onChange(picked);
        onClose();
      }
    } catch {
      Alert.alert(t('settings.notificationSound'), t('settings.notificationSoundInvalid'));
    } finally {
      setBusy(false);
    }
  };

  const canPickSystemSound = Platform.OS === 'android' && Boolean(NotificationSoundNative?.pickSystemSoundAsync);

  return (
    <Sheet visible={visible} onClose={close} title={t('settings.notificationSound')}>
      <List>
        <Item
          title={t('settings.notificationSoundDefault')}
          leading={
            <IconTile tint={sound.mode === 'default' ? 'primary' : 'default'}>
              <Bell />
            </IconTile>
          }
          trailing={sound.mode === 'default' ? <Check size={20} color={colors.primary} /> : undefined}
          disabled={busy}
          onPress={() => choosePreset({ mode: 'default' })}
        />
        <Item
          title={t('settings.notificationSoundSilent')}
          leading={
            <IconTile tint={sound.mode === 'silent' ? 'primary' : 'default'}>
              <VolumeX />
            </IconTile>
          }
          trailing={sound.mode === 'silent' ? <Check size={20} color={colors.primary} /> : undefined}
          disabled={busy}
          onPress={() => choosePreset({ mode: 'silent' })}
        />
        {sound.mode === 'custom' ? (
          <Item
            title={sound.name}
            description={t('settings.notificationSoundCustom')}
            leading={
              <IconTile tint="primary">
                <FileMusic />
              </IconTile>
            }
            trailing={<Check size={20} color={colors.primary} />}
            disabled={busy}
            onPress={() => void playNotificationSoundPreview(sound).catch(() => undefined)}
          />
        ) : null}
        {canPickSystemSound ? (
          <Item
            title={t('settings.notificationSoundSystem')}
            leading={
              <IconTile>
                <Music />
              </IconTile>
            }
            disabled={busy}
            onPress={() => void chooseSystemSound()}
          />
        ) : null}
        <Item
          title={t('settings.notificationSoundFile')}
          leading={
            <IconTile>
              <FolderOpen />
            </IconTile>
          }
          disabled={busy}
          onPress={() => void chooseAudioFile()}
        />
      </List>
    </Sheet>
  );
}
