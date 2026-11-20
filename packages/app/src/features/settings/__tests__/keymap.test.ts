import { appletName, type BrandAppletId } from '@suite/brand';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import databaseApplet from '#app/applets/database/applet';
import { formatChord, parseChord, specFor } from '#app/services/keybindings';
import { calls, fixtureCatalog, fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import { labsApplet, labsCatalog, labsFeature } from '#app/shell/__tests__/fixtures/labs';
import { mountTestApp, openMenu, type TestApp } from '#app/shell/__tests__/harness';
import {
  discoverApplets,
  discoverFeatureLocales,
  discoverFeatures,
  type FeatureEntry,
} from '#app/shell/registry';
import { defineFeature } from '#app/shell/types';
import settingsFeature from '../feature';
import settingsCatalog from '../locales/en.json';
import { specFromEvent } from '../composables/keymap';
import {
  byTestId,
  fakePreload,
  key,
  mountSettingsApp,
  openSettings,
  resetDocument,
  settle,
  waitFor,
} from './helpers';

// WP 2.7 item 4 and acceptance criterion 3: the keymap editor.

let app: TestApp | null = null;
beforeEach(() => {
  calls.length = 0;
});
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
});

const event = (init: Partial<KeyboardEvent> & { key: string }): KeyboardEvent =>
  ({ code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init }) as KeyboardEvent;

describe('specFromEvent', () => {
  it('writes the platform primary modifier as Mod, so a binding works on every platform', () => {
    expect(specFromEvent(event({ key: 'k', code: 'KeyK', ctrlKey: true, altKey: true }), 'linux')).toBe(
      'Mod+Alt+K',
    );
    expect(specFromEvent(event({ key: 'P', code: 'KeyP', metaKey: true, shiftKey: true }), 'darwin')).toBe(
      'Mod+Shift+P',
    );
    expect(specFromEvent(event({ key: 'k', code: 'KeyK', ctrlKey: true }), 'darwin')).toBe('Ctrl+K');
    expect(specFromEvent(event({ key: ',', code: 'Comma', ctrlKey: true }), 'win32')).toBe('Mod+,');
    expect(specFromEvent(event({ key: 'F5', code: 'F5' }), 'linux')).toBe('F5');
    expect(specFromEvent(event({ key: 'ArrowUp', code: 'ArrowUp', altKey: true }), 'linux')).toBe('Alt+Up');
  });

  it('waits for a key that is not a modifier', () => {
    expect(specFromEvent(event({ key: 'Control', ctrlKey: true }), 'linux')).toBeNull();
    expect(specFromEvent(event({ key: 'Shift', shiftKey: true }), 'darwin')).toBeNull();
  });

  it('round-trips through the shell keymap and shows ⌘⌥⇧ on macOS, Ctrl+Alt+Shift elsewhere', () => {
    const mac = parseChord('Mod+Alt+Shift+K', 'darwin');
    const linux = parseChord('Mod+Alt+Shift+K', 'linux');
    expect(mac && formatChord(mac, 'darwin')).toBe('⌥⇧⌘K');
    expect(linux && formatChord(linux, 'linux')).toBe('Ctrl+Alt+Shift+K');
    const spec = specFromEvent(event({ key: 'k', code: 'KeyK', metaKey: true, altKey: true }), 'darwin');
    expect(spec).toBe('Mod+Alt+K');
    expect(parseChord(spec ?? '', 'darwin')).toMatchObject({ meta: true, alt: true, key: 'k' });
  });
});

const row = (id: string, part?: string): HTMLElement | null =>
  byTestId(part === undefined ? `settings.keymap.row.${id}` : `settings.keymap.row.${id}.${part}`);

async function openKeymap(a: TestApp): Promise<void> {
  await openSettings(a, 'keymap');
  await waitFor('settings.keymap.search');
}

/** Presses a combination in the open recorder. */
async function press(init: KeyboardEventInit & { code?: string }): Promise<void> {
  const recorder = await waitFor('settings.keymap.recorder');
  recorder.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  await settle();
}

/** Starts recording for a command (a click on its shortcut) and presses a combination in the recorder. */
async function record(id: string, init: KeyboardEventInit & { code?: string }): Promise<void> {
  byTestId(`settings.keymap.${id}.record`)?.click();
  await press(init);
}

/** Picks an item of a row's ··· menu: `unbind` or `reset`. */
async function rowMenu(id: string, item: 'unbind' | 'reset'): Promise<void> {
  await openMenu(`settings.keymap.${id}.more`);
  byTestId(`settings.keymap.${id}.${item}`)?.click();
  await settle();
}

describe('keymap editor', () => {
  it('says how to change a shortcut, in one short line (Settings v2)', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    const description = byTestId('settings.page.description')?.textContent ?? '';
    expect(description).toBe('Click one to change it');
  });

  it('tints the row being recorded blue, with the recorder in a blue outline (Settings v2)', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    byTestId('settings.keymap.fixture.hello.record')?.click();
    await settle();
    expect(byTestId('settings.keymap.row.fixture.hello')?.className).toContain('bg-info-soft');
    expect(byTestId('settings.keymap.recorder')?.className).toContain('border-info');
  });

  it('lists every registered command under its category, with its binding, and marks a custom one', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    expect(document.querySelectorAll('[data-testid^="settings.keymap.row."][data-command]').length).toBe(
      app.shell.registry.commands.size,
    );
    // UI-13 (board SetShortcuts): a small heading per category over its rows.
    const group = row('fixture.hello')?.closest('[data-testid^="settings.keymap.group."]');
    expect(group?.querySelector('h3')?.textContent).toContain('Fixture');
    // A heading is just its words (UI design pass, "Icon tiles: only where they carry meaning").
    expect(group?.querySelector('h3 svg, h3 [data-slot="icon-tile"]')).toBeNull();
    // Settings v2: each category is a card.
    expect(group?.getAttribute('data-slot')).toBe('card');
    expect(row('fixture.hello', 'title')?.textContent).toContain('Say hello');
    expect(row('fixture.hello', 'binding')?.textContent).toContain('Ctrl+Alt+H');
    expect(row('fixture.hello', 'source')).toBeNull();
    expect(row('app.toggleTheme', 'binding')?.textContent).toContain('Not bound');
  });

  it('names the applet each Switch applet row goes to, one row per applet', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    const applets = app.shell.registry.applets.map((applet) => applet.id as BrandAppletId);
    const titles = applets.map((_, i) => row(`app.switchApplet${i + 1}`, 'title')?.textContent?.trim());
    expect(titles).toEqual(applets.map((id) => `Switch to ${appletName(id)}`));
    // No row for a number with no applet (hunt 5, design question 6).
    expect(row(`app.switchApplet${applets.length + 1}`)).toBeNull();
  });

  it('draws a binding as a keycap', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    expect(row('fixture.hello', 'binding')?.querySelector('kbd')?.textContent).toContain('Ctrl+Alt+H');
    expect(row('app.toggleTheme', 'binding')?.querySelector('kbd')).toBeNull();
  });

  it('searches by command and by key', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    const search = byTestId('settings.keymap.search') as HTMLInputElement;
    search.value = 'say hello';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(row('fixture.hello')).not.toBeNull();
    expect(row('app.toggleSidebar')).toBeNull();
    search.value = 'ctrl+b';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(row('app.toggleSidebar')).not.toBeNull();
    expect(row('fixture.hello')).toBeNull();
  });

  it('rebinds by recording, and the new shortcut works everywhere at once (criterion 3)', async () => {
    const { preload, models } = fakePreload();
    app = await mountSettingsApp({ preload });
    await openKeymap(app);
    await record('fixture.hello', { key: 'k', code: 'KeyK', ctrlKey: true, altKey: true });
    const overrides = app.shell.settings.get('keymap.overrides');
    expect(overrides).toEqual({ 'fixture.hello': { key: 'Mod+Alt+K' } });
    expect(row('fixture.hello', 'binding')?.textContent).toContain('Ctrl+Alt+K');
    expect(row('fixture.hello', 'source')?.textContent).toContain('Custom');
    // Recording didn't run anything.
    expect(calls).toEqual([]);

    // The keyboard.
    // The keyboard: global chords fire while settings is open.
    key('k', { code: 'KeyK', ctrlKey: true, altKey: true });
    await settle();
    expect(calls).toEqual([{ command: 'fixture.hello', source: 'keybinding' }]);
    // The native menu, through the menu model.
    await settle(150);
    const view = models.at(-1)?.menus.find((m) => m.id === 'app.view');
    expect(view?.items).toContainEqual(
      expect.objectContaining({ commandId: 'fixture.hello', accelerator: 'CmdOrCtrl+Alt+K' }),
    );
    // The palette.
    app.shell.palette.value = true;
    expect((await waitFor('shared.shortcut.fixture.hello')).textContent).toBe('Ctrl+Alt+K');
    // The SQL editor takes `keymap` as command id → spec text (WP 2.3 passes specFor(override)).
    const override = overrides['fixture.hello'];
    expect(override && specFor(override, 'linux')).toBe('Mod+Alt+K');
  });

  it('says what a clashing combination runs already, and moves it only when it is pressed again (board SetShortcuts)', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    await record('fixture.hello', { key: 'b', code: 'KeyB', ctrlKey: true });
    const conflict = await waitFor('settings.keymap.conflict');
    expect(conflict.textContent).toContain('Ctrl+B already runs Toggle sidebar.');
    expect(conflict.textContent).toContain('Pressing it again here moves it to Say hello.');
    expect(app.shell.settings.get('keymap.overrides')).toEqual({});
    // Still recording: the same keys again move the shortcut.
    await press({ key: 'b', code: 'KeyB', ctrlKey: true });
    expect(app.shell.settings.get('keymap.overrides')).toEqual({
      'fixture.hello': { key: 'Mod+B' },
      'app.toggleSidebar': null,
    });
    expect(app.shell.keymap.value.conflicts()).toEqual([]);
    expect(byTestId('settings.keymap.recorder')).toBeNull();
    expect(byTestId('settings.keymap.conflict')).toBeNull();
  });

  it('cancels a clash with Cancel, changing nothing', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    await record('fixture.hello', { key: 'b', code: 'KeyB', ctrlKey: true });
    await waitFor('settings.keymap.conflict');
    byTestId('settings.keymap.recordCancel')?.click();
    await settle();
    expect(byTestId('settings.keymap.recorder')).toBeNull();
    expect(byTestId('settings.keymap.conflict')).toBeNull();
    expect(app.shell.settings.get('keymap.overrides')).toEqual({});
  });

  it('shows existing conflicts on both rows and resolves one by keeping a command', async () => {
    app = await mountSettingsApp();
    await app.shell.settings.set('keymap.overrides', { 'fixture.hello': { key: 'Mod+B' } });
    await openKeymap(app);
    expect(row('fixture.hello', 'conflict')?.textContent).toContain('Toggle sidebar');
    expect(row('app.toggleSidebar', 'conflict')?.textContent).toContain('Say hello');
    byTestId('settings.keymap.fixture.hello.keep')?.click();
    await settle();
    expect(app.shell.settings.get('keymap.overrides')).toEqual({
      'fixture.hello': { key: 'Mod+B' },
      'app.toggleSidebar': null,
    });
    expect(row('fixture.hello', 'conflict')).toBeNull();
  });

  // UI clarity audit 2, item 3: a shortcut shared with a command of another applet isn't a conflict, and Keep it
  // for… never unbinds a command of another applet.
  it('says a shortcut shared with another applet doesn’t clash, and offers no Keep', async () => {
    const databaseBench: FeatureEntry = {
      applet: 'database',
      feature: defineFeature({
        id: 'db-bench',
        commands: [
          {
            id: 'dbBench.run',
            title: 'fixture.hello',
            keybinding: { key: 'Mod+Alt+L' },
            run: () => undefined,
          },
        ],
      }),
    };
    app = await mountTestApp({
      applets: [databaseApplet, labsApplet],
      features: [settingsFeature, fixtureFeature, labsFeature, databaseBench],
      catalogs: [settingsCatalog, fixtureCatalog, labsCatalog],
    });
    expect(app.shell.keymap.value.conflicts()).toEqual([]);
    await openKeymap(app);
    expect(row('labsBench.run', 'conflict')).toBeNull();
    expect(byTestId('settings.keymap.labsBench.run.keep')).toBeNull();
    expect(row('labsBench.run', 'shared')?.textContent).toContain('Also Ctrl+Alt+L for Say hello');
    expect(row('dbBench.run', 'shared')?.textContent).toContain('Run the bench');
  });

  it('shows no conflict on a clean install', async () => {
    app = await mountTestApp({
      applets: discoverApplets(),
      features: discoverFeatures(),
      catalogs: discoverFeatureLocales(),
    });
    expect(app.shell.keymap.value.conflicts()).toEqual([]);
  });

  // The review of #563: a binding the user made clashes wherever the scopes overlap, even when both commands have a
  // `when`, because the key runs only the first enabled one.
  it('flags a binding the user made against a default whose applet overlaps, whatever the `when`', async () => {
    app = await mountTestApp({
      applets: discoverApplets(),
      features: discoverFeatures(),
      catalogs: discoverFeatureLocales(),
      settings: {
        'keymap.overrides': { 'query.cancel': { key: 'Mod+Enter' }, 'app.closeTab': { key: 'Mod+R' } },
      },
    });
    const keymap = app.shell.keymap.value;
    expect(keymap.clashing('query.cancel')).toContain('query.run');
    expect(keymap.clashing('app.closeTab')).toContain('tableBrowser.refresh');
    expect(keymap.clashing('query.run')).toContain('query.cancel');
  });

  it('cancels recording with Escape without closing settings', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    await record('fixture.hello', { key: 'Escape', code: 'Escape' });
    await settle(20);
    expect(byTestId('settings.keymap.recorder')).toBeNull();
    expect(byTestId('settings.view')).not.toBeNull();
    expect(app.shell.settings.get('keymap.overrides')).toEqual({});
  });

  it('unbinds, resets one and resets all', async () => {
    app = await mountSettingsApp();
    await openKeymap(app);
    await rowMenu('fixture.hello', 'unbind');
    expect(app.shell.settings.get('keymap.overrides')).toEqual({ 'fixture.hello': null });
    expect(row('fixture.hello', 'binding')?.textContent).toContain('Not bound');
    expect(row('fixture.hello', 'source')?.textContent).toContain('Custom');

    await rowMenu('fixture.hello', 'reset');
    expect(app.shell.settings.get('keymap.overrides')).toEqual({});
    expect(row('fixture.hello', 'binding')?.textContent).toContain('Ctrl+Alt+H');

    await record('fixture.hello', { key: 'k', code: 'KeyK', ctrlKey: true, altKey: true });
    await rowMenu('app.toggleSidebar', 'unbind');
    await openMenu('settings.keymap.more');
    byTestId('settings.keymap.resetAll')?.click();
    (await waitFor('shell.dialog.confirm')).click();
    await settle(10);
    expect(app.shell.settings.get('keymap.overrides')).toEqual({});
  });
});
