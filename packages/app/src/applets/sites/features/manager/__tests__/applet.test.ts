import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { appletName, appletTitle, brand } from '@suite/brand';
import { afterEach, describe, expect, it } from 'vitest';

import appletCatalog from '#app/applets/sites/locales/en.json';
import { createShellI18n } from '#app/i18n';
import featureCatalog from '../locales/en.json';
import { byTestId, mountSites, settle, waitFor, type TestApp } from './helpers';

// WP 13.5 (local sites design §11.1): the sites applet is third on the rail, after code (coordinator, 2026-10-20), and
// ⌥⌘3 shows it; its view is the manager; its text is all in its two catalogs, every key used, no display name written.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the sites applet', () => {
  it('shows on the rail after the code applet, and ⌥⌘3 switches to it', async () => {
    app = await mountSites();
    expect(app.shell.registry.applets.map((a) => a.id)).toEqual([
      'database',
      'code',
      'sites',
      'review',
      'deploy',
    ]);
    // Mod is Ctrl in happy-dom (its user agent isn't a Mac).
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '3',
        code: 'Digit3',
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('sites');
    expect(await waitFor('sites.manager')).not.toBeNull();
    expect(byTestId('shell.applet.sites')).not.toBeNull();
    expect(document.querySelector('h1')?.textContent).toBe(`${brand.name} ${appletName('sites')}`);
  });

  it('titles itself from brand.json', async () => {
    const { discoverFeatureLocales } = await import('#app/shell/registry');
    const i18n = createShellI18n(discoverFeatureLocales());
    expect(i18n.global.t('sites.title')).toBe(appletTitle('sites'));
    expect(i18n.global.t('sites.fullTitle')).toBe(`${brand.name} ${appletName('sites')}`);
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

describe('the sites applet’s text', () => {
  const strings = [...leaves(appletCatalog), ...leaves(featureCatalog)];
  const text = sources(appletRoot)
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  /** Keys built at run time (`sites.state.${state}`): every key under such a prefix counts as used. */
  const dynamic = [...text.matchAll(/`(sites\.[a-zA-Z.]*\.)\$\{/g)].map((m) => m[1] ?? '');
  /** Setting keys the applet's settings section lists. */
  const settingKeys = [...text.matchAll(/keys: \[([^\]]*)\]/g)].flatMap((m) =>
    [...(m[1] ?? '').matchAll(/'([^']+)'/g)].map((k) => k[1] ?? ''),
  );

  it('uses every key of both catalogs', () => {
    const unused = strings
      .map(([key]) => key)
      .filter(
        (key) =>
          // Quoted in code, or an I18nT's static keypath="…".
          !text.includes(`'${key}'`) &&
          !text.includes(`keypath="${key}"`) &&
          !dynamic.some((prefix) => key.startsWith(prefix)) &&
          !settingKeys.some((setting) => key.startsWith(`settings.setting.${setting}.`)) &&
          // The labels of their choices, which the section's select looks up (settings.option.<value>).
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
