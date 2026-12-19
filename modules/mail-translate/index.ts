import { createElement, type ComponentType } from 'react';
import { Platform, type ViewStyle } from 'react-native';
import { requireNativeView, requireOptionalNativeModule } from 'expo';

export type TranslationAvailability = 'ready' | 'downloadable' | 'unsupported';

type MailTranslateModule = {
  translationAvailability(source: string, target: string): Promise<TranslationAvailability>;
  languageName(code: string, inLanguage: string): string;
  canHandOffTranslation(): boolean;
  handOffTranslation(text: string): boolean;
};

export type TranslationHostProps = {
  source: string;
  target: string;
  texts: string[];
  onTranslated(texts: string[]): void;
  onPrepared(): void;
  onFailed(reason: string): void;
};

type NativeTranslationHostProps = Pick<TranslationHostProps, 'source' | 'target' | 'texts'> & {
  style: ViewStyle;
  onTranslated(event: { nativeEvent: { texts: string[] } }): void;
  onPrepared(): void;
  onFailed(event: { nativeEvent: { reason: string } }): void;
};

const MailTranslate = requireOptionalNativeModule<MailTranslateModule>('MailTranslate');

const hiddenHostStyle: ViewStyle = { position: 'absolute', width: 0, height: 0 };

let nativeTranslationHost: ComponentType<NativeTranslationHostProps> | null | undefined;
let handOffAvailable: boolean | undefined;

function loadNativeTranslationHost() {
  if (nativeTranslationHost === undefined) {
    nativeTranslationHost =
      Platform.OS === 'ios' && MailTranslate
        ? requireNativeView<NativeTranslationHostProps>('MailTranslate', 'TranslationHostView')
        : null;
  }
  return nativeTranslationHost;
}

export function translationAvailability(source: string, target: string): Promise<TranslationAvailability> {
  return MailTranslate?.translationAvailability(source, target) ?? Promise.resolve('unsupported');
}

export function languageName(code: string, inLanguage: string): string {
  return MailTranslate?.languageName(code, inLanguage) ?? code.toUpperCase();
}

export function canHandOffTranslation(): boolean {
  handOffAvailable ??= MailTranslate?.canHandOffTranslation() ?? false;
  return handOffAvailable;
}

export function handOffTranslation(text: string): boolean {
  return MailTranslate?.handOffTranslation(text) ?? false;
}

export function TranslationHost({ source, target, texts, onTranslated, onPrepared, onFailed }: TranslationHostProps) {
  const NativeTranslationHost = loadNativeTranslationHost();
  if (!NativeTranslationHost) return null;
  return createElement(NativeTranslationHost, {
    source,
    target,
    texts,
    style: hiddenHostStyle,
    onTranslated: (event) => onTranslated(event.nativeEvent.texts),
    onPrepared: () => onPrepared(),
    onFailed: (event) => onFailed(event.nativeEvent.reason),
  });
}
