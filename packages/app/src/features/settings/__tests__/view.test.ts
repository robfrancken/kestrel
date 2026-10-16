import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import {
  byTestId,
  key,
  mountSettingsApp,
  openSettings,
  resetDocument,
  settle,
  typeInto,
  waitFor,
} from './helpers';

// WP 2.7 scope item 1: the settings view, its section list and search; scope item 6: the theme toggle.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
});

const sectionIds = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="settings.sections."]')].map((el) =>
    (el.dataset['testid'] ?? '').slice('settings.sections.'.length),
  );

describe('settings view', () => {
  it('opens from settings.open with every contributed section, sorted by order', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    expect(sectionIds()).toEqual([
      'fixture.settings',
      'general',
      'appearance',
      'editor',
      'grid',
      'connections',
      'protection',
      'history',
      'keymap',
      'privacy',
    ]);
    // The first section is shown until another is picked.
    expect(byTestId('settings.section.fixture.settings')).not.toBeNull();
  });

  it('opens with Mod+, and closes with Escape', async () => {
    app = await mountSettingsApp();
    key(',', { code: 'Comma', ctrlKey: true });
    await waitFor('settings.view');
    expect(app.shell.keymap.value.chordFor('settings.open')).toMatchObject({ ctrl: true, key: ',' });
    byTestId('settings.search')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await settle(50);
    expect(byTestId('settings.view')).toBeNull();
    expect(app.shell.context.view.focus).toBe('other');
  });

  it('opens at the section it is given, and switches section from the list', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'editor');
    expect(byTestId('settings.section.editor')).not.toBeNull();
    byTestId('settings.sections.grid')?.click();
    await settle();
    expect(byTestId('settings.section.grid')).not.toBeNull();
    expect(byTestId('settings.sections.grid')?.getAttribute('aria-current')).toBe('page');
  });

  it('draws the selected section with the accent fill, ring and text; the others plain', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'editor');
    const selected = byTestId('settings.sections.editor');
    const other = byTestId('settings.sections.grid');
    expect(selected?.className).toContain('aria-[current=page]:bg-accent-soft');
    expect(selected?.className).toContain('aria-[current=page]:shadow-[inset_0_0_0_1px_var(--accent-ring)]');
    expect(selected?.className).toContain('aria-[current=page]:text-text');
    expect(selected?.getAttribute('aria-current')).toBe('page');
    expect(other?.getAttribute('aria-current')).toBeNull();
    expect(other?.className).toContain('text-text-2');
    expect(other?.className).not.toMatch(/(^|\s)bg-accent-soft/);
  });

  it('filters settings by label and by key across sections', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    await typeInto(byTestId('settings.search'), 'tab size', false);
    expect(byTestId('settings.setting.editor.tabSize')).not.toBeNull();
    expect(byTestId('settings.setting.appearance.theme')).toBeNull();
    expect(sectionIds()).toEqual(['editor']);

    await typeInto(byTestId('settings.search'), 'grid.nullText', false);
    expect(byTestId('settings.setting.grid.nullText')).not.toBeNull();
    expect(byTestId('settings.setting.editor.tabSize')).toBeNull();

    await typeInto(byTestId('settings.search'), 'zzz-nothing', false);
    expect(byTestId('settings.search.empty')).not.toBeNull();
  });

  it('offers settings.open and app.toggleTheme in the palette; the toggle applies live', async () => {
    app = await mountSettingsApp();
    const ids = app.shell.commands.paletteCommands().map((c) => c.id);
    expect(ids).toContain('settings.open');
    expect(ids).toContain('app.toggleTheme');
    await app.shell.commands.execute('app.toggleTheme');
    await settle();
    expect(app.shell.settings.get('appearance.theme')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    await app.shell.commands.execute('app.toggleTheme');
    await settle();
    expect(app.shell.settings.get('appearance.theme')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
});
