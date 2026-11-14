import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { appletName, appletTitle, brand } from '@suite/brand';
import { afterEach, describe, expect, it } from 'vitest';

import appletCatalog from '#app/applets/deploy/locales/en.json';
import { createShellI18n } from '#app/i18n';
import featureCatalog from '../locales/en.json';
import { byTestId, mountDeploy, settle, waitFor, type TestApp } from './helpers';

// WP 15.5 (deploy applet design §4.1): the deploy applet is at 5 on the rail, after review (coordinator, 2026-10-20)
// and before monitor (WP 16.7), and ⌥⌘5 shows it from anywhere; its view is the workbench; its text is all in its
// two catalogs, every key used, no display name written.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the deploy applet', () => {
  it('shows on the rail after the applets before it, and ⌥⌘5 switches to it', async () => {
    app = await mountDeploy();
    const ids = app.shell.registry.applets.map((a) => a.id);
    expect(ids.indexOf('deploy')).toBe(ids.indexOf('review') + 1);
    // Mod is Ctrl in happy-dom (its user agent isn't a Mac). ⌥⌘5 is the fifth applet once review joins the rail.
    const digit = String(ids.indexOf('deploy') + 1);
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: digit,
        code: `Digit${digit}`,
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('deploy');
    expect(await waitFor('deploy.workbench')).not.toBeNull();
    expect(byTestId('shell.applet.deploy')).not.toBeNull();
    expect(document.querySelector('h1')?.textContent).toBe(`${brand.name} ${appletName('deploy')}`);
  });

  it('titles itself from brand.json', async () => {
    const { discoverFeatureLocales } = await import('#app/shell/registry');
    const i18n = createShellI18n(discoverFeatureLocales());
    expect(i18n.global.t('deploy.title')).toBe(appletTitle('deploy'));
    expect(i18n.global.t('deploy.fullTitle')).toBe(`${brand.name} ${appletName('deploy')}`);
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

describe('the deploy applet’s text', () => {
  const strings = [...leaves(appletCatalog), ...leaves(featureCatalog)];
  const text = sources(appletRoot)
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  /** Keys built at run time (`deploy.state.${state}`): every key under such a prefix counts as used. */
  const dynamic = [...text.matchAll(/`(deploy\.[a-zA-Z.]*\.)\$\{/g)].map((m) => m[1] ?? '');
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
          !settingKeys.some((setting) => key.startsWith(`settings.setting.${setting}.`)),
      );
    expect(unused).toEqual([]);
  });

  it('never writes the product or an applet name', () => {
    const names = [brand.name, ...Object.values(brand.applets).map((applet) => applet.name)];
    const named = strings.filter(([, value]) => names.some((name) => value.includes(name)));
    expect(named).toEqual([]);
  });
});
