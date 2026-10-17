import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { byTestId, mountSettingsApp, openSettings, resetDocument, settle, typeInto } from './helpers';

// WP 2.7 item 6 and acceptance criterion 4: theme, density and fonts apply live, without a reload.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
});

const control = (key: string): HTMLElement | null => byTestId(`settings.setting.${key}.control`);
const root = document.documentElement;

describe('live theme', () => {
  it('applies theme, density and interface font size from the Appearance section', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'appearance');
    await typeInto(control('appearance.theme'), 'dark');
    expect(root.classList.contains('dark')).toBe(true);
    await typeInto(control('appearance.theme'), 'light');
    expect(root.classList.contains('dark')).toBe(false);
    await typeInto(control('appearance.density'), 'comfortable');
    expect(root.dataset['density']).toBe('comfortable');
    await typeInto(control('appearance.uiFontSize'), '16');
    expect(root.style.getPropertyValue('--suite-ui-font-size')).toBe('16px');
    // Still the same view: nothing reloaded.
    expect(byTestId('settings.view')).not.toBeNull();
  });

  it('applies editor and grid fonts', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'editor');
    await typeInto(control('editor.fontFamily'), 'Fira Code');
    await typeInto(control('editor.fontSize'), '15');
    expect(root.style.getPropertyValue('--suite-editor-font-family')).toBe('Fira Code');
    expect(root.style.getPropertyValue('--suite-editor-font-size')).toBe('15px');
    byTestId('settings.sections.grid')?.click();
    await settle();
    await typeInto(control('grid.fontSize'), '14');
    expect(root.style.getPropertyValue('--suite-grid-font-size')).toBe('14px');
  });
});
