import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '../../../../../shell/__tests__/harness';
import { EDITOR_KEY_COMMANDS, editorKeymapFor } from '../composables/editor-keys';
import { mountQuery, newTab, until } from './helpers';

// C2 gap 6 (SQL-10, APP-4): the editor's own keys are commands, so they show in the palette and can be rebound, and
// the query tab hands the user's overrides to the editor.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const EDITOR_IDS = [
  'query.toggleComment',
  'query.find',
  'query.replace',
  'query.addNextOccurrence',
  'query.undo',
  'query.redo',
];

describe('editor commands', () => {
  it('registers find, replace, add next occurrence, toggle comment, undo and redo with the spec keys', async () => {
    app = await mountQuery();
    const registry = app.shell.registry.commands;
    for (const id of EDITOR_IDS) {
      const command = registry.get(id);
      expect(command, id).toBeDefined();
      expect(command?.palette ?? true, id).toBe(true);
      expect(command?.editorKey, id).toBe(true);
      expect(app.shell.keymap.value.chordFor(id), id).not.toBeNull();
    }
    expect(registry.get('query.find')?.keybinding).toEqual({ key: 'Mod+F' });
    expect(registry.get('query.replace')?.keybinding).toEqual({ key: 'Ctrl+H', mac: 'Mod+Alt+F' });
    expect(registry.get('query.toggleComment')?.keybinding).toEqual({ key: 'Mod+/' });
    expect(registry.get('query.addNextOccurrence')?.keybinding).toEqual({ key: 'Mod+D' });
    expect(registry.get('query.redo')?.keybinding).toEqual({ key: 'Mod+Y', mac: 'Mod+Shift+Z' });
  });

  it('runs on the tab’s editor from the palette', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1;' });
    await until(() => tab.editor.value !== null);
    await app.shell.commands.execute('query.toggleComment', { tabId: tab.id });
    await until(() => tab.text.value === '-- SELECT 1;');
    await app.shell.commands.execute('query.undo', { tabId: tab.id });
    await until(() => tab.text.value === 'SELECT 1;');
  });
});

describe('editorKeymapFor', () => {
  it('maps every editor key command, plus run, run all and format, to the id the editor uses', () => {
    expect(EDITOR_KEY_COMMANDS).toMatchObject({
      'query.run': 'query.run',
      'query.runAll': 'query.runAll',
      'query.format': 'query.format',
      'query.find': 'editor.find',
      'query.replace': 'editor.replace',
      'query.toggleComment': 'editor.toggleComment',
      'query.addNextOccurrence': 'editor.addNextOccurrence',
      'query.undo': 'editor.undo',
      'query.redo': 'editor.redo',
    });
  });

  it('passes overrides for this platform, and unbinds with an empty key', () => {
    const overrides = {
      'query.find': { key: 'Mod+Shift+F', mac: 'Mod+Alt+G' },
      'query.toggleComment': null,
      'query.run': { key: 'F5' },
      'app.toggleSidebar': { key: 'Mod+F' },
    };
    expect(editorKeymapFor(overrides, 'linux')).toEqual({
      'editor.find': 'Mod+Shift+F',
      'editor.toggleComment': '',
      'query.run': 'F5',
    });
    expect(editorKeymapFor(overrides, 'darwin')?.['editor.find']).toBe('Mod+Alt+G');
    expect(editorKeymapFor({}, 'linux')).toBeUndefined();
  });
});
