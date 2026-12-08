import { requireOptionalNativeModule } from 'expo';

export type PickedSystemSoundResult =
  | { canceled: true }
  | { canceled: false; mode: 'default' | 'silent' }
  | { canceled: false; mode: 'custom'; uri: string; title: string };

export type ImportedSoundResult = {
  uri: string;
  filename: string;
};

type NotificationSoundNativeModule = {
  pickSystemSoundAsync?(title: string, existingUri: string | null): Promise<PickedSystemSoundResult>;
  importSoundFileAsync(sourceUri: string, filename: string): Promise<ImportedSoundResult>;
  ensureChannel?(channelId: string, channelName: string, soundUri: string | null): void;
  cleanupChannels?(keepChannelId: string | null): void;
  ensureSavedSoundAsync?(filename: string): Promise<boolean>;
  cleanupSoundsAsync(keepFilename: string | null): Promise<void>;
  playPreviewAsync(uriOrFilename: string | null): Promise<void>;
  stopPreview(): void;
};

export const NotificationSound = requireOptionalNativeModule<NotificationSoundNativeModule>('NotificationSound');
