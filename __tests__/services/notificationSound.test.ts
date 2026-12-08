import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';

import { NotificationSound as NotificationSoundNative } from '../../modules/notification-sound';
import {
  displaySoundName,
  notificationSoundLabel,
  pickCustomNotificationSound,
  pickSystemNotificationSound,
} from '@/services/notificationSound';
import i18n from '@/utils/i18n';

jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));

const native = NotificationSoundNative as jest.Mocked<NonNullable<typeof NotificationSoundNative>>;

describe('notificationSound service', () => {
  beforeAll(() => i18n.changeLanguage('en'));
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it('formats labels for default, silent, and custom sounds', () => {
    expect(notificationSoundLabel({ mode: 'default' }, i18n.t.bind(i18n))).toBe('Default');
    expect(notificationSoundLabel({ mode: 'silent' }, i18n.t.bind(i18n))).toBe('Silent');
    expect(notificationSoundLabel({ mode: 'custom', uri: 'x', name: 'Chime' }, i18n.t.bind(i18n))).toBe('Chime');
    expect(displaySoundName('my.bell.mp3')).toBe('my.bell');
  });

  it('picks a system sound on Android and maps default, silent, and custom choices', async () => {
    native.pickSystemSoundAsync!.mockResolvedValueOnce({ canceled: true });
    expect(await pickSystemNotificationSound('Sound', { mode: 'default' })).toBeNull();

    native.pickSystemSoundAsync!.mockResolvedValueOnce({ canceled: false, mode: 'silent' });
    expect(await pickSystemNotificationSound('Sound', { mode: 'default' })).toEqual({ mode: 'silent' });
    expect(native.cleanupSoundsAsync).toHaveBeenCalledWith(null);

    native.pickSystemSoundAsync!.mockResolvedValueOnce({ canceled: false, mode: 'default' });
    expect(await pickSystemNotificationSound('Sound', { mode: 'silent' })).toEqual({ mode: 'default' });

    native.pickSystemSoundAsync!.mockResolvedValueOnce({
      canceled: false,
      mode: 'custom',
      uri: 'content://settings/system/notification_sound_1',
      title: 'Pixie Dust',
    });
    const picked = await pickSystemNotificationSound('Sound', { mode: 'default' });
    expect(picked).toEqual({
      mode: 'custom',
      uri: 'content://settings/system/notification_sound_1',
      name: 'Pixie Dust',
      channelId: expect.stringMatching(/^new-mail-custom-\d+$/),
    });
  });

  it('imports a picked audio file on Android with a custom channel ID', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/alert.mp3', name: 'Gentle Bell.mp3', mimeType: 'audio/mpeg', size: 12_000 }],
    });
    native.importSoundFileAsync.mockResolvedValueOnce({
      uri: 'content://com.soluce.openmailbox.notificationsoundprovider/custom-1.mp3',
      filename: 'custom-1.mp3',
    });
    const picked = await pickCustomNotificationSound();
    expect(DocumentPicker.getDocumentAsync).toHaveBeenCalledWith({ type: 'audio/*', copyToCacheDirectory: true });
    expect(native.importSoundFileAsync).toHaveBeenCalledWith('file:///tmp/alert.mp3', 'Gentle Bell.mp3');
    expect(picked).toEqual({
      mode: 'custom',
      uri: 'content://com.soluce.openmailbox.notificationsoundprovider/custom-1.mp3',
      name: 'Gentle Bell',
      channelId: expect.stringMatching(/^new-mail-custom-\d+$/),
    });
  });

  it('imports a picked audio file on iOS without an Android channel ID', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///tmp/chime.wav', name: 'Chime.wav', mimeType: 'audio/wav', size: 8_000 }],
    });
    native.importSoundFileAsync.mockResolvedValueOnce({
      uri: 'custom-1.caf',
      filename: 'custom-1.caf',
    });
    const picked = await pickCustomNotificationSound();
    expect(picked).toEqual({
      mode: 'custom',
      uri: 'custom-1.caf',
      name: 'Chime',
    });
  });

  it('returns null when the audio file picker is cancelled', async () => {
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({ canceled: true, assets: null });
    expect(await pickCustomNotificationSound()).toBeNull();
  });
});
