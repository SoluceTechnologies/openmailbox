import { Platform } from 'react-native';
import * as BackgroundTask from 'expo-background-task';
import * as Notifications from 'expo-notifications';

import { MailPush } from '../../modules/mail-push';
import { syncPush } from '@/services/push';
import { useSettingsStore } from '@/stores/settingsStore';
import i18n from '@/utils/i18n';

import { core } from '../helpers/fixtures';

const push = MailPush as jest.Mocked<NonNullable<typeof MailPush>>;

describe('instant delivery', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, 'OS', 'android');
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
  });

  afterEach(() => jest.restoreAllMocks());

  it('keeps the push service running and stops the periodic check on Android', async () => {
    await syncPush(true);
    expect(push.start).toHaveBeenCalledWith(
      i18n.t('notifications.pushTitle'),
      i18n.t('notifications.pushText'),
      i18n.t('notifications.channelPush'),
      i18n.t('notifications.pushStopped'),
    );
    expect(core.setBackgroundWatch).toHaveBeenCalledWith(true);
    expect(BackgroundTask.unregisterTaskAsync).toHaveBeenCalledWith('openmailbox-new-mail');
  });

  it('stops the push service once it is not wanted and schedules check at configured interval', async () => {
    useSettingsStore.setState({ backgroundCheckInterval: 5 });
    await syncPush(false);
    expect(push.stop).toHaveBeenCalled();
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledWith('openmailbox-new-mail', { minimumInterval: 5 });
  });

  it('writes the service notification in the app language', async () => {
    await i18n.changeLanguage('fr');
    await syncPush(true);
    expect(push.start).toHaveBeenCalledWith(
      expect.any(String),
      i18n.t('notifications.pushText'),
      expect.any(String),
      i18n.t('notifications.pushStopped'),
    );
    expect(i18n.t('notifications.pushText')).not.toBe(i18n.t('notifications.pushText', { lng: 'en' }));
    await i18n.changeLanguage('en');
  });

  it('never starts a push service on iOS', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    await syncPush(true);
    expect(push.start).not.toHaveBeenCalled();
    expect(core.setBackgroundWatch).not.toHaveBeenCalled();
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalled();
  });
});
