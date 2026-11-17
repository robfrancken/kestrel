import { afterEach, describe, expect, it, vi } from 'vitest';

import { openMenu, type TestApp } from '#app/shell/__tests__/harness';
import { reasonOf, tooltipOf } from '#app/shell/__tests__/tooltip';
import { byTestId, mountSettingsApp, openSettings, resetDocument, settle, waitFor } from './helpers';

// UI clarity, pass 2: a Settings button that's off says why, and changes its reason when the condition changes; a
// button that asks first asks once when it is pressed twice.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
  vi.restoreAllMocks();
});

/** Holds every confirm open until the test answers, and counts them. */
function holdConfirms(a: TestApp): { count: () => number; answer: (ok: boolean) => void } {
  const pending: ((ok: boolean) => void)[] = [];
  vi.spyOn(a.shell.dialogs, 'confirm').mockImplementation(
    () => new Promise<boolean>((resolve) => void pending.push(resolve)),
  );
  return { count: () => pending.length, answer: (ok) => pending.splice(0).forEach((resolve) => resolve(ok)) };
}

describe('Settings, what each button does before you press it', () => {
  it("a setting's Reset shows only once the value differs from its default, saying what it resets", async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'grid');
    await waitFor('settings.setting.grid.nullText');
    expect(byTestId('settings.setting.grid.nullText.reset')).toBeNull();

    await app.shell.settings.set('grid.nullText', '∅');
    await settle();
    expect(await tooltipOf('settings.setting.grid.nullText.reset')).toBe('Reset NULL text to its default');

    (byTestId('settings.setting.grid.nullText.reset') as HTMLButtonElement).click();
    await settle();
    expect(byTestId('settings.setting.grid.nullText.reset')).toBeNull();
  });

  it('Reset all shortcuts says why it is off, then how many it resets; pressed twice, it asks once', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'keymap');
    // UI-13 (board SetShortcuts): it is in the page header's ··· menu, its line under it saying what it does.
    await openMenu('settings.keymap.more');
    expect(byTestId('settings.keymap.resetAll')?.hasAttribute('data-disabled')).toBe(true);
    expect(byTestId('settings.keymap.resetAll.hint')?.textContent).toBe(
      'Every shortcut is already its default',
    );

    await app.shell.settings.set('keymap.overrides', { 'app.toggleSidebar': null });
    await settle();
    expect(byTestId('settings.keymap.resetAll.hint')?.textContent).toBe(
      'Put your 1 changed shortcut back to its default',
    );

    const confirms = holdConfirms(app);
    byTestId('settings.keymap.resetAll')?.click();
    await openMenu('settings.keymap.more');
    byTestId('settings.keymap.resetAll')?.click();
    await settle();
    expect(confirms.count()).toBe(1);
    confirms.answer(false);
    await settle();
    expect(app.shell.settings.get('keymap.overrides')).toEqual({ 'app.toggleSidebar': null });
  });

  it('Protection’s Reset to defaults says why it is off', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'protection');
    await waitFor('settings.protection.reset');
    expect(byTestId('settings.protection.resetBlocked')?.textContent?.trim()).toBe(
      'Every level is already its default.',
    );
    expect(reasonOf('settings.protection.reset')).toBe('Every level is already its default.');
  });

  it('Clear all history, pressed twice, asks once', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'history');
    const clear = await waitFor('settings.history.clear');
    const confirms = holdConfirms(app);
    clear.click();
    clear.click();
    await settle();
    expect(confirms.count()).toBe(1);
    confirms.answer(false);
  });
});
