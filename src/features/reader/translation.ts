export const TRANSLATION_CHARACTER_LIMIT = 20_000;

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

export function splitAtTranslationLimit(text: string): string[] {
  if (text.length <= TRANSLATION_CHARACTER_LIMIT) return [text];
  const lastLineBreak = text.lastIndexOf('\n', TRANSLATION_CHARACTER_LIMIT);
  const end = lastLineBreak > 0 ? lastLineBreak : TRANSLATION_CHARACTER_LIMIT;
  return [text.slice(0, end), text.slice(end)];
}
