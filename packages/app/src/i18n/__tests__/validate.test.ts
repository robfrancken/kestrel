import { withBrand } from '@suite/brand';
import { describe, expect, it, vi } from 'vitest';

import { createShellI18n } from '..';
import { createLanguageSwitcher } from '../switcher';
import { usableMessages } from '../validate';

// WP 5.22 §3.2: a translated message that can't be shown as written is dropped when it loads, so English shows.

// A compiler that throws on one message (as baseCompile can, on a node type it can't generate), and is itself
// otherwise.
vi.mock('@intlify/message-compiler', async (importOriginal) => {
  const compiler = await importOriginal<typeof import('@intlify/message-compiler')>();
  return {
    ...compiler,
    baseCompile: (source: string, options?: Parameters<typeof compiler.baseCompile>[1]) => {
      if (source === 'Wirft') throw new Error('UNHANDLED_CODEGEN_NODE_TYPE');
      return compiler.baseCompile(source, options);
    },
  };
});

const english = {
  greeting: 'Hello {name}',
  tables: 'No tables | {count} table | {count} tables',
  nested: { title: 'Title', save: 'Save' },
  at: "Mention {'@'}someone",
};

describe('usableMessages', () => {
  it('a message that does not compile is dropped, so English shows', () => {
    expect(usableMessages({ greeting: 'Hallo {name', nested: { title: 'Titel' } }, english, 'de')).toEqual({
      nested: { title: 'Titel' },
    });
  });

  it('a linked message is dropped', () => {
    expect(
      usableMessages(
        { greeting: '@:nested.title {name}', nested: { save: 'Speichern @.upper:x' } },
        english,
        'de',
      ),
    ).toEqual({});
    // A literal @ isn't a link.
    expect(usableMessages({ at: "Erwähne {'@'}jemanden" }, english, 'de')).toEqual({
      at: "Erwähne {'@'}jemanden",
    });
  });

  it('an empty string and a key English lacks are dropped', () => {
    expect(
      usableMessages(
        { greeting: '', tables: '  ', gone: 'Weg', nested: { title: 'Titel', extra: 'Mehr' } },
        english,
        'de',
      ),
    ).toEqual({ nested: { title: 'Titel' } });
  });

  it('a string where English has a group, or a group where English has a string, is dropped', () => {
    expect(usableMessages({ nested: 'Titel', greeting: { name: 'Hallo' } }, english, 'de')).toEqual({});
  });

  it('values that are not strings are dropped', () => {
    expect(
      usableMessages({ greeting: 42, nested: { title: null, save: 'Speichern' } }, english, 'de'),
    ).toEqual({
      nested: { save: 'Speichern' },
    });
  });

  it('keys English has only through Object.prototype are dropped, so a translation never sets a prototype', () => {
    const hostile = JSON.parse(
      '{"__proto__": {"title": "x"}, "toString": "y", "constructor": {"name": "z"}}',
    ) as Record<string, unknown>;
    const kept = usableMessages(hostile, english, 'de');
    expect(kept).toEqual({});
    expect(Object.getPrototypeOf(kept)).toBe(Object.prototype);
  });

  it('a group left with nothing usable is dropped', () => {
    expect(usableMessages({ nested: { title: 'Titel {x', save: '} Speichern' } }, english, 'de')).toEqual({});
  });

  it('a message the compiler throws on drops that key only', () => {
    expect(usableMessages({ greeting: 'Wirft', nested: { title: 'Titel' } }, english, 'de')).toEqual({
      nested: { title: 'Titel' },
    });
  });

  it('a message that shows nothing, or ends in an open brace, is dropped', () => {
    for (const text of ['{', '{ ', "{''}", 'Löschen {', 'Löschen { '])
      expect(usableMessages({ nested: { save: text } }, english, 'de'), text).toEqual({});
  });

  it("a plural translation needs the language's forms, or one more for English's zero form", () => {
    const keeps = (language: string, text: string): boolean =>
      usableMessages({ tables: text }, english, language)['tables'] === text;
    const branches = (count: number) => Array.from({ length: count }, (_, i) => `{count} ${i}`).join(' | ');
    // de: one, other.
    expect([1, 2, 3, 4].map((n) => keeps('de', branches(n)))).toEqual([false, true, true, false]);
    // pl: one, few, many, other; ar: zero, one, two, few, many, other; ja: other.
    expect([3, 4, 5, 6].map((n) => keeps('pl', branches(n)))).toEqual([false, true, true, false]);
    expect([5, 6, 7].map((n) => keeps('ar', branches(n)))).toEqual([false, true, true]);
    expect([1, 2, 3].map((n) => keeps('ja', branches(n)))).toEqual([true, true, false]);
  });

  it("three forms in fr, es or pt-BR could mirror English's zero form or be one | many | other, so they are dropped", () => {
    for (const language of ['fr', 'es', 'pt-BR']) {
      const text = 'Aucune table | {count} table | {count} tables';
      expect(usableMessages({ tables: text }, english, language), language).toEqual({});
      const four = 'Aucune table | {count} table | {count} de tables | {count} tables';
      expect(usableMessages({ tables: four }, english, language), language).toEqual({ tables: four });
    }
    // Without a zero form in English, three forms are those languages' own: one | many | other.
    const files = { files: '{count} file | {count} files' };
    const three = '{count} fichier | {count} de fichiers | {count} fichiers';
    expect(usableMessages({ files: three }, files, 'fr')).toEqual({ files: three });
  });

  it('plural forms where English has none are dropped; a literal | is not a form', () => {
    expect(usableMessages({ greeting: 'Hallo {name} | Hallo' }, english, 'de')).toEqual({});
    expect(usableMessages({ greeting: "Hallo {'|'} {name}" }, english, 'de')).toEqual({
      greeting: "Hallo {'|'} {name}",
    });
  });

  it('{brand} and {applet.<id>} are filled in translations', async () => {
    const source = { test: { open: 'Open {applet.database} in {brand}' } };
    const i18n = createShellI18n([source], withBrand, ['en', 'de']);
    const switcher = createLanguageSwitcher(i18n, {
      loaders: new Map([
        ['de', [() => Promise.resolve({ test: { open: '{applet.database} in {brand} öffnen' } })]],
      ]),
      fill: withBrand,
      english: i18n.global.getLocaleMessage('en'),
    });
    await switcher.switchTo('de');
    // Unfilled, {applet.database} doesn't compile, so the message would have been dropped.
    expect(i18n.global.t('test.open')).toBe(withBrand('{applet.database} in {brand} öffnen'));
  });
});
