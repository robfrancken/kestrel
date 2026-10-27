import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { appletName, appletTitle, brand } from '@suite/brand';
import { afterEach, describe, expect, it } from 'vitest';

import { createShellI18n } from '#app/i18n';
import { discoverFeatureLocales } from '#app/shell/registry';
import appletCatalog from '#app/applets/review/locales/en.json';
import featureCatalog from '../locales/en.json';
import { byTestId, mountReview, settle, waitFor, type TestApp } from './helpers';

// Review design §4.1 (WP 14.6): the applet is on the rail after sites (order 4, ⌥⌘4), shows the pulls feature as its
// view, titles itself from brand.json, and keeps all its text in its two catalogs, every key used and no display name
// written.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the review applet', () => {
  it('shows on the rail after the sites applet, and ⌥⌘4 switches to it', async () => {
    app = await mountReview();
    expect(app.shell.registry.applets.map((a) => a.id)).toEqual([
      'database',
      'code',
      'sites',
      'review',
      'deploy',
    ]);
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    // Mod is Ctrl in happy-dom (its user agent isn't a Mac).
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '4',
        code: 'Digit4',
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('review');
    expect(byTestId('shell.switcher.review')?.getAttribute('aria-current')).toBe('page');
    expect(await waitFor('review.view')).not.toBeNull();
    expect(document.querySelector('[data-testid="review.view"] h1')?.textContent).toBe(
      `${brand.name} ${appletName('review')}`,
    );
  });

  it('titles itself from brand.json', () => {
    const i18n = createShellI18n(discoverFeatureLocales());
    expect(i18n.global.t('review.title')).toBe(appletTitle('review'));
    expect(i18n.global.t('review.fullTitle')).toBe(`${brand.name} ${appletName('review')}`);
  });
});

// The applet's own text: both catalogs, read as files.
const here = path.dirname(fileURLToPath(import.meta.url));
const appletRoot = path.resolve(here, '../../..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    return /\.(ts|vue)$/.test(entry.name) ? [full] : [];
  });
}

function leaves(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

describe('the review applet’s text', () => {
  const strings = [...leaves(appletCatalog), ...leaves(featureCatalog)];
  const text = sources(appletRoot)
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  /** Keys built at run time (`review.result.${result}`): every key under such a prefix counts as used. */
  const dynamic = [...text.matchAll(/`(review\.[a-zA-Z.]*\.)\$\{/g)].map((m) => m[1] ?? '');

  it('uses every key of both catalogs', () => {
    const unused = strings
      .map(([key]) => key)
      .filter(
        (key) =>
          !text.includes(`'${key}'`) &&
          !dynamic.some((prefix) => key.startsWith(prefix)) &&
          // The Settings section's labels for the applet's settings (settings.setting.<key>.label), and for the
          // options of review.mode (settings.option.<value>, Settings' select).
          !key.startsWith('settings.setting.review.') &&
          !key.startsWith('settings.option.'),
      );
    expect(unused).toEqual([]);
  });

  it('never writes the product or an applet name', () => {
    const names = [brand.name, ...Object.values(brand.applets).map((applet) => applet.name)];
    const named = strings.filter(([, value]) => names.some((name) => value.includes(name)));
    expect(named).toEqual([]);
  });
});
