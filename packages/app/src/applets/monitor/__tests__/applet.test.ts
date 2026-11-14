import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { appletName, appletTitle, brand } from '@suite/brand';
import { afterEach, describe, expect, it } from 'vitest';

import appletCatalog from '#app/applets/monitor/locales/en.json';
import overviewCatalog from '#app/applets/monitor/features/monitor-overview/locales/en.json';
import serversCatalog from '#app/applets/monitor/features/monitor-servers/locales/en.json';
import settingsCatalog from '#app/applets/monitor/features/monitor-settings/locales/en.json';
import { createShellI18n } from '#app/i18n';
import { byTestId, mountMonitor, settle, waitFor, type TestApp } from './helpers';

// WP 16.7 (monitor applet design §5.1, §5.6): the monitor applet is last on the rail, at 6 after deploy, and ⌥⌘6
// shows it from anywhere; its view is the overview; its text is all in its four catalogs, every key used, no display
// name written.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the monitor applet', () => {
  it('shows on the rail after deploy, and ⌥⌘6 switches to it', async () => {
    app = await mountMonitor();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    const ids = app.shell.registry.applets.map((a) => a.id);
    expect(ids.at(-1)).toBe('monitor');
    expect(ids.indexOf('monitor')).toBe(ids.indexOf('deploy') + 1);
    // Mod is Ctrl in happy-dom (its user agent isn't a Mac).
    const digit = String(ids.indexOf('monitor') + 1);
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
    expect(app.shell.workspace.activeApplet).toBe('monitor');
    expect(await waitFor('monitor.view')).not.toBeNull();
    expect(byTestId('shell.applet.monitor')).not.toBeNull();
    expect(document.querySelector('h1')?.textContent).toBe(`${brand.name} ${appletName('monitor')}`);
  });

  it('titles itself from brand.json', async () => {
    const { discoverFeatureLocales } = await import('#app/shell/registry');
    const i18n = createShellI18n(discoverFeatureLocales());
    expect(i18n.global.t('monitor.title')).toBe(appletTitle('monitor'));
    expect(i18n.global.t('monitor.fullTitle')).toBe(`${brand.name} ${appletName('monitor')}`);
  });
});

// The applet's own text: its catalogs, read as files.
const here = path.dirname(fileURLToPath(import.meta.url));
const appletRoot = path.resolve(here, '..');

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

describe('the monitor applet’s text', () => {
  const strings = [appletCatalog, overviewCatalog, serversCatalog, settingsCatalog].flatMap((catalog) =>
    leaves(catalog),
  );
  const text = sources(appletRoot)
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  /** Keys built at run time (`monitor.state.${key}`): every key under such a prefix counts as used. */
  const dynamic = [...text.matchAll(/`(monitor\.[a-zA-Z.]*\.)\$\{/g)].map((m) => m[1] ?? '');
  /** Setting keys the applet's settings sections list. */
  const settingKeys = [...text.matchAll(/keys: \[([^\]]*)\]/g)].flatMap((m) =>
    [...(m[1] ?? '').matchAll(/'([^']+)'/g)].map((k) => k[1] ?? ''),
  );

  it('uses every key of its catalogs', () => {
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
