export function isForeignLanguage(detected: string, appLanguage: string, phoneLanguages: string[]): boolean {
  return detected !== appLanguage && !phoneLanguages.includes(detected);
}

export function translationTarget(
  appLanguage: string,
  phoneLanguages: string[],
  supportsTarget: (code: string) => boolean,
): string | null {
  if (supportsTarget(appLanguage)) return appLanguage;
  return phoneLanguages.find(supportsTarget) ?? null;
}

export function mergeTranslations(originals: string[], translations: string[]): string[] {
  let nextTranslation = 0;
  return originals.map((original) => (original.trim() ? (translations[nextTranslation++] ?? original) : original));
}
