import { defaultSettings, type Settings } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '../../../shell/__tests__/harness';
import { exportSettings, parseSettingsFile } from '../composables/export-import';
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
  it('exports the settings object and nothing else, and reads it back', () => {
    const text = exportSettings(changed());
    const file = JSON.parse(text) as { settings: Settings };
    expect(Object.keys(file).sort()).toEqual(['format', 'settings', 'version']);
    expect(file.settings).toEqual(changed());
    expect(parseSettingsFile(text)).toEqual({ ok: true, settings: changed() });
  });

  it('accepts a file with only some keys', () => {
    const text = JSON.stringify({ format: 'suite.settings', version: 1, settings: { 'grid.pageSize': 500 } });
    expect(parseSettingsFile(text)).toEqual({ ok: true, settings: { 'grid.pageSize': 500 } });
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
    expect(app.shell.settings.get('grid.nullText')).toBe('∅');
    expect(app.shell.settings.get('appearance.theme')).toBe('dark');
    expect(byTestId('settings.import.error')).toBeNull();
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
