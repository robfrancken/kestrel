import { isPseudoLanguage } from './catalogs';

// Plural forms from Intl.PluralRules (WP 5.22 §3.2), so a language with more forms than English (Polish's four,
// Arabic's six) picks the right one. A message with one branch more than the language has forms starts with a form
// for zero, as English's "No tables | {count} table | {count} tables" does.

/** CLDR's order of the plural categories: a message's forms follow it. */
const CLDR_ORDER: readonly Intl.LDMLPluralRule[] = ['zero', 'one', 'two', 'few', 'many', 'other'];

/** vue-i18n's plural rule for a language: the index of the branch to show for `choice`. */
export function pluralRule(language: string): (choice: number, choicesLength: number) => number {
  // Pseudo-languages are English's text, so English's forms.
  const rules = new Intl.PluralRules(isPseudoLanguage(language) ? 'en' : language);
  const categories = rules.resolvedOptions().pluralCategories;
  const forms = CLDR_ORDER.filter((category) => categories.includes(category));
  const formOf = (choice: number): number => Math.max(0, forms.indexOf(rules.select(choice)));
  return (choice, choicesLength) => {
    const n = Math.abs(choice);
    if (choicesLength === forms.length + 1) return n === 0 ? 0 : 1 + formOf(n);
    return Math.min(formOf(n), choicesLength - 1);
  };
}
