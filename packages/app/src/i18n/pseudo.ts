import { fillCatalog, type Catalog } from '.';

// Pseudo-localization (WP 5.22 §3.7): en-XA and ar-XB, generated from English in dev and test builds, never files.
// en-XA is accented, longer and bracketed, so text that didn't come from a locale file, and layouts too tight for
// longer languages, stand out. ar-XB reads right to left. Placeholders, literals and plural separators stay exact,
// so every message still compiles; apply it before brand placeholders are filled.

export type PseudoMode = 'accented' | 'rtl';

const PLAIN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ACCENTED = 'áƀçðéƒĝĥíĵķĺɱñóþǫŕŝţúṽŵẋýžÁƁÇÐÉƑĜĤÍĴĶĹṀÑÓÞǪŔŜŢÚṼŴẊÝŽ';
const LOOK_ALIKE = new Map([...PLAIN].map((letter, index) => [letter, ACCENTED[index]!]));

/**
 * What stays exactly as written: a literal (`{'@'}`, `{'|'}`), a placeholder (`{name}`, `{applet.database.title}`),
 * or the separator between plural forms with the spaces around it. One pattern, so a `|` in a literal isn't a separator.
 */
const KEPT = /(\{'[^']*'\}|\{[^{}]*\}|\s*\|\s*)/;

const RIGHT_TO_LEFT_OVERRIDE = '\u202E';
const POP_DIRECTIONAL_FORMATTING = '\u202C';
/** How much longer an accented form gets: 40% of its letters, the usual growth from English to German. */
const GROWTH = 0.4;

interface Piece {
  text: string;
  kept: boolean;
}

/** One plural form: its text runs changed, its placeholders and literals kept. */
function pseudoForm(pieces: readonly Piece[], mode: PseudoMode): string {
  if (mode === 'rtl') {
    return pieces
      .map(({ text, kept }) =>
        kept || text === '' ? text : `${RIGHT_TO_LEFT_OVERRIDE}${text}${POP_DIRECTIONAL_FORMATTING}`,
      )
      .join('');
  }
  let letters = 0;
  const text = pieces
    .map((piece) =>
      piece.kept
        ? piece.text
        : piece.text.replace(/[A-Za-z]/g, (letter) => {
            letters++;
            return LOOK_ALIKE.get(letter) ?? letter;
          }),
    )
    .join('');
  return `⟦${text}${'·'.repeat(Math.ceil(letters * GROWTH))}⟧`;
}

/** A message in a pseudo-language: each plural form made pseudo, the separators between them kept. */
export function pseudoText(text: string, mode: PseudoMode): string {
  const forms: Piece[][] = [[]];
  const separators: string[] = [];
  // split() with a capturing group puts what is kept at the odd indexes.
  text.split(KEPT).forEach((part, index) => {
    if (index % 2 === 1 && part.trim() === '|') {
      separators.push(part);
      forms.push([]);
    } else {
      forms.at(-1)!.push({ text: part, kept: index % 2 === 1 });
    }
  });
  return forms.map((form, index) => (separators[index - 1] ?? '') + pseudoForm(form, mode)).join('');
}

/** Every string of an English catalog in a pseudo-language, under the same keys. */
export const pseudoCatalog = (english: Catalog, mode: PseudoMode): Catalog =>
  fillCatalog(english, (text) => pseudoText(text, mode));
