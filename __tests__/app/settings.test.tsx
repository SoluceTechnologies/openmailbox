import { Alert, AppState, Linking, Platform } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import * as BackgroundTask from 'expo-background-task';
import * as DocumentPicker from 'expo-document-picker';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Notifications from 'expo-notifications';
import { Category, Security } from '@openmailbox/mail-core';

import AccessibilitySettingsScreen from '../../app/settings/accessibility';
import AccountsSettingsScreen from '../../app/settings/accounts';
import SettingsScreen from '../../app/settings/index';
import NotificationSettingsScreen from '../../app/settings/notifications';
import AccountNotificationsScreen from '../../app/settings/notifications/[id]';
import { MailPush } from '../../modules/mail-push';
import { NotificationSound } from '../../modules/notification-sound';
import ReadingSettingsScreen from '../../app/settings/reading';
import { queryClient, queryKeys } from '@/core/queryClient';
import { useSettingsStore } from '@/stores/settingsStore';
import { useSyncStore } from '@/stores/syncStore';
import i18n from '@/utils/i18n';

import { makeAccount } from '../helpers/fixtures';
import { renderWithProviders } from '../helpers/render';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-intent-launcher', () => ({
  ActivityAction: { IGNORE_BATTERY_OPTIMIZATION_SETTINGS: 'android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS' },
  startActivityAsync: jest.fn(async () => ({ resultCode: 0 })),
}));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useRouter: () => mockRouter, useLocalSearchParams: () => ({ id: 'account-1' }), router: { back: () => mockRouter.back(), replace: (href: string) => mockRouter.replace(href), canGoBack: () => true } }));

describe('settings', () => {
  beforeAll(() => i18n.changeLanguage('en'));

  beforeEach(() => {
    jest.clearAllMocks();
    useSettingsStore.setState({ language: 'en', loadRemoteImages: false, contactPictures: true, sentFromFooter: true, accountNames: { 'account-1': 'Work' }, accountOrder: [], defaultAccountId: null });
    useSyncStore.setState({ statuses: {}, authRequired: {} });
    queryClient.setQueryData(queryKeys.accounts, [
      makeAccount({ imap: { host: 'imap.gmail.com', port: 993, security: Security.Tls } }),
      makeAccount({ id: 'account-2', email: 'bob@example.com', displayName: 'bob@example.com' }),
    ]);
  });

  it('opens a page for each category', () => {
    renderWithProviders(<SettingsScreen />);
    fireEvent.press(screen.getByRole('button', { name: 'Accounts' }));
    fireEvent.press(screen.getByRole('button', { name: 'Notifications' }));
    fireEvent.press(screen.getByRole('button', { name: 'Reading' }));
    expect(mockRouter.push.mock.calls).toEqual([['/settings/accounts'], ['/settings/notifications'], ['/settings/reading']]);
    expect(screen.getByRole('button', { name: 'Accounts' })).toHaveTextContent(/2/);
  });

  it('opens the accessibility page', () => {
    renderWithProviders(<SettingsScreen />);
    fireEvent.press(screen.getByRole('button', { name: 'Accessibility' }));
    expect(mockRouter.push).toHaveBeenCalledWith('/settings/accessibility');
  });

  it('vibrates on taps until switched off', () => {
    useSettingsStore.setState({ hapticsEnabled: true });
    renderWithProviders(<AccessibilitySettingsScreen />);
    const toggle = screen.getByRole('switch', { name: 'Haptic Feedback' });
    expect(toggle).toBeChecked();
    fireEvent(toggle, 'valueChange', false);
    expect(useSettingsStore.getState().hapticsEnabled).toBe(false);
    expect(screen.getByText('Vibrate on taps and interactions.')).toBeOnTheScreen();
  });

  it('lists accounts by name with their provider, without repeating an address used as the name', () => {
    renderWithProviders(<AccountsSettingsScreen />);
    expect(screen.getByLabelText('Work')).toBeOnTheScreen();
    expect(screen.queryByText('Alice Martin')).toBeNull();
    expect(screen.getByText('Google · alice@example.com')).toBeOnTheScreen();
    expect(screen.getByText('example.com')).toBeOnTheScreen();
    expect(screen.getAllByText('bob@example.com')).toHaveLength(1);
  });

  it('moves an account with the accessibility actions, which reorders it everywhere', () => {
    renderWithProviders(<AccountsSettingsScreen />);
    expect(screen.getByText(i18n.t('accounts.reorderHint'))).toBeOnTheScreen();
    const work = screen.getByLabelText('Work');
    expect(work.props.accessibilityActions).toEqual([{ name: 'moveDown', label: 'Move Down' }]);
    fireEvent(work, 'accessibilityAction', { nativeEvent: { actionName: 'moveDown' } });
    expect(useSettingsStore.getState().accountOrder).toEqual(['account-2', 'account-1']);
    expect(screen.getAllByRole('button').map((button) => button.props.accessibilityLabel)).toEqual(['Back', 'bob@example.com', 'Work', 'Add Account', 'Default Account']);
  });

  it('opens an account and the add account flow', () => {
    renderWithProviders(<AccountsSettingsScreen />);
    fireEvent.press(screen.getByLabelText('Work'));
    fireEvent.press(screen.getByRole('button', { name: 'Add Account' }));
    expect(mockRouter.push.mock.calls).toEqual([['/settings/account/account-1'], ['/accounts/add']]);
  });

  it('picks the default account, the first one until another is chosen', () => {
    renderWithProviders(<AccountsSettingsScreen />);
    const picker = screen.getByRole('button', { name: 'Default Account' });
    expect(picker).toHaveTextContent(/Work/);
    expect(screen.getByText(i18n.t('accounts.defaultAccountHint'))).toBeOnTheScreen();
    fireEvent.press(picker);
    fireEvent.press(screen.getAllByText('bob@example.com').at(-1)!);
    expect(useSettingsStore.getState().defaultAccountId).toBe('account-2');
    expect(screen.getByRole('button', { name: 'Default Account' })).toHaveTextContent(/bob@example\.com/);
  });

  it('hides the default account picker with a single account', () => {
    queryClient.setQueryData(queryKeys.accounts, [makeAccount()]);
    renderWithProviders(<AccountsSettingsScreen />);
    expect(screen.queryByRole('button', { name: 'Default Account' })).toBeNull();
  });

  it('adds Sent from Open Mailbox until switched off', () => {
    renderWithProviders(<AccountsSettingsScreen />);
    const toggle = screen.getByRole('switch', { name: 'Sent from Open Mailbox' });
    expect(toggle).toBeChecked();
    fireEvent(toggle, 'valueChange', false);
    expect(useSettingsStore.getState().sentFromFooter).toBe(false);
  });

  it('blocks remote images until switched on', () => {
    renderWithProviders(<ReadingSettingsScreen />);
    const toggle = screen.getByRole('switch', { name: i18n.t('settings.loadRemoteImages') });
    expect(toggle).not.toBeChecked();
    fireEvent(toggle, 'valueChange', true);
    expect(useSettingsStore.getState().loadRemoteImages).toBe(true);
  });

  it('toggles same text size setting on and off', () => {
    useSettingsStore.setState({ sameTextSize: false });
    renderWithProviders(<ReadingSettingsScreen />);
    const toggle = screen.getByRole('switch', { name: i18n.t('settings.sameTextSize') });
    expect(toggle).not.toBeChecked();
    fireEvent(toggle, 'valueChange', true);
    expect(useSettingsStore.getState().sameTextSize).toBe(true);
    expect(screen.getByText(i18n.t('settings.sameTextSizeHint'))).toBeOnTheScreen();
  });

  it('sorts the inbox into categories until switched off', () => {
    useSettingsStore.setState({ categoriesEnabled: true });
    renderWithProviders(<ReadingSettingsScreen />);
    const toggle = screen.getByRole('switch', { name: 'Inbox Categories' });
    expect(toggle).toBeChecked();
    fireEvent(toggle, 'valueChange', false);
    expect(useSettingsStore.getState().categoriesEnabled).toBe(false);
    expect(screen.getByText('Sort the inbox into Primary, Transactions, Updates and Promotions.')).toBeOnTheScreen();
  });

  it('lets each swipe direction run a chosen action', async () => {
    useSettingsStore.setState({ swipeLeft: 'archive', swipeRight: 'read' });
    renderWithProviders(<ReadingSettingsScreen />);
    expect(screen.getByText('Archive')).toBeOnTheScreen();
    expect(screen.getByText('Read / Unread')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Swipe Left' }));
    fireEvent.press(await screen.findByText('Delete'));
    expect(useSettingsStore.getState().swipeLeft).toBe('delete');
    fireEvent.press(screen.getByRole('button', { name: 'Swipe Right' }));
    fireEvent.press(await screen.findByText('None'));
    expect(useSettingsStore.getState().swipeRight).toBe('none');
  });

  it('shows contact pictures until switched off', () => {
    renderWithProviders(<ReadingSettingsScreen />);
    const toggle = screen.getByRole('switch', { name: 'Contact Pictures' });
    expect(toggle).toBeChecked();
    fireEvent(toggle, 'valueChange', false);
    expect(useSettingsStore.getState().contactPictures).toBe(false);
    expect(screen.getByText('Pictures come from Gravatar, or from the logo or the website of the sender’s company, which can tell that you are in touch.')).toBeOnTheScreen();
  });

  it('shows the current language next to Appearance', () => {
    useSettingsStore.setState({ language: 'nl' });
    renderWithProviders(<SettingsScreen />);
    expect(screen.getByText('Nederlands')).toBeOnTheScreen();
  });

  describe('notifications', () => {
    beforeEach(() =>
      useSettingsStore.setState({
        notificationsEnabled: true,
        notificationSound: { mode: 'default' },
        silencedAccountIds: [],
        notificationCategories: {},
        categoriesEnabled: true,
      }),
    );

    afterEach(() => jest.restoreAllMocks());

    it('lists every account, even a single one, with what it notifies, and opens its page', () => {
      queryClient.setQueryData(queryKeys.accounts, [makeAccount()]);
      useSettingsStore.setState({ notificationCategories: { 'account-1': [Category.Primary] } });
      renderWithProviders(<NotificationSettingsScreen />);
      const work = screen.getByRole('button', { name: 'Work' });
      expect(work).toHaveTextContent(new RegExp(i18n.t('categories.primary')));
      fireEvent.press(work);
      expect(mockRouter.push).toHaveBeenCalledWith('/settings/notifications/account-1');
    });

    it('shows an account that notifies no category as off', () => {
      useSettingsStore.setState({ notificationCategories: { 'account-1': [] } });
      renderWithProviders(<NotificationSettingsScreen />);
      expect(screen.getByRole('button', { name: 'Work' })).toHaveTextContent(new RegExp(i18n.t('settings.notificationsOff')));
    });

    it('drops the battery row once the user allowed background running and came back', () => {
      jest.replaceProperty(Platform, 'OS', 'android');
      const isIgnoring = MailPush!.isIgnoringBatteryOptimizations as jest.Mock;
      isIgnoring.mockReturnValue(false);
      useSettingsStore.setState({ pushEnabled: true });
      const listen = jest.spyOn(AppState, 'addEventListener');
      renderWithProviders(<NotificationSettingsScreen />);
      expect(screen.getByRole('button', { name: i18n.t('settings.batteryOptimisation') })).toBeOnTheScreen();
      isIgnoring.mockReturnValue(true);
      const changes = listen.mock.calls.filter(([type]) => type === 'change').map(([, handler]) => handler);
      act(() => changes.forEach((handler) => handler('active')));
      expect(screen.queryByRole('button', { name: i18n.t('settings.batteryOptimisation') })).toBeNull();
      isIgnoring.mockReturnValue(true);
    });

    it('hides the accounts once new mail notifications are off', () => {
      renderWithProviders(<NotificationSettingsScreen />);
      fireEvent(screen.getByRole('switch', { name: i18n.t('settings.notifyNewMail') }), 'valueChange', false);
      expect(useSettingsStore.getState().notificationsEnabled).toBe(false);
      expect(screen.queryByRole('button', { name: 'Work' })).toBeNull();
    });

    it('turns one account off and picks the categories it notifies', () => {
      renderWithProviders(<AccountNotificationsScreen />);
      fireEvent(screen.getByRole('switch', { name: i18n.t('categories.promotions') }), 'valueChange', true);
      expect(useSettingsStore.getState().notificationCategories['account-1']).toEqual([Category.Primary, Category.Transactions, Category.Promotions]);
      fireEvent(screen.getByRole('switch', { name: i18n.t('settings.notifyThisAccount') }), 'valueChange', false);
      expect(useSettingsStore.getState().silencedAccountIds).toEqual(['account-1']);
      expect(screen.queryByRole('switch', { name: i18n.t('categories.promotions') })).toBeNull();
    });

    it('offers no category choice while categories are off', () => {
      useSettingsStore.setState({ categoriesEnabled: false });
      renderWithProviders(<AccountNotificationsScreen />);
      expect(screen.getByRole('switch', { name: i18n.t('settings.notifyThisAccount') })).toBeOnTheScreen();
      expect(screen.queryByRole('switch', { name: i18n.t('categories.primary') })).toBeNull();
    });

    it('warns on iPhone when background refresh is off and opens the system settings', async () => {
      (BackgroundTask.getStatusAsync as jest.Mock).mockResolvedValueOnce(BackgroundTask.BackgroundTaskStatus.Restricted);
      const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
      renderWithProviders(<NotificationSettingsScreen />);
      fireEvent.press(await screen.findByRole('button', { name: i18n.t('settings.backgroundRefreshOff') }));
      expect(openSettings).toHaveBeenCalled();
    });

    it('lets the user change the background check frequency', async () => {
      renderWithProviders(<NotificationSettingsScreen />);
      const intervalRow = screen.getByRole('button', { name: i18n.t('settings.backgroundCheckInterval') });
      expect(intervalRow).toHaveTextContent(new RegExp(i18n.t('settings.backgroundCheckIntervals.15')));
      fireEvent.press(intervalRow);
      fireEvent.press(await screen.findByRole('button', { name: i18n.t('settings.backgroundCheckIntervals.5') }));
      expect(useSettingsStore.getState().backgroundCheckInterval).toBe(5);
    });

    it('shows no background refresh warning while iOS allows it', async () => {
      renderWithProviders(<NotificationSettingsScreen />);
      await waitFor(() => expect(BackgroundTask.getStatusAsync).toHaveBeenCalled());
      expect(screen.queryByRole('button', { name: i18n.t('settings.backgroundRefreshOff') })).toBeNull();
    });

    it('turns instant delivery off on Android and opens the battery settings while Android may stop it', () => {
      jest.replaceProperty(Platform, 'OS', 'android');
      (MailPush!.isIgnoringBatteryOptimizations as jest.Mock).mockReturnValueOnce(false);
      useSettingsStore.setState({ pushEnabled: true });
      renderWithProviders(<NotificationSettingsScreen />);
      fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.batteryOptimisation') }));
      expect(IntentLauncher.startActivityAsync).toHaveBeenCalledWith(IntentLauncher.ActivityAction.IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
      fireEvent(screen.getByLabelText(i18n.t('settings.instantDelivery')), 'valueChange', false);
      expect(useSettingsStore.getState().pushEnabled).toBe(false);
      expect(screen.queryByRole('button', { name: i18n.t('settings.batteryOptimisation') })).toBeNull();
    });

    it('offers no instant delivery on iPhone', () => {
      renderWithProviders(<NotificationSettingsScreen />);
      expect(screen.queryByRole('switch', { name: i18n.t('settings.instantDelivery') })).toBeNull();
      expect(screen.queryByRole('button', { name: i18n.t('settings.batteryOptimisation') })).toBeNull();
    });

    it('explains how to allow notifications when the system refuses them', async () => {
      useSettingsStore.setState({ notificationsEnabled: false });
      (Notifications.requestPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: false });
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      renderWithProviders(<NotificationSettingsScreen />);
      await act(async () => fireEvent(screen.getByRole('switch', { name: i18n.t('settings.notifyNewMail') }), 'valueChange', true));
      expect(alert).toHaveBeenCalledWith(i18n.t('settings.notifications'), i18n.t('settings.notificationsDenied'), expect.any(Array));
      expect(useSettingsStore.getState().notificationsEnabled).toBe(false);
    });

    it('lets the user switch notification sound to silent and back to default', () => {
      renderWithProviders(<NotificationSettingsScreen />);
      const soundRow = screen.getByRole('button', { name: i18n.t('settings.notificationSound') });
      expect(soundRow).toHaveTextContent(new RegExp(i18n.t('settings.notificationSoundDefault')));
      fireEvent.press(soundRow);
      fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.notificationSoundSilent') }));
      expect(useSettingsStore.getState().notificationSound).toEqual({ mode: 'silent' });
      expect(screen.getByRole('button', { name: i18n.t('settings.notificationSound') })).toHaveTextContent(
        new RegExp(i18n.t('settings.notificationSoundSilent')),
      );
      fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.notificationSound') }));
      fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.notificationSoundDefault') }));
      expect(useSettingsStore.getState().notificationSound).toEqual({ mode: 'default' });
    });

    it('lets Android users pick a system notification sound', async () => {
      jest.replaceProperty(Platform, 'OS', 'android');
      (NotificationSound!.pickSystemSoundAsync as jest.Mock).mockResolvedValueOnce({
        canceled: false,
        mode: 'custom',
        uri: 'content://media/internal/audio/media/10',
        title: 'Chime',
      });
      renderWithProviders(<NotificationSettingsScreen />);
      fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.notificationSound') }));
      await act(async () => fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.notificationSoundSystem') })));
      expect(useSettingsStore.getState().notificationSound).toEqual({
        mode: 'custom',
        uri: 'content://media/internal/audio/media/10',
        name: 'Chime',
        channelId: expect.stringMatching(/^new-mail-custom-\d+$/),
      });
      expect(screen.getByRole('button', { name: i18n.t('settings.notificationSound') })).toHaveTextContent(/Chime/);
    });

    it('lets users import a custom audio file and shows an alert if invalid', async () => {
      (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
        canceled: false,
        assets: [{ uri: 'file:///tmp/tone.wav', name: 'Soft Ping.wav', mimeType: 'audio/wav', size: 4_000 }],
      });
      (NotificationSound!.importSoundFileAsync as jest.Mock).mockResolvedValueOnce({
        uri: 'custom-1.caf',
        filename: 'custom-1.caf',
      });
      renderWithProviders(<NotificationSettingsScreen />);
      fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.notificationSound') }));
      expect(screen.queryByRole('button', { name: i18n.t('settings.notificationSoundSystem') })).toBeNull();
      await act(async () => fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.notificationSoundFile') })));
      expect(useSettingsStore.getState().notificationSound).toEqual({
        mode: 'custom',
        uri: 'custom-1.caf',
        name: 'Soft Ping',
      });

      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
        canceled: false,
        assets: [{ uri: 'file:///tmp/bad.mp3', name: 'bad.mp3', mimeType: 'audio/mpeg', size: 100 }],
      });
      (NotificationSound!.importSoundFileAsync as jest.Mock).mockRejectedValueOnce(new Error('Invalid audio'));
      fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.notificationSound') }));
      await act(async () => fireEvent.press(screen.getByRole('button', { name: i18n.t('settings.notificationSoundFile') })));
      expect(alert).toHaveBeenCalledWith(i18n.t('settings.notificationSound'), i18n.t('settings.notificationSoundInvalid'));
    });
  });
});
