import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import type { TFunction } from 'i18next';

import { NotificationSound as NotificationSoundNative } from '../../modules/notification-sound';

export type NotificationSound =
  | { mode: 'default' }
  | { mode: 'silent' }
  | { mode: 'custom'; uri: string; name: string; channelId?: string };

export const DEFAULT_NOTIFICATION_SOUND: NotificationSound = { mode: 'default' };
export const CUSTOM_CHANNEL_PREFIX = 'new-mail-custom-';

export function newCustomChannelId(): string {
  return `${CUSTOM_CHANNEL_PREFIX}${Date.now()}`;
}

export function displaySoundName(filename: string): string {
  const stripped = filename.replace(/\.[^/.]+$/, '').trim();
  return stripped || filename;
}

export function notificationSoundLabel(sound: NotificationSound, t: TFunction): string {
  if (sound.mode === 'silent') return t('settings.notificationSoundSilent');
  if (sound.mode === 'custom') return sound.name;
  return t('settings.notificationSoundDefault');
}

export async function cleanupUnusedNotificationSounds(keepFilename: string | null): Promise<void> {
  await NotificationSoundNative?.cleanupSoundsAsync(keepFilename).catch(() => undefined);
}

export async function pickSystemNotificationSound(title: string, current: NotificationSound): Promise<NotificationSound | null> {
  if (!NotificationSoundNative?.pickSystemSoundAsync) return null;
  const existing = current.mode === 'custom' ? current.uri : current.mode;
  const result = await NotificationSoundNative.pickSystemSoundAsync(title, existing);
  if (result.canceled) return null;
  await cleanupUnusedNotificationSounds(null);
  if (result.mode === 'default') return { mode: 'default' };
  if (result.mode === 'silent') return { mode: 'silent' };
  return {
    mode: 'custom',
    uri: result.uri,
    name: result.title,
    channelId: newCustomChannelId(),
  };
}

export async function pickCustomNotificationSound(): Promise<NotificationSound | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
  if (result.canceled || !result.assets?.[0]) return null;
  if (!NotificationSoundNative) {
    throw new Error('NotificationSound native module is unavailable');
  }
  const asset = result.assets[0];
  const imported = await NotificationSoundNative.importSoundFileAsync(asset.uri, asset.name);
  return {
    mode: 'custom',
    uri: imported.uri,
    name: displaySoundName(asset.name),
    ...(Platform.OS === 'android' ? { channelId: newCustomChannelId() } : {}),
  };
}

export async function ensureCustomNotificationSound(sound: NotificationSound, channelName: string): Promise<void> {
  if (Platform.OS === 'ios') {
    if (sound.mode === 'custom') {
      await NotificationSoundNative?.ensureSavedSoundAsync?.(sound.uri);
    }
    return;
  }
  if (Platform.OS !== 'android') return;
  if (sound.mode === 'custom' && sound.channelId) {
    NotificationSoundNative?.ensureChannel?.(sound.channelId, channelName, sound.uri);
  } else {
    NotificationSoundNative?.cleanupChannels?.(null);
  }
}

export async function playNotificationSoundPreview(sound: NotificationSound): Promise<void> {
  if (!NotificationSoundNative) return;
  if (sound.mode === 'silent') {
    NotificationSoundNative.stopPreview();
    return;
  }
  if (sound.mode === 'default') {
    if (Platform.OS === 'android') await NotificationSoundNative.playPreviewAsync('default');
    else NotificationSoundNative.stopPreview();
    return;
  }
  await NotificationSoundNative.playPreviewAsync(sound.uri);
}

export function stopNotificationSoundPreview(): void {
  NotificationSoundNative?.stopPreview();
}
