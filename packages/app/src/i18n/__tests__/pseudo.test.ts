import { withBrand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { englishCatalog, fillCatalog } from '..';
import { discoverFeatureLocales } from '#app/shell/registry';
import { pseudoCatalog, pseudoText } from '../pseudo';
import { usableMessages } from '../validate';

// WP 5.22 §3.7: the pseudo-languages are English made accented and longer (en-XA) or right to left (ar-XB), with
// every placeholder, literal and plural separator kept exactly, so each message still compiles.

const KEPT = /\{'[^']*'\}|\{[^{}]*\}|\s*\|\s*/g;
const RLO = '\u202E';
const PDF = '\u202C';

describe('pseudoText', () => {
  it('placeholders, literals and the plural separator survive', () => {
    const text =
      "No {applet.database.title} tables | {count} table for {'@'}{name} {'|'} | {count} tables in {brand}";
    for (const mode of ['accented', 'rtl'] as const) {
      expect(pseudoText(text, mode).match(KEPT)).toEqual(text.match(KEPT));
    }
  });

  it('every ASCII letter outside placeholders changes', () => {
    const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const pseudo = pseudoText(`${letters} {name} {'@'}`, 'accented');
    expect(pseudo.replace(KEPT, '')).not.toMatch(/[A-Za-z]/);
    expect(new Set([...pseudo.replace(KEPT, '')].filter((c) => /\p{L}/u.test(c))).size).toBe(letters.length);
    expect(pseudoText('Save', 'accented')).toMatch(/^⟦Ŝ/);
  });

  it('each form grows by at least 40%', () => {
    const forms = ['Save', 'No tables', '{count} table', 'Open {name} in a new tab', 'x'];
    const pseudo = pseudoText(forms.join(' | '), 'accented').split(' | ');
    forms.forEach((form, index) => {
      const letters = form.replace(KEPT, '').replace(/[^A-Za-z]/g, '').length;
      expect(pseudo[index]).toMatch(/^⟦.*⟧$/);
      expect(pseudo[index]!.length - 2).toBeGreaterThanOrEqual(form.length + Math.ceil(letters * 0.4));
    });
  });

  it('rtl wraps the text runs, not the placeholders', () => {
    expect(pseudoText('Open {name} now | {count} tables', 'rtl')).toBe(
      `${RLO}Open ${PDF}{name}${RLO} now${PDF} | {count}${RLO} tables${PDF}`,
    );
    expect(pseudoText('{name}', 'rtl')).toBe('{name}');
  });

  it('every English message, made pseudo, still compiles', () => {
    const english = englishCatalog(discoverFeatureLocales());
    const filled = fillCatalog(english, withBrand);
    for (const mode of ['accented', 'rtl'] as const) {
      const pseudo = fillCatalog(pseudoCatalog(english, mode), withBrand);
      expect(usableMessages(pseudo, filled)).toEqual(pseudo);
    }
  });
});

describe('pseudoCatalog', () => {
  it('makes every string of a nested catalog pseudo and keeps its keys', () => {
    expect(pseudoCatalog({ a: 'Hi', b: { c: '{name}' } }, 'rtl')).toEqual({
      a: `${RLO}Hi${PDF}`,
      b: { c: '{name}' },
    });
  });
});
