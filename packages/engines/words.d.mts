export type Language = 'en' | 'hi';

export const LANGUAGES: readonly string[];
export const LANGUAGE_NAMES: Record<string, string>;
export const WORDS: Record<string, { en: string; hi?: string; house?: boolean }>;

export function say(key: string, lang?: string): string;
export function missingIn(lang: string): { missing: string[]; house: string[] };
export function isLanguage(lang: unknown): boolean;
