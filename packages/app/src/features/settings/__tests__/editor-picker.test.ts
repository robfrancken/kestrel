import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { editorChoice, EDITOR_PRESETS } from '../composables/editors';
import { byTestId, mountSettingsApp, openSettings, settle } from './helpers';

// Board SetGeneral v2: "Your code editor" is four cards; a card sets its editor's command, and Other… shows the
// command to type.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const BASE = 'settings.setting.shell.editorCommand.control';

describe('editorChoice', () => {
  it('names the preset a command is, other for any other, and none for an empty one', () => {
    expect(editorChoice(EDITOR_PRESETS[0].command)).toBe('vscode');
    expect(editorChoice('emacsclient +{line} {path}')).toBe('other');
    expect(editorChoice('  ')).toBe('');
  });
});

describe('Your code editor', () => {
  it('sets an editor’s command from its card, and shows the command field only for Other…', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'general');
    expect(byTestId(`${BASE}.editors`)?.querySelectorAll('[role="radio"]')).toHaveLength(4);
    expect(byTestId(BASE)).toBeNull();
    byTestId(`${BASE}.editor.phpstorm`)?.click();
    await settle();
    expect(app.shell.settings.get('shell.editorCommand')).toBe('phpstorm --line {line} {path}');
    expect(byTestId(`${BASE}.editor.phpstorm`)?.getAttribute('aria-checked')).toBe('true');
    byTestId(`${BASE}.editor.other`)?.click();
    await settle();
    expect(byTestId(BASE)).not.toBeNull();
  });
});
