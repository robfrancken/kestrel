import { withBrand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { createShellI18n } from '..';
import { createLanguageSwitcher } from '../switcher';

// WP 5.22 §3.8: text from databases, servers and users goes into a message as a parameter, shown as it is, in every
// language. Brand placeholders are filled in catalogs only, never in parameters.

const english = { test: { failed: 'Failed: {message}', opened: 'Opened {name}' } };
const german = { test: { failed: 'Fehlgeschlagen: {message}', opened: '{name} geöffnet' } };

async function inGerman() {
  const i18n = createShellI18n([english], withBrand, ['en', 'de']);
  const switcher = createLanguageSwitcher(i18n, {
    loaders: new Map([['de', [() => Promise.resolve(german)]]]),
    fill: withBrand,
    english: i18n.global.getLocaleMessage('en'),
  });
  await switcher.switchTo('de');
  return (key: string, params: Record<string, unknown>) => i18n.global.t(key, params);
}

describe('parameters', () => {
  it('a parameter a | b {c} @:d shows verbatim in de', async () => {
    const t = await inGerman();
    expect(t('test.failed', { message: 'a | b {c} @:d' })).toBe('Fehlgeschlagen: a | b {c} @:d');
  });

  it('a table named {brand} stays {brand}', async () => {
    const t = await inGerman();
    expect(t('test.opened', { name: '{brand}' })).toBe('{brand} geöffnet');
    expect(t('test.opened', { name: '{applet.database}' })).toBe('{applet.database} geöffnet');
  });
});
