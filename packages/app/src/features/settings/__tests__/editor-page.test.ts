import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { byTestId, mountSettingsApp, openSettings, settle, waitFor } from './helpers';

// Board SetEditor v2: a sample of the editor above the cards, in its font and size; numbers with their units; the
// keys and the keyword case as segmented controls.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const row = (key: string) => byTestId(`settings.setting.${key}`);

describe('the Code editor page', () => {
  it('shows a sample in the editor’s size, which follows the setting', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'editor');
    const preview = await waitFor('settings.editor.preview');
    expect(preview.getAttribute('aria-hidden')).toBe('true');
    expect(preview.querySelector<HTMLElement>('[style]')?.style.fontSize).toBe('13px');
    await app.shell.settings.set('editor.fontSize', 16);
    await settle();
    expect(byTestId('settings.editor.preview')?.querySelector<HTMLElement>('[style]')?.style.fontSize).toBe(
      '16px',
    );
  });

  it('gives numbers their unit, and the two- or three-way choices a segmented control', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'editor');
    expect(row('editor.fontSize')?.querySelector('[data-slot="number-unit"]')?.textContent).toBe('px');
    expect(
      row('query.statementTimeoutSeconds')?.querySelector('[data-slot="number-unit"]')?.textContent,
    ).toBe('seconds');
    expect(byTestId('settings.setting.editor.keyBindings.control')?.getAttribute('role')).toBe('radiogroup');
    byTestId('settings.setting.editor.formatKeywordCase.control.lower')?.click();
    await settle();
    expect(app.shell.settings.get('editor.formatKeywordCase')).toBe('lower');
  });
});
