import { withBrand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { createShellI18n } from '..';
import { createLanguageSwitcher } from '../switcher';
import { usableMessages } from '../validate';

// WP 5.22 §3.2: a translated message that can't be shown as written is dropped when it loads, so English shows.

const english = {
  greeting: 'Hello {name}',
  tables: 'No tables | {count} table | {count} tables',
  nested: { title: 'Title', save: 'Save' },
  at: "Mention {'@'}someone",
};

describe('usableMessages', () => {
  it('a message that does not compile is dropped, so English shows', () => {
    expect(usableMessages({ greeting: 'Hallo {name', nested: { title: 'Titel' } }, english)).toEqual({
      nested: { title: 'Titel' },
    });
  });

  it('a linked message is dropped', () => {
    expect(
      usableMessages({ greeting: '@:nested.title {name}', nested: { save: 'Speichern @.upper:x' } }, english),
    ).toEqual({});
    // A literal @ isn't a link.
    expect(usableMessages({ at: "Erwähne {'@'}jemanden" }, english)).toEqual({ at: "Erwähne {'@'}jemanden" });
  });

  it('an empty string and a key English lacks are dropped', () => {
    expect(
      usableMessages(
        { greeting: '', tables: '  ', gone: 'Weg', nested: { title: 'Titel', extra: 'Mehr' } },
        english,
      ),
    ).toEqual({ nested: { title: 'Titel' } });
  });

  it('a string where English has a group, or a group where English has a string, is dropped', () => {
    expect(usableMessages({ nested: 'Titel', greeting: { name: 'Hallo' } }, english)).toEqual({});
  });

  it('values that are not strings are dropped', () => {
    expect(usableMessages({ greeting: 42, nested: { title: null, save: 'Speichern' } }, english)).toEqual({
      nested: { save: 'Speichern' },
    });
  });

  it('keys English has only through Object.prototype are dropped, so a translation never sets a prototype', () => {
    const hostile = JSON.parse(
      '{"__proto__": {"title": "x"}, "toString": "y", "constructor": {"name": "z"}}',
    ) as Record<string, unknown>;
    const kept = usableMessages(hostile, english);
    expect(kept).toEqual({});
    expect(Object.getPrototypeOf(kept)).toBe(Object.prototype);
  });

  it('a group left with nothing usable is dropped', () => {
    expect(usableMessages({ nested: { title: 'Titel {x', save: '} Speichern' } }, english)).toEqual({});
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
