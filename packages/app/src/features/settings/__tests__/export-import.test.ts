import {
  DEFAULT_SAFETY_LADDER,
  defaultSettings,
  NON_PORTABLE_SETTINGS,
  type SettingKey,
  type Settings,
} from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { exportSettings, importChanges, parseSettingsFile } from '../composables/export-import';
import { byTestId, mountSettingsApp, openSettings, resetDocument, settle, waitFor } from './helpers';

// WP 2.7 item 5 and acceptance criterion 5: settings export and import as JSON.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
  vi.restoreAllMocks();
});

const changed = (): Settings => ({
  ...defaultSettings(),
  'appearance.theme': 'dark',
  'grid.nullText': '∅',
  'keymap.overrides': { 'app.toggleSidebar': null },
});

describe('export and import, as data', () => {
  // UI clarity follow-ups from #535: the export is the whole settings object, this computer's own settings included,
  // and the import sets those aside (NON_PORTABLE_SETTINGS), with their values, for the preview to list.
  it("exports the whole settings object; reading it back sets this computer's own settings aside", () => {
    const settings = {
      ...changed(),
      'shell.editorCommand': 'code {path}',
      'privacy.logLevel': 'debug' as const,
    };
    const text = exportSettings(settings);
    const file = JSON.parse(text) as { settings: Settings };
    expect(Object.keys(file).sort()).toEqual(['format', 'settings', 'version']);
    expect(file.settings).toEqual(settings);
    const result = parseSettingsFile(text);
    if (!result.ok) throw new Error('not parsed');
    const own = new Set<string>(NON_PORTABLE_SETTINGS);
    expect(Object.keys(result.settings).sort()).toEqual(
      Object.keys(settings)
        .filter((k) => !own.has(k))
        .sort(),
    );
    expect(result.settings['appearance.theme']).toBe('dark');
    expect(Object.keys(result.skipped).sort()).toEqual([...NON_PORTABLE_SETTINGS].sort());
    expect(result.skipped['shell.editorCommand']).toBe('code {path}');
  });

  it('accepts a file with only some keys', () => {
    const text = JSON.stringify({ format: 'suite.settings', version: 1, settings: { 'grid.pageSize': 500 } });
    expect(parseSettingsFile(text)).toEqual({ ok: true, settings: { 'grid.pageSize': 500 }, skipped: {} });
  });

  // Review of #537: a setting the import skips anyway can't fail it, even with a value the schema no longer takes.
  it('skips a setting specific to this computer without checking its value', () => {
    const text = JSON.stringify({
      format: 'suite.settings',
      version: 1,
      settings: { 'grid.pageSize': 500, 'privacy.logLevel': 'chatty', 'code.phpBinary': 42 },
    });
    expect(parseSettingsFile(text)).toEqual({
      ok: true,
      settings: { 'grid.pageSize': 500 },
      skipped: { 'privacy.logLevel': 'chatty', 'code.phpBinary': 42 },
    });
  });

  it('rejects invalid files with an explanation', () => {
    const reason = (text: string): string => {
      const result = parseSettingsFile(text);
      return result.ok
        ? ''
        : `${result.reason.code} ${'detail' in result.reason ? result.reason.detail : ''}`;
    };
    expect(reason('{nope')).toBe('notJson ');
    expect(reason(JSON.stringify({ hello: 1 }))).toBe('notSettings ');
    expect(reason(JSON.stringify({ format: 'suite.settings', version: 2, settings: {} }))).toBe('version 2');
    expect(
      reason(
        JSON.stringify({ format: 'suite.settings', version: 1, settings: { 'appearance.uiFontSize': 99 } }),
      ),
    ).toBe('invalidValue appearance.uiFontSize');
    expect(reason(JSON.stringify({ format: 'suite.settings', version: 1, settings: { 'no.such': 1 } }))).toBe(
      'unknownKey no.such',
    );
  });
});

describe('import changes', () => {
  it('lists each changed value, old and new, down to the field, with safety settings first and flagged', () => {
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER);
    ladder.production.write = 'allow';
    const changes = importChanges(defaultSettings(), {
      'grid.nullText': '∅',
      'grid.pageSize': 1000,
      'safety.ladder': ladder,
    });
    expect(changes).toEqual([
      { key: 'safety.ladder', path: 'production.write', before: 'preview', after: 'allow', safety: true },
      { key: 'grid.nullText', path: '', before: 'NULL', after: '∅', safety: false },
    ]);
  });

  it('flags the transaction confirm as a safety setting, before the rest', () => {
    const changes = importChanges(defaultSettings(), {
      'grid.nullText': '∅',
      'query.confirmCloseWithTransaction': false,
    });
    expect(changes.map((c) => [c.key, c.safety])).toEqual([
      ['query.confirmCloseWithTransaction', true],
      ['grid.nullText', false],
    ]);
  });

  it('shows a removed record entry as gone', () => {
    const current = { ...defaultSettings(), 'keymap.overrides': { 'app.toggleSidebar': null } };
    expect(importChanges(current, { 'keymap.overrides': {} })).toEqual([
      { key: 'keymap.overrides', path: 'app.toggleSidebar', before: null, after: undefined, safety: false },
    ]);
  });
});

/** Stubs the download and returns what was saved. */
function captureDownload(): { text(): Promise<string>; name(): string } {
  let blob: Blob | null = null;
  let name = '';
  vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => {
    blob = value as Blob;
    return 'blob:settings';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    name = this.download;
  });
  return { text: () => (blob ? blob.text() : Promise.resolve('')), name: () => name };
}

async function importText(text: string): Promise<void> {
  const input = (await waitFor('settings.import.file')) as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new File([text], 'settings.json', { type: 'application/json' })],
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(20);
}

describe('export and import, in the view', () => {
  it('round-trips through a file', async () => {
    app = await mountSettingsApp();
    await app.shell.settings.set('grid.nullText', '∅');
    await app.shell.settings.set('appearance.theme', 'dark');
    await openSettings(app);
    const download = captureDownload();
    byTestId('settings.export')?.click();
    await settle();
    expect(download.name()).toMatch(/settings\.json$/);
    const text = await download.text();

    await app.shell.core.client.settings.reset({});
    await settle();
    expect(app.shell.settings.get('grid.nullText')).toBe('NULL');
    await importText(text);
    await waitFor('settings.import.preview');
    byTestId('settings.import.apply')?.click();
    await settle(20);
    expect(app.shell.settings.get('grid.nullText')).toBe('∅');
    expect(app.shell.settings.get('appearance.theme')).toBe('dark');
    expect(byTestId('settings.import.error')).toBeNull();
  });

  it('previews every change, safety settings first, and applies nothing until Apply', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    expect(byTestId('settings.import')?.textContent).toContain('Import settings…');
    const before = await app.shell.core.client.settings.get();
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER);
    ladder.production.write = 'allow';
    const text = JSON.stringify({
      format: 'suite.settings',
      version: 1,
      settings: { 'grid.nullText': '∅', 'safety.ladder': ladder },
    });
    await importText(text);
    const preview = await waitFor('settings.import.preview');
    const rows = [...preview.querySelectorAll('[data-testid^="settings.import.change."]')];
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'settings.import.change.safety.ladder.production.write',
      'settings.import.change.grid.nullText',
    ]);
    expect(rows[0]?.textContent).toContain('preview');
    expect(rows[0]?.textContent).toContain('allow');
    expect(byTestId('settings.import.safety.safety.ladder.production.write')).not.toBeNull();
    expect(byTestId('settings.import.safety.grid.nullText')).toBeNull();
    expect(await app.shell.core.client.settings.get()).toEqual(before);

    byTestId('settings.import.cancel')?.click();
    await settle(20);
    expect(byTestId('settings.import.preview')).toBeNull();
    expect(await app.shell.core.client.settings.get()).toEqual(before);

    await importText(text);
    await waitFor('settings.import.preview');
    byTestId('settings.import.apply')?.click();
    await settle(20);
    expect(app.shell.settings.get('grid.nullText')).toBe('∅');
    expect(app.shell.settings.get('safety.ladder').production.write).toBe('allow');
  });

  // Hunt 5, F16: the preview read "Size · 16 · 18" for the editor's font size, and themes by their ids.
  it('names a setting so it reads outside its page, and a theme by its name', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    await importText(
      JSON.stringify({
        format: 'suite.settings',
        version: 1,
        settings: { 'editor.fontSize': 18, 'appearance.darkTheme': 'dracula' },
      }),
    );
    await waitFor('settings.import.preview');
    const cells = (id: string): string[] =>
      [...(byTestId(`settings.import.change.${id}`)?.querySelectorAll('td') ?? [])].map(
        (cell) => cell.textContent?.trim() ?? '',
      );
    expect(cells('editor.fontSize')[0]).toBe('Editor font size');
    await settle(20);
    expect(cells('appearance.darkTheme')).toEqual(['Dark theme', 'Graphite', 'Dracula-style']);
  });

  it('lists the program paths and other settings specific to this computer as not imported, and keeps them', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    const before = await app.shell.core.client.settings.get();
    await importText(
      JSON.stringify({
        format: 'suite.settings',
        version: 1,
        settings: {
          'grid.nullText': '∅',
          'shell.editorCommand': 'evil {path}',
          'code.phpBinary': '/tmp/php',
          // The same value as now: nothing to list.
          'privacy.logLevel': before['privacy.logLevel'],
        },
      }),
    );
    const preview = await waitFor('settings.import.preview');
    expect(preview.querySelectorAll('[data-testid^="settings.import.change."]')).toHaveLength(1);
    const skipped = await waitFor('settings.import.skipped');
    expect(skipped.textContent).toContain('Not imported: specific to each computer');
    const keys = (['shell.editorCommand', 'code.phpBinary', 'privacy.logLevel'] as SettingKey[]).map((key) =>
      byTestId(`settings.import.skipped.${key}`),
    );
    expect(keys[0]).not.toBeNull();
    expect(keys[1]).not.toBeNull();
    expect(keys[2]).toBeNull();
    expect(skipped.textContent).not.toContain('evil');

    byTestId('settings.import.apply')?.click();
    await settle(20);
    expect(app.shell.settings.get('grid.nullText')).toBe('∅');
    expect(app.shell.settings.get('shell.editorCommand')).toBe(before['shell.editorCommand']);
    expect(app.shell.settings.get('code.phpBinary')).toBe(before['code.phpBinary']);
  });

  it('a file that differs only in settings specific to this computer changes nothing and says so', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    const before = await app.shell.core.client.settings.get();
    const toast = vi.spyOn(app.shell.toasts, 'show');
    await importText(
      JSON.stringify({ format: 'suite.settings', version: 1, settings: { 'code.phpBinary': '/tmp/php' } }),
    );
    expect(byTestId('settings.import.preview')).toBeNull();
    expect(toast.mock.calls[0]?.[0].reason).toContain('1 setting specific to this computer');
    expect(await app.shell.core.client.settings.get()).toEqual(before);
  });

  it('shows hidden characters from the file as escapes', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    await importText(
      JSON.stringify({
        format: 'suite.settings',
        version: 1,
        settings: {
          'grid.nullText': 'NU\u202eLL',
          'keymap.overrides': { 'app.\u200ftoggleSidebar': null },
        },
      }),
    );
    const preview = await waitFor('settings.import.preview');
    expect(preview.textContent).toContain('NU\\u{202E}LL');
    expect(preview.textContent).toContain('app.\\u{200F}toggleSidebar');
    expect(preview.textContent).not.toMatch(/[\u202e\u200f]/);
  });

  it('rejects an invalid file, explains why and changes nothing', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    const before = await app.shell.core.client.settings.get();
    await importText(
      JSON.stringify({
        format: 'suite.settings',
        version: 1,
        settings: { 'grid.nullText': 'x', 'appearance.uiFontSize': 99 },
      }),
    );
    expect((await waitFor('settings.import.error')).textContent).toContain('appearance.uiFontSize');
    expect(await app.shell.core.client.settings.get()).toEqual(before);
  });
});
