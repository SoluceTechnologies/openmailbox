import { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import { getLocales } from 'expo-localization';

import { mailCore } from '@/core/mailCore';
import { useSettingsStore } from '@/stores/settingsStore';

import {
  canHandOffTranslation,
  handOffTranslation,
  languageName,
  translationAvailability,
} from '../../../modules/mail-translate';
import { isForeignLanguage, mergeTranslations, splitAtTranslationLimit, translationTarget } from './translation';

export type TranslationOffer = {
  sourceLanguage: string;
  sourceName: string;
  targetLanguage: string | null;
  targetName: string | null;
  mode: 'inPlace' | 'handOff';
};

export type TranslationState = 'idle' | 'translating' | 'translated' | 'unavailable';

type Progress = {
  state: TranslationState;
  collectRequested: boolean;
  collectedTexts: string[] | null;
  textsToTranslate: string[] | null;
  translatedTexts: string[] | null;
  restoreRequested: boolean;
  prepared: boolean;
};

const HTML_DETECTION_LIMIT = 64 * 1024;
const TEXT_DETECTION_LIMIT = 16 * 1024;
const TRANSLATION_TIMEOUT_MS = 30_000;

const IDLE: Progress = {
  state: 'idle',
  collectRequested: false,
  collectedTexts: null,
  textsToTranslate: null,
  translatedTexts: null,
  restoreRequested: false,
  prepared: false,
};

const UNAVAILABLE: Progress = { ...IDLE, state: 'unavailable' };

function detectBodyLanguage(html: string | undefined, text: string): string | null {
  return mailCore().detectLanguage(html?.slice(0, HTML_DETECTION_LIMIT), text.slice(0, TEXT_DETECTION_LIMIT)) ?? null;
}

const CURRENT_LANGUAGE_CODES: Record<string, string> = { in: 'id', iw: 'he', ji: 'yi' };

function phoneLanguageCodes(): string[] {
  return getLocales().flatMap((locale) =>
    locale.languageCode ? [CURRENT_LANGUAGE_CODES[locale.languageCode] ?? locale.languageCode] : [],
  );
}

async function inPlaceTarget(source: string, appLanguage: string, phoneLanguages: string[]): Promise<string | null> {
  const candidates = [...new Set([appLanguage, ...phoneLanguages])];
  const availabilities = await Promise.all(candidates.map((candidate) => translationAvailability(source, candidate)));
  const supported = new Set(candidates.filter((_candidate, index) => availabilities[index] !== 'unsupported'));
  return translationTarget(appLanguage, phoneLanguages, (code) => supported.has(code));
}

async function findOffer(source: string, appLanguage: string, phoneLanguages: string[]): Promise<TranslationOffer | null> {
  if (Platform.OS === 'android') {
    if (!canHandOffTranslation()) return null;
    return {
      sourceLanguage: source,
      sourceName: languageName(source, appLanguage),
      targetLanguage: null,
      targetName: null,
      mode: 'handOff',
    };
  }
  const target = await inPlaceTarget(source, appLanguage, phoneLanguages);
  if (!target) return null;
  return {
    sourceLanguage: source,
    sourceName: languageName(source, appLanguage),
    targetLanguage: target,
    targetName: languageName(target, appLanguage),
    mode: 'inPlace',
  };
}

function translating(texts: string[]): Progress {
  const textsToTranslate = texts.filter((text) => text.trim());
  if (textsToTranslate.length === 0) return UNAVAILABLE;
  return { ...IDLE, state: 'translating', collectedTexts: texts, textsToTranslate };
}

function translatingPlainText(text: string): Progress {
  const [translatedPart, ...untranslatedRest] = splitAtTranslationLimit(text);
  if (!translatedPart.trim()) return UNAVAILABLE;
  return {
    ...IDLE,
    state: 'translating',
    collectedTexts: [translatedPart, ...untranslatedRest],
    textsToTranslate: [translatedPart],
  };
}

export function useMessageTranslation({ html, text }: { html?: string; text: string }) {
  const appLanguage = useSettingsStore((state) => (state.translationEnabled ? state.language : null));
  const enabled = appLanguage !== null;
  const detected = useMemo(() => (enabled ? detectBodyLanguage(html, text) : null), [enabled, html, text]);
  const [found, setFound] = useState<{ appLanguage: string; offer: TranslationOffer } | null>(null);
  const [progress, setProgress] = useState<Progress>(IDLE);

  useEffect(() => {
    if (!appLanguage || !detected) return;
    const phoneLanguages = phoneLanguageCodes();
    if (!isForeignLanguage(detected, appLanguage, phoneLanguages)) return;
    let active = true;
    findOffer(detected, appLanguage, phoneLanguages).then(
      (offer) => {
        if (active && offer) setFound({ appLanguage, offer });
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [appLanguage, detected]);

  const offer = found && found.appLanguage === appLanguage && found.offer.sourceLanguage === detected ? found.offer : null;

  const translate = useCallback(() => {
    if (!offer) return;
    if (offer.mode === 'handOff') {
      if (!html) {
        if (!handOffTranslation(text)) setProgress(UNAVAILABLE);
        return;
      }
      setProgress((current) =>
        current.state === 'idle' ? { ...IDLE, state: 'translating', collectRequested: true } : current,
      );
      return;
    }
    setProgress((current) => {
      if (current.state !== 'idle') return current;
      return html ? { ...IDLE, state: 'translating', collectRequested: true } : translatingPlainText(text);
    });
  }, [offer, html, text]);

  const showOriginal = useCallback(() => {
    setProgress((current) => (current.state === 'translated' ? { ...IDLE, restoreRequested: true } : current));
  }, []);

  const handingOff = offer?.mode === 'handOff';
  const collectRequested = progress.collectRequested;

  const onTextsCollected = useCallback(
    (texts: string[]) => {
      if (!handingOff) {
        setProgress((current) => (current.collectRequested ? translating(texts) : current));
        return;
      }
      if (collectRequested) setProgress(handOffTranslation(texts.join('\n')) ? IDLE : UNAVAILABLE);
    },
    [handingOff, collectRequested],
  );

  const onTranslated = useCallback((texts: string[]) => {
    setProgress((current) =>
      current.collectedTexts && current.textsToTranslate
        ? { ...IDLE, state: 'translated', translatedTexts: mergeTranslations(current.collectedTexts, texts) }
        : current,
    );
  }, []);

  const onTranslationPrepared = useCallback(() => {
    setProgress((current) =>
      current.state === 'translating' && current.textsToTranslate ? { ...current, prepared: true } : current,
    );
  }, []);

  const onTranslationFailed = useCallback(() => {
    setProgress((current) => (current.state === 'translating' ? UNAVAILABLE : current));
  }, []);

  const waitingWithoutThePerson =
    progress.state === 'translating' && (progress.textsToTranslate === null || progress.prepared);

  useEffect(() => {
    if (!waitingWithoutThePerson) return;
    const timeout = setTimeout(onTranslationFailed, TRANSLATION_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [waitingWithoutThePerson, onTranslationFailed]);

  return {
    offer,
    state: progress.state,
    collectRequested: progress.collectRequested,
    textsToTranslate: progress.textsToTranslate,
    translatedTexts: progress.translatedTexts,
    restoreRequested: progress.restoreRequested,
    translate,
    showOriginal,
    onTextsCollected,
    onTranslated,
    onTranslationPrepared,
    onTranslationFailed,
  };
}
