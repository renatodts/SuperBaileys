/** Accents, case and outer spaces removed, to compare names, headers and choices. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Characters no stored text may have; line breaks and tabs are allowed. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is what it looks for
export const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
