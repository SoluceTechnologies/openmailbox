require('react-native-gesture-handler/jestSetup');
require('@shopify/flash-list/jestSetup');

const { notifyManager } = require('@tanstack/react-query');
const { act } = require('@testing-library/react-native');

notifyManager.setNotifyFunction((notify) => act(notify));

jest.mock('@/core/mailCore', () => {
  const core = {
    addAccount: jest.fn(),
    addOauthAccount: jest.fn(),
    beginAccountSignIn: jest.fn(),
    beginServerSignIn: jest.fn(),
    beginSignIn: jest.fn(),
    body: jest.fn(async () => ({ text: '', hasRemoteContent: false, attachments: [] })),
    discover: jest.fn(),
    listAccounts: jest.fn(async () => []),
    listMailboxes: jest.fn(async () => []),
    listThreads: jest.fn(async () => ({ threads: [] })),
    loadOlder: jest.fn(async () => undefined),
    moveThread: jest.fn(async () => ({ emailIds: [], targetMailboxId: undefined })),
    moveEmails: jest.fn(async () => ({ emailIds: [], targetMailboxId: undefined })),
    moveMessages: jest.fn(async () => []),
    moveUnifiedThread: jest.fn(async () => []),
    onBackground: jest.fn(),
    onForeground: jest.fn(),
    openMailbox: jest.fn(async () => undefined),
    probeOauth: jest.fn(async () => undefined),
    reauthorize: jest.fn(async () => undefined),
    trustCertificate: jest.fn(async () => undefined),
    removeAccount: jest.fn(async () => undefined),
    renameAccount: jest.fn(async () => undefined),
    saveAttachment: jest.fn(),
    readableImage: jest.fn(async () => undefined),
    readMessageFile: jest.fn(),
    saveAttachmentFromFile: jest.fn(),
    saveSource: jest.fn(),
    search: jest.fn(async () => []),
    suggestAddresses: jest.fn(async () => []),
    send: jest.fn(async () => undefined),
    saveDraft: jest.fn(async () => undefined),
    setAccountColor: jest.fn(async () => undefined),
    setKeywords: jest.fn(async () => undefined),
    setMailboxInUnified: jest.fn(async () => undefined),
    setReminder: jest.fn(async () => undefined),
    snoozeThread: jest.fn(async () => 'email-1'),
    clearThreadReminders: jest.fn(async () => []),
    surfaceDueReminders: jest.fn(async () => []),
    pendingReminders: jest.fn(async () => []),
    threadReminder: jest.fn(async () => ({ remindAt: undefined, reminded: false, snoozed: false })),
    setSenderCategory: jest.fn(async () => undefined),
    setThreadKeywords: jest.fn(async () => undefined),
    setUnifiedThreadKeywords: jest.fn(async () => undefined),
    subscribe: jest.fn(),
    detectLanguage: jest.fn(() => undefined),
    syncNow: jest.fn(),
    checkNewMail: jest.fn(async () => []),
    takeNewMail: jest.fn(async () => []),
    unreadInboxEmailIds: jest.fn(async () => []),
    setBackgroundWatch: jest.fn(),
    unsubscribe: jest.fn(async () => ({ tag: "Done" })),
    threadEmails: jest.fn(async () => []),
    unlockAccount: jest.fn(),
    unlockSmtp: jest.fn(),
    updateServers: jest.fn(async () => undefined),
  };
  return {
    mailCore: () => core,
    attachmentsDirectory: () => '/cache/attachments',
  };
});

jest.mock('expo-web-browser', () => ({
  openAuthSessionAsync: jest.fn(async () => ({ type: 'cancel' })),
}));

jest.mock('expo-secure-store', () => {
  const values = new Map();
  return {
    AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
    setItemAsync: jest.fn(async (key, value) => void values.set(key, value)),
    getItemAsync: jest.fn(async (key) => values.get(key) ?? null),
    deleteItemAsync: jest.fn(async (key) => void values.delete(key)),
  };
});

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  scheduleNotificationAsync: jest.fn(async () => 'notification'),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
  SchedulableTriggerInputTypes: { DATE: 'date' },
  setNotificationChannelAsync: jest.fn(async () => null),
  setNotificationCategoryAsync: jest.fn(async () => null),
  dismissNotificationAsync: jest.fn(async () => undefined),
  getPresentedNotificationsAsync: jest.fn(async () => []),
  registerTaskAsync: jest.fn(async () => undefined),
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
  AndroidImportance: { MIN: 1, HIGH: 4 },
  setBadgeCountAsync: jest.fn(async () => true),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
}));

jest.mock('expo-background-task', () => ({
  registerTaskAsync: jest.fn(async () => undefined),
  unregisterTaskAsync: jest.fn(async () => undefined),
  BackgroundTaskResult: { Success: 1, Failed: 2 },
  BackgroundTaskStatus: { Restricted: 1, Available: 2 },
  getStatusAsync: jest.fn(async () => 2),
}));

jest.mock('./modules/mail-push', () => ({
  MailPush: {
    start: jest.fn(),
    stop: jest.fn(),
    kick: jest.fn(),
    isIgnoringBatteryOptimizations: jest.fn(() => true),
  },
}));

jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn(),
  isTaskRegisteredAsync: jest.fn(async () => false),
}));

jest.mock('expo-contacts/legacy', () => ({
  Fields: { Emails: 'emails', Name: 'name' },
  getPermissionsAsync: jest.fn(async () => ({ granted: false })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: false })),
  getContactsAsync: jest.fn(async () => ({ data: [] })),
  presentContactPickerAsync: jest.fn(async () => null),
  presentFormAsync: jest.fn(async () => undefined),
  ContactTypes: { Person: 'person', Company: 'company' },
}));

jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn, ...args) => fn(...args),
}));

jest.mock('react-native-reanimated', () => {
  const { View, ScrollView, FlatList } = require('react-native');
  return {
    __esModule: true,
    default: { View, ScrollView, FlatList, createAnimatedComponent: (component) => component },
    View,
    ScrollView,
    createAnimatedComponent: (component) => component,
    useSharedValue: (value) => ({ value }),
    useAnimatedStyle: () => ({}),
    useAnimatedRef: () => ({ current: null }),
    measure: () => null,
    useAnimatedKeyboard: () => ({ height: { value: 0 }, state: { value: 0 } }),
    useAnimatedScrollHandler: (handler) => handler,
    useAnimatedReaction: () => undefined,
    useEvent: () => null,
    useFrameCallback: () => ({ setActive: () => undefined, isActive: false, callbackId: -1 }),
    scrollTo: () => undefined,
    useDerivedValue: (compute) => ({ value: compute() }),
    interpolate: (value) => value,
    withTiming: (value, _config, callback) => {
      callback?.(true);
      return value;
    },
    withSpring: (value) => value,
    withRepeat: (value) => value,
    withSequence: (...values) => values.at(-1),
    withDelay: (_delay, value) => value,
    cancelAnimation: () => undefined,
    Easing: { out: (easing) => easing, quad: (progress) => progress },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
    LinearTransition: {},
    runOnJS: (fn) => (...args) => fn(...args),
  };
});

jest.mock('react-native-enriched-html', () => {
  const React = require('react');
  const { View } = require('react-native');
  const methods = ['focus', 'blur', 'setValue', 'setSelection', 'toggleBold', 'toggleItalic', 'toggleUnderline', 'toggleStrikeThrough', 'toggleUnorderedList', 'toggleOrderedList', 'setStyle', 'setLink', 'removeLink'];
  const enriched = Object.fromEntries(methods.map((name) => [name, jest.fn()]));
  enriched.getHTML = jest.fn(async () => '<html></html>');
  return {
    __esModule: true,
    enriched,
    EnrichedTextInput: React.forwardRef(function EnrichedTextInput(props, reference) {
      React.useImperativeHandle(reference, () => enriched);
      return React.createElement(View, props);
    }),
  };
});

jest.mock('react-native-webview', () => {
  const React = require('react');
  const { View } = require('react-native');
  const injectJavaScript = jest.fn();
  return {
    __esModule: true,
    injectJavaScript,
    default: React.forwardRef(function WebView(props, reference) {
      React.useImperativeHandle(reference, () => ({ injectJavaScript }));
      return React.createElement(View, { testID: 'web-view', ...props });
    }),
  };
});

jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => {
  const React = require('react');
  const { View } = require('react-native');
  const translation = { value: 0 };
  const swipeableMethods = { close: jest.fn(), reset: jest.fn(), openLeft: jest.fn(), openRight: jest.fn() };
  return {
    __esModule: true,
    SwipeDirection: { LEFT: 'left', RIGHT: 'right' },
    swipeableMethods,
    default: React.forwardRef(function Swipeable({ children, renderLeftActions, renderRightActions }, reference) {
      React.useImperativeHandle(reference, () => swipeableMethods);
      return React.createElement(View, null, renderLeftActions?.(translation, translation), children, renderRightActions?.(translation, translation));
    }),
  };
});

// iOS chrome (native headers, toolbars, menus) needs a navigator; the tests cover the shared UI.
jest.mock('@/ui/nativeChrome', () => ({ NATIVE_CHROME: false, LIQUID_GLASS: false, translucentHeader: () => ({}) }));
jest.mock('@expo/ui/swift-ui', () => ({}));

afterAll(() => {
  require('@/core/queryClient').queryClient.clear();
});

jest.mock('expo-calendar/legacy', () => ({
  EntityTypes: { EVENT: 'event' },
  Frequency: { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' },
  requestCalendarPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  getDefaultCalendarAsync: jest.fn(async () => ({ id: 'default', allowsModifications: true })),
  getCalendarsAsync: jest.fn(async () => []),
  getEventAsync: jest.fn(async (id) => ({ id })),
  createEventAsync: jest.fn(async () => 'event-1'),
  updateEventAsync: jest.fn(async () => undefined),
  deleteEventAsync: jest.fn(async () => undefined),
}));
