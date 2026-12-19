import type { ReactElement } from 'react';
import { Platform } from 'react-native';

import {
  canHandOffTranslation,
  handOffTranslation,
  languageName,
  TranslationHost,
  translationAvailability,
} from '../../modules/mail-translate';

type MailTranslateWrapper = typeof import('../../modules/mail-translate');

const hostProps = {
  source: 'da',
  target: 'en',
  texts: ['Hej', 'Tak'],
  onTranslated: jest.fn(),
  onPrepared: jest.fn(),
  onFailed: jest.fn(),
};

const nativeModule = {
  translationAvailability: jest.fn(async () => 'downloadable'),
  languageName: jest.fn(() => 'Danish'),
  canHandOffTranslation: jest.fn(() => true),
  handOffTranslation: jest.fn(() => true),
};

const NativeTranslationHostView = () => null;
const requireNativeView = jest.fn(() => NativeTranslationHostView);

function loadWithNativeModule(platform: 'ios' | 'android'): MailTranslateWrapper {
  jest.replaceProperty(Platform, 'OS', platform);
  let wrapper: MailTranslateWrapper | undefined;
  jest.isolateModules(() => {
    jest.doMock('expo', () => ({
      requireOptionalNativeModule: (name: string) => (name === 'MailTranslate' ? nativeModule : null),
      requireNativeView,
    }));
    wrapper = require('../../modules/mail-translate') as MailTranslateWrapper;
  });
  return wrapper!;
}

describe('mail-translate without its native module', () => {
  it('reports every translation as unsupported', async () => {
    await expect(translationAvailability('da', 'en')).resolves.toBe('unsupported');
  });

  it('cannot hand a translation off', () => {
    expect(canHandOffTranslation()).toBe(false);
    expect(handOffTranslation('Hej')).toBe(false);
  });

  it('names a language by its code', () => {
    expect(languageName('da', 'en')).toBe('DA');
  });

  it('renders no translation host', () => {
    expect(TranslationHost(hostProps)).toBeNull();
  });
});

describe('mail-translate with its native module', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it('forwards every call with the same arguments', async () => {
    const wrapper = loadWithNativeModule('ios');

    await expect(wrapper.translationAvailability('da', 'en')).resolves.toBe('downloadable');
    expect(wrapper.languageName('da', 'en')).toBe('Danish');
    expect(wrapper.canHandOffTranslation()).toBe(true);
    expect(wrapper.handOffTranslation('Hej')).toBe(true);

    expect(nativeModule.translationAvailability).toHaveBeenCalledWith('da', 'en');
    expect(nativeModule.languageName).toHaveBeenCalledWith('da', 'en');
    expect(nativeModule.canHandOffTranslation).toHaveBeenCalledWith();
    expect(nativeModule.handOffTranslation).toHaveBeenCalledWith('Hej');
  });

  it('asks once per launch whether an app can take a translation', () => {
    const wrapper = loadWithNativeModule('android');

    expect(wrapper.canHandOffTranslation()).toBe(true);
    expect(wrapper.canHandOffTranslation()).toBe(true);

    expect(nativeModule.canHandOffTranslation).toHaveBeenCalledTimes(1);
  });

  it('does not load the native view on import', () => {
    loadWithNativeModule('ios');
    expect(requireNativeView).not.toHaveBeenCalled();
  });

  it('mounts the native host on iOS and reports its events as plain values', () => {
    const wrapper = loadWithNativeModule('ios');
    const element = wrapper.TranslationHost(hostProps) as ReactElement<Record<string, any>>;

    expect(requireNativeView).toHaveBeenCalledWith('MailTranslate', 'TranslationHostView');
    expect(element.type).toBe(NativeTranslationHostView);
    expect(element.props).toMatchObject({ source: 'da', target: 'en', texts: ['Hej', 'Tak'] });

    element.props.onTranslated({ nativeEvent: { texts: ['Hi', 'Thanks'] } });
    element.props.onPrepared({ nativeEvent: {} });
    element.props.onFailed({ nativeEvent: { reason: 'declined' } });
    expect(hostProps.onPrepared).toHaveBeenCalledTimes(1);
    expect(hostProps.onTranslated).toHaveBeenCalledWith(['Hi', 'Thanks']);
    expect(hostProps.onFailed).toHaveBeenCalledWith('declined');
  });

  it('renders no translation host on Android', () => {
    const wrapper = loadWithNativeModule('android');
    expect(wrapper.TranslationHost(hostProps)).toBeNull();
    expect(requireNativeView).not.toHaveBeenCalled();
  });
});
