import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';
import dayjs from 'dayjs';
import 'dayjs/locale/de';
import 'dayjs/locale/de-at';
import 'dayjs/locale/de-ch';
import 'dayjs/locale/en-au';
import 'dayjs/locale/en-ca';
import 'dayjs/locale/en-gb';
import 'dayjs/locale/en-ie';
import 'dayjs/locale/en-il';
import 'dayjs/locale/en-in';
import 'dayjs/locale/en-nz';
import 'dayjs/locale/en-sg';
import 'dayjs/locale/es';
import 'dayjs/locale/es-do';
import 'dayjs/locale/es-mx';
import 'dayjs/locale/es-pr';
import 'dayjs/locale/es-us';
import 'dayjs/locale/fi';
import 'dayjs/locale/fr';
import 'dayjs/locale/fr-ca';
import 'dayjs/locale/fr-ch';
import 'dayjs/locale/it';
import 'dayjs/locale/it-ch';
import 'dayjs/locale/lb';
import 'dayjs/locale/nl';
import 'dayjs/locale/nl-be';
import 'dayjs/locale/oc-lnc';
import 'dayjs/locale/pt';
import 'dayjs/locale/pt-br';
import 'dayjs/locale/ru';
import 'dayjs/locale/zh-cn';

import de from '@/locales/de.json';
import en from '@/locales/en.json';
import es from '@/locales/es.json';
import fi from '@/locales/fi.json';
import fr from '@/locales/fr.json';
import it from '@/locales/it.json';
import lb from '@/locales/lb.json';
import nl from '@/locales/nl.json';
import oc from '@/locales/oc.json';
import pt from '@/locales/pt.json';
import ru from '@/locales/ru.json';
import zh from '@/locales/zh.json';

export const LANGUAGES = [
  { code: 'en', label: 'English', english: 'English', dayjs: 'en' },
  { code: 'fr', label: 'Français', english: 'French', dayjs: 'fr' },
  { code: 'de', label: 'Deutsch', english: 'German', dayjs: 'de' },
  { code: 'es', label: 'Español', english: 'Spanish', dayjs: 'es' },
  { code: 'fi', label: 'Suomi', english: 'Finnish', dayjs: 'fi' },
  { code: 'ru', label: 'Русский', english: 'Russian', dayjs: 'ru' },
  { code: 'it', label: 'Italiano', english: 'Italian', dayjs: 'it' },
  { code: 'pt', label: 'Português', english: 'Portuguese', dayjs: 'pt' },
  { code: 'nl', label: 'Nederlands', english: 'Dutch', dayjs: 'nl' },
  { code: 'oc', label: 'Occitan', english: 'Occitan', dayjs: 'oc-lnc' },
  { code: 'zh', label: '简体中文', english: 'Chinese (Simplified)', dayjs: 'zh-cn' },
  { code: 'lb', label: 'Lëtzebuergesch', english: 'Luxembourgish', dayjs: 'lb' },
] as const;

export type AppLanguage = (typeof LANGUAGES)[number]['code'];

export const SUPPORTED: AppLanguage[] = LANGUAGES.map((language) => language.code);

export function isSupported(code: string | null | undefined): code is AppLanguage {
  return !!code && (SUPPORTED as string[]).includes(code);
}

export function getInitialLanguage(): AppLanguage {
  const code = getLocales()[0]?.languageCode ?? undefined;
  return isSupported(code) ? code : 'en';
}

const ENGLISH_REGIONS: Record<string, string> = {
  GB: 'en-gb', AU: 'en-au', CA: 'en-ca', IE: 'en-ie', IN: 'en-in', NZ: 'en-nz', SG: 'en-sg', IL: 'en-il',
  US: 'en', PH: 'en', PR: 'en', UM: 'en', AS: 'en', GU: 'en', MP: 'en', VI: 'en',
};

const REGIONAL_LOCALES: Partial<Record<AppLanguage, Record<string, string>>> = {
  fr: { CA: 'fr-ca', CH: 'fr-ch' },
  de: { AT: 'de-at', CH: 'de-ch' },
  es: { US: 'es-us', MX: 'es-mx', DO: 'es-do', PR: 'es-pr' },
  it: { CH: 'it-ch' },
  nl: { BE: 'nl-be' },
  pt: { BR: 'pt-br' },
};

const FINNISH_FORMATS = { LT: 'H.mm', L: 'D.M.YYYY', ll: 'D.M.YYYY', LLL: 'D. MMMM[ta] YYYY, [klo] H.mm' };
Object.assign(dayjs.Ls.fi.formats, FINNISH_FORMATS);

export function dayjsLocale(language: AppLanguage, regionCode?: string | null): string {
  const region = regionCode?.toUpperCase();
  if (language === 'en') return region ? (ENGLISH_REGIONS[region] ?? 'en-gb') : 'en';
  const base = LANGUAGES.find((candidate) => candidate.code === language)?.dayjs ?? 'en';
  return (region && REGIONAL_LOCALES[language]?.[region]) || base;
}

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    fr: { translation: fr },
    de: { translation: de },
    es: { translation: es },
    fi: { translation: fi },
    ru: { translation: ru },
    it: { translation: it },
    pt: { translation: pt },
    nl: { translation: nl },
    oc: { translation: oc },
    zh: { translation: zh },
    lb: { translation: lb },
  },
  lng: getInitialLanguage(),
  fallbackLng: 'en',
  returnEmptyString: false,
  interpolation: { escapeValue: false },
});

export default i18n;
