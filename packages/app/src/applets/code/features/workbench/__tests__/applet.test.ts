import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { appletName, appletTitle, brand } from '@suite/brand';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createShellI18n } from '#app/i18n';
import { byTestId, mountTestApp, settle, type TestApp } from '#app/shell/__tests__/harness';
import { discoverApplets, discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import appletCatalog from '#app/applets/code/locales/en.json';
import featureCatalog from '../locales/en.json';
import { waitFor } from './helpers';

// Run-code C4, Review Focus 1: registering the code applet puts it on the rail after the database applet, ⌥⌘1 / ⌥⌘2
// switch between them, and the applet's text is all in its two catalogs, every key used, no display name written.

vi.setConfig({ testTimeout: 30_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function mountAll(): Promise<TestApp> {
  const mounted = await mountTestApp({
    applets: discoverApplets(),
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
    scenario: 'code',
  });
  // Every feature's overlays load lazily: let them finish before a test can end.
  await settle(200);
  return mounted;
}

// Mod is Ctrl in happy-dom (its user agent isn't a Mac).
const ctrlAlt = (key: string, code: string): void => {
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key, code, ctrlKey: true, altKey: true, bubbles: true, cancelable: true }),
  );
};

describe('the code applet', () => {
  it('shows on the rail after the database applet, and ⌥⌘1 / ⌥⌘2 switch', async () => {
    app = await mountAll();
    expect(app.shell.registry.applets.map((a) => a.id)).toEqual([
      'database',
      'code',
      'sites',
      'review',
      'deploy',
    ]);
    expect(
      [...document.querySelectorAll('[data-testid^="shell.switcher."]')]
        .map((el) => el.getAttribute('data-testid'))
        .filter((id) => id !== 'shell.switcher.settings'),
    ).toEqual([
      'shell.switcher.database',
      'shell.switcher.code',
      'shell.switcher.sites',
      'shell.switcher.review',
      'shell.switcher.deploy',
    ]);
    ctrlAlt('2', 'Digit2');
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('code');
    expect(byTestId('shell.switcher.code')?.getAttribute('aria-current')).toBe('page');
    ctrlAlt('1', 'Digit1');
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('database');
  });

  it("shows the workbench as the applet's view", async () => {
    app = await mountAll();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'code' });
    expect(await waitFor('code.workbench')).not.toBeNull();
    expect(byTestId('shell.applet.code')).not.toBeNull();
    expect(document.querySelector('h1')?.textContent).toBe(`${brand.name} ${appletName('code')}`);
  });

  it('titles itself from brand.json', () => {
    const i18n = createShellI18n(discoverFeatureLocales());
    expect(i18n.global.t('code.title')).toBe(appletTitle('code'));
    expect(i18n.global.t('code.fullTitle')).toBe(`${brand.name} ${appletName('code')}`);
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

/** 'code.grid.copy' → ['code.grid', 'code']. */
const ancestors = (key: string): string[] =>
  key
    .split('.')
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join('.'))
    .filter((path) => path.includes('.'));

describe('the code applet’s text', () => {
  const strings = [...leaves(appletCatalog), ...leaves(featureCatalog)];
  // The query lens's pure functions moved to shared/lens (WP 13.20e prep), where its summary still writes this applet's
  // `code.lens.summary.*` keys: they are its text too.
  const text = [...sources(appletRoot), ...sources(path.resolve(appletRoot, '../../shared/lens'))]
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  /** Keys built at run time (`code.outcome.${outcome}`): every key under such a prefix counts as used. */
  const dynamic = [...text.matchAll(/`(code\.[a-zA-Z.]*\.)\$\{/g)].map((m) => m[1] ?? '');
  /** Setting keys the applet's settings section lists. */
  const settingKeys = [...text.matchAll(/keys: \[([^\]]*)\]/g)].flatMap((m) =>
    [...(m[1] ?? '').matchAll(/'([^']+)'/g)].map((k) => k[1] ?? ''),
  );

  it('uses every key of both catalogs', () => {
    const unused = strings
      .map(([key]) => key)
      .filter(
        (key) =>
          !text.includes(`'${key}'`) &&
          !dynamic.some((prefix) => key.startsWith(prefix)) &&
          // A subtree named whole ('code.grid', for the grid's labels).
          !ancestors(key).some((path) => text.includes(`'${path}'`)) &&
          // The Settings section's labels for this applet's setting keys (settings.setting.<key>.label).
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
