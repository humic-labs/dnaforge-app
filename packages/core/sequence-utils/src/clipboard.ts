import { IUPAC_REGEX_CLASS } from './iupac';

const VALID_CLIPBOARD_DNA_CODES = new Set(Object.keys(IUPAC_REGEX_CLASS));

export function normalizePlainDnaClipboardText(text: string): string | null {
  const compact = text.replace(/\s+/g, '').replace(/U/g, 'T').replace(/u/g, 't');
  if (!compact) return null;
  return [...compact].every((base) => VALID_CLIPBOARD_DNA_CODES.has(base.toUpperCase()))
    ? compact
    : null;
}
