// Text for main's native confirmation boxes (the pre-connect command, "Run a program?"). Electron's message boxes are
// plain text: characters that could hide or reorder what is shown are written escaped, and each value is quoted, so a
// box shows exactly what runs.

/**
 * Characters that could hide or reorder what is shown: control and format ones (bidi overrides and isolates, zero-width
 * ones, BOM), lone surrogates, line and paragraph separators, default-ignorable ones (variation selectors, Hangul
 * fillers…), and every space separator but the plain space.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/gu;

const escaped = (char: string): string =>
  `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}}`;

/** `text` with every hidden character written as `\u{XXXX}`. */
export const visible = (text: string): string => text.replace(HIDDEN, escaped);

/**
 * A value as one unambiguous double-quoted string: `\` and `"` escaped first (so a typed `\u{0020}` stays apart from
 * an escaped space), then the hidden characters, then every space of a run of two or more and every leading or
 * trailing one as `\u{0020}`. The empty value is `""`.
 */
export function quoted(text: string): string {
  const shown = visible(text.replace(/[\\"]/g, '\\$&')).replace(/ {2,}|^ +| +$/g, (spaces) =>
    escaped(' ').repeat(spaces.length),
  );
  return `"${shown}"`;
}
