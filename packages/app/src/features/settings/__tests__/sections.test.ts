import { defaultSettings } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import { connectionsSection } from '../sections/connections';
import { appearanceSection } from '../sections/appearance';
import { editorSection } from '../sections/editor';
import { generalSection } from '../sections/general';
import { gridSection } from '../sections/grid';
import { historySection } from '../sections/history';
import {
  byTestId,
  mountSettingsApp,
  openSettings,
  resetDocument,
  settle,
  typeInto,
  waitFor,
} from './helpers';

// WP 2.7 items 2–3 and acceptance criterion 2: schema-driven controls and the sections this feature owns.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
});

const row = (key: string, part?: string): HTMLElement | null =>
  byTestId(part === undefined ? `settings.setting.${key}` : `settings.setting.${key}.${part}`);

/** A section the way WP 2.5 and 2.6 contribute theirs: keys only. */
const othersFeature = defineFeature({
  id: 'others',
  settingsSections: [
    {
      id: 'others',
      title: 'others.title',
      order: 90,
      group: 'you',
      // protection.confirmTags is retired (no section shows it), but it is still the schema's list of an enum.
      keys: ['transfer.toolPaths', 'safety.defaultLevels', 'protection.confirmTags'],
    },
  ],
});

describe('owned sections', () => {
  it('hold the keys the work package lists', () => {
    expect(appearanceSection.keys).toEqual([
      'appearance.theme',
      'appearance.shape',
      'appearance.density',
      'appearance.uiFontSize',
      'appearance.reducedMotion',
    ]);
    expect(generalSection.keys).toEqual([
      // WP 5.22: the interface language, first.
      'general.language',
      'startup.restoreTabs',
      'query.confirmCloseWithTransaction',
      'updates.autoCheck',
      'updates.channel',
      // Suite principles F4 (WP 11.4).
      'shell.editorCommand',
      'notifications.os',
      'timeline.retention',
    ]);
    expect(editorSection.keys).toEqual([
      'editor.fontFamily',
      'editor.fontSize',
      'editor.tabSize',
      'editor.lineNumbers',
      'editor.wordWrap',
      'editor.autocomplete',
      // WP 10.3 (SQL-16): Default or Vim.
      'editor.keyBindings',
      'editor.formatKeywordCase',
      // How statements run belongs with the editor, not the grid (#74).
      'query.stopOnError',
      'query.statementTimeoutSeconds',
    ]);
    expect(gridSection.keys).toEqual([
      'grid.fontFamily',
      'grid.fontSize',
      'grid.nullText',
      'grid.pageSize',
      'grid.rowNumbers',
      'grid.alternateRows',
      'query.maxResultRows',
    ]);
    expect(connectionsSection.keys).toEqual([
      'connections.connectTimeoutSeconds',
      'connections.sshKeepaliveSeconds',
      'connections.maxSessions',
    ]);
    expect(historySection.keys).toEqual(['history.retentionDays', 'history.maxEntries']);
  });

  it('fold only their own keys under "More" (UI design pass §2)', () => {
    for (const section of [generalSection, editorSection, gridSection, connectionsSection])
      for (const key of section.more ?? []) expect(section.keys, `${section.id}: ${key}`).toContain(key);
  });

  it("are on {applet.database}'s page when they are about databases", () => {
    expect([gridSection, connectionsSection, historySection].map((s) => s.applet)).toEqual([
      'database',
      'database',
      'database',
    ]);
    expect([generalSection, appearanceSection, editorSection].map((s) => s.group)).toEqual([
      'you',
      'you',
      'you',
    ]);
  });

  it('puts Appearance directly after General', () => {
    expect(appearanceSection.id).toBe('appearance');
    expect(appearanceSection.title).toBe('settings.section.appearance');
    expect(appearanceSection.order).toBeGreaterThan(generalSection.order);
    expect(appearanceSection.order).toBeLessThan(editorSection.order);
  });

  it('draws the theme cards, shape cards and custom-theme actions in Appearance, not General', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'appearance');
    await waitFor('settings.themes.light');
    expect(byTestId('settings.themes.dark')).not.toBeNull();
    expect(byTestId('settings.shape.crisp')).not.toBeNull();
    expect(byTestId('settings.shape.soft')).not.toBeNull();
    for (const id of ['import', 'newFromCurrent', 'openFolder'])
      expect(byTestId(`settings.themes.${id}`)).not.toBeNull();
    for (const key of appearanceSection.keys ?? [])
      expect(document.querySelector(`[data-setting-key="${key}"]`)).not.toBeNull();

    byTestId('settings.sections.general')?.click();
    await waitFor('settings.section.general');
    await settle(50);
    expect(byTestId('settings.themes.light')).toBeNull();
    expect(byTestId('settings.shape')).toBeNull();
    expect(byTestId('settings.themes.import')).toBeNull();
    expect(row('appearance.theme')).toBeNull();
    expect(row('updates.channel')).not.toBeNull();
  });

  it('finds the theme and shape settings in Appearance by search', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    for (const [query, key] of [
      ['theme', 'appearance.theme'],
      ['shape', 'appearance.shape'],
    ] as const) {
      await typeInto(byTestId('settings.search'), query, false);
      await waitFor('settings.themes.dark').catch(() => null);
      await settle(50);
      const found = byTestId('settings.section.appearance');
      expect(found?.querySelector(`[data-setting-key="${key}"]`)).not.toBeNull();
      expect(byTestId('settings.section.general')).toBeNull();
    }
  });

  it('shows every setting with its label, description and, once changed, a reset button', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'appearance');
    expect(row('appearance.theme')?.textContent).toContain('Light or dark');
    expect(row('appearance.theme')?.textContent).toContain('Follows your computer');
    // Reset shows only once the value differs from its default (#920).
    expect(row('appearance.theme', 'reset')).toBeNull();
    await app.shell.settings.set('appearance.theme', 'dark');
    await settle();
    const reset = row('appearance.theme', 'reset') as HTMLButtonElement;
    expect(reset.getAttribute('aria-label')).toBe('Reset Light or dark to its default');
    expect(reset.disabled).toBe(false);
    expect(row('appearance.theme', 'control')?.getAttribute('id')).toBe(
      row('appearance.theme')?.querySelector('label')?.getAttribute('for'),
    );
  });
});

describe('controls', () => {
  it('applies a switch immediately through settings.set', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'editor');
    row('editor.wordWrap', 'control')?.click();
    await settle();
    expect(app.shell.settings.get('editor.wordWrap')).toBe(true);
    expect((await app.shell.core.client.settings.get())['editor.wordWrap']).toBe(true);
    expect(row('editor.wordWrap', 'control')?.getAttribute('aria-checked')).toBe('true');
  });

  it('applies a select, and density changes live', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'appearance');
    // Density is a segmented control (Settings v2): each option's test id is the control's plus `.<value>`.
    const density = row('appearance.density', 'control');
    density?.querySelector<HTMLElement>(`[data-testid="${density.dataset['testid']}.comfortable"]`)?.click();
    await settle();
    expect(app.shell.settings.get('appearance.density')).toBe('comfortable');
    expect(document.documentElement.dataset['density']).toBe('comfortable');
  });

  it('rejects an out-of-range number inline, keeps the old value, then accepts a valid one', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'appearance');
    await typeInto(row('appearance.uiFontSize', 'control'), '99');
    expect(row('appearance.uiFontSize', 'error')?.textContent).toContain('from 11 to 16');
    expect(row('appearance.uiFontSize', 'control')?.getAttribute('aria-invalid')).toBe('true');
    expect(app.shell.settings.get('appearance.uiFontSize')).toBe(14);

    await typeInto(row('appearance.uiFontSize', 'control'), 'abc');
    expect(row('appearance.uiFontSize', 'error')?.textContent).toContain('whole number');

    await typeInto(row('appearance.uiFontSize', 'control'), '15');
    expect(row('appearance.uiFontSize', 'error')).toBeNull();
    expect(app.shell.settings.get('appearance.uiFontSize')).toBe(15);
    expect(document.documentElement.style.getPropertyValue('--suite-ui-font-size')).toBe('15px');
  });

  it('applies text, and resets one setting to its default', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'grid');
    await typeInto(row('grid.nullText', 'control'), '∅');
    expect(app.shell.settings.get('grid.nullText')).toBe('∅');
    const reset = row('grid.nullText', 'reset') as HTMLButtonElement;
    expect(reset.disabled).toBe(false);
    reset.click();
    await settle();
    expect(app.shell.settings.get('grid.nullText')).toBe(defaultSettings()['grid.nullText']);
    expect((row('grid.nullText', 'control') as HTMLInputElement).value).toBe('NULL');
  });

  it('edits a string record as key/value rows', async () => {
    app = await mountSettingsApp({ features: [othersFeature] });
    await openSettings(app, 'others');
    expect(row('transfer.toolPaths', 'empty')).not.toBeNull();
    row('transfer.toolPaths', 'add')?.click();
    await settle();
    await typeInto(row('transfer.toolPaths', 'name.0'), 'pg_dump');
    await typeInto(row('transfer.toolPaths', 'value.0'), '/usr/bin/pg_dump');
    expect(app.shell.settings.get('transfer.toolPaths')).toEqual({ pg_dump: '/usr/bin/pg_dump' });
    row('transfer.toolPaths', 'remove.0')?.click();
    await settle();
    expect(app.shell.settings.get('transfer.toolPaths')).toEqual({});
  });

  it('edits an object of enums field by field', async () => {
    app = await mountSettingsApp({ features: [othersFeature] });
    await openSettings(app, 'others');
    expect(row('safety.defaultLevels', 'production')?.textContent).toContain('Read-only');
    await typeInto(row('safety.defaultLevels', 'local'), 'confirmAll');
    expect(app.shell.settings.get('safety.defaultLevels').local).toBe('confirmAll');
    expect(app.shell.settings.get('safety.defaultLevels').production).toBe(
      defaultSettings()['safety.defaultLevels'].production,
    );
  });

  it('edits a list of enum values with a checkbox each', async () => {
    app = await mountSettingsApp({ features: [othersFeature] });
    await openSettings(app, 'others');
    const box = (tag: string) => row('protection.confirmTags', tag);
    expect(box('production')?.getAttribute('aria-checked')).toBe('true');
    expect(box('staging')?.getAttribute('aria-checked')).toBe('false');
    box('staging')?.click();
    await settle(20);
    expect(app.shell.settings.get('protection.confirmTags')).toEqual(['staging', 'production']);
    box('production')?.click();
    await settle(20);
    expect(app.shell.settings.get('protection.confirmTags')).toEqual(['staging']);
  });
});

describe('history section', () => {
  const entries = async (a: TestApp): Promise<number> =>
    (await a.shell.core.client.history.search({ limit: 500 })).length;

  it('clears all history only after confirmation', async () => {
    app = await mountSettingsApp();
    const before = await entries(app);
    expect(before).toBeGreaterThan(0);
    await openSettings(app, 'history');
    await waitFor('settings.setting.history.retentionDays');
    expect(row('history.maxEntries')).not.toBeNull();

    (await waitFor('settings.history.clear')).click();
    (await waitFor('shell.dialog.cancel')).click();
    await settle(10);
    expect(await entries(app)).toBe(before);

    (await waitFor('settings.history.clear')).click();
    expect((await waitFor('shell.dialog')).textContent).toContain('Clear query history?');
    (await waitFor('shell.dialog.confirm')).click();
    await settle(10);
    expect(await entries(app)).toBe(0);
  });
});
