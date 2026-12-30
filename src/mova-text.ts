import { resolveMovaRegion, type MovaRegionOptions } from './mova-region.js';

export type MovaLogLanguage = 'de' | 'en';

// Homebridge runs this platform only once, so all log messages of the process
// share one language.
let logLanguage: MovaLogLanguage = 'de';

export function setLogLanguage(language: MovaLogLanguage): void {
  logLanguage = language;
}

// Follows the language setting of the plugin. There are no French messages.
export function getLogLanguage(options: MovaRegionOptions): MovaLogLanguage {
  try {
    return resolveMovaRegion(options).language === 'de' ? 'de' : 'en';
  } catch {
    // Invalid settings are explained in English.
    return 'en';
  }
}

// Picks the version of a log or error message in the current language.
export function text(german: string, english: string): string {
  return logLanguage === 'de' ? german : english;
}
