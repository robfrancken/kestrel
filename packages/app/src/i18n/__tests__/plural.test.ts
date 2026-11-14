import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import { pluralRule } from '../plural';

// WP 5.22 §3.2: plural forms from Intl.PluralRules, so Polish and Arabic pick the right one, and English keeps
// vue-i18n's default, leading zero form included.

/** vue-i18n's own rule, as `createI18n` uses it without `pluralRules`. */
function vueDefault(choice: number, choicesLength: number): number {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: {} } });
  const message = Array.from({ length: choicesLength }, (_, index) => String(index)).join(' | ');
  i18n.global.setLocaleMessage('en', { m: message });
  return Number(i18n.global.t('m', choice));
}

describe('pluralRule', () => {
  it("en with two and three forms matches vue-i18n's default for 0, 1 and 2", () => {
    const en = pluralRule('en');
    for (const forms of [2, 3]) {
      for (const choice of [0, 1, 2]) expect(en(choice, forms)).toBe(vueDefault(choice, forms));
    }
  });

  it('pl: 1 one, 2 few, 5 many, 22 few, 1.5 other', () => {
    const pl = pluralRule('pl');
    expect([1, 2, 5, 22, 1.5].map((n) => pl(n, 4))).toEqual([0, 1, 2, 1, 3]);
  });

  it('ar: 0 zero, 1 one, 2 two, 3 few, 11 many, 100 other', () => {
    const ar = pluralRule('ar');
    expect([0, 1, 2, 3, 11, 100].map((n) => ar(n, 6))).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('a leading zero form is picked for 0 only', () => {
    // "Keine Tabellen | {count} Tabelle | {count} Tabellen": one branch more than German's two forms.
    const de = pluralRule('de');
    expect([0, 1, 2, 5].map((n) => de(n, 3))).toEqual([0, 1, 2, 2]);
    // Japanese has one form, so its zero-form message has two branches; Polish's has five.
    expect([0, 1, 7].map((n) => pluralRule('ja')(n, 2))).toEqual([0, 1, 1]);
    expect([0, 1, 2, 5].map((n) => pluralRule('pl')(n, 5))).toEqual([0, 1, 2, 3]);
  });

  it("a message with fewer branches than the language's forms never picks one past its end", () => {
    expect(pluralRule('ar')(100, 2)).toBe(1);
    expect(pluralRule('pl')(5, 1)).toBe(0);
  });

  it("pseudo-languages use English's rule", () => {
    expect([0, 1, 2].map((n) => pluralRule('ar-XB')(n, 2))).toEqual([1, 0, 1]);
    expect([0, 1, 2].map((n) => pluralRule('en-XA')(n, 3))).toEqual([0, 1, 2]);
  });
});
