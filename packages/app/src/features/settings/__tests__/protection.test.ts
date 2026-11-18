import { DEFAULT_SAFETY_LADDER, type SafetyLadder } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { fixtureCatalog, fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import { mountTestApp, type TestApp } from '#app/shell/__tests__/harness';
import settingsFeature from '../feature';
import settingsCatalog from '../locales/en.json';
import { byTestId, mountSettingsApp, openSettings, resetDocument, settle, waitFor } from './helpers';

// Settings → Protected environments edits the safety ladder (suite principles §4.2, F3 task 7): one rung per tag and
// risk class, the read-only-by-default flag, Reset, and the active Project's team floors.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
});

const ladder = (): SafetyLadder => {
  if (!app) throw new Error('no app');
  return app.shell.settings.get('safety.ladder');
};

const withChange = (tag: keyof SafetyLadder, change: Partial<SafetyLadder['local']>): SafetyLadder => ({
  ...structuredClone(DEFAULT_SAFETY_LADDER),
  [tag]: { ...DEFAULT_SAFETY_LADDER[tag], ...change },
});

async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

describe('Settings → Protected environments', () => {
  it('shows one rung per tag and class, and changing one sets only that field', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'protection');
    await waitFor('settings.protection');
    // Settings v2 (board SetProtection): the rung is a level control; the chosen step fills with its colour.
    const level = byTestId('settings.protection.rung.production.write');
    expect(level?.getAttribute('role')).toBe('radiogroup');
    expect(byTestId('settings.protection.rung.production.write.preview')?.getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(byTestId('settings.protection.rung.production.write.preview')?.dataset['tone']).toBe('info');
    // One environment at a time (UI design pass §2): Production first, the others from the segmented control.
    expect(byTestId('settings.protection.rung.local.execute')).toBeNull();
    expect(byTestId('settings.protection.env.production')?.getAttribute('data-state')).toBe('on');
    byTestId('settings.protection.rung.production.write.typed')?.click();
    await until(() => ladder().production.write === 'typed');
    expect(ladder()).toEqual(withChange('production', { write: 'typed' }));
    byTestId('settings.protection.env.local')?.click();
    await waitFor('settings.protection.rung.local.execute');
    expect(byTestId('settings.protection.rung.production.write')).toBeNull();
    expect(byTestId('settings.protection.lead')?.textContent).toContain('In Local, before');
  });

  it('switches readOnlyByDefault per tag', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'protection');
    (await waitFor('settings.protection.env.staging')).click();
    const toggle = await waitFor('settings.protection.readOnly.staging');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    toggle.click();
    await until(() => ladder().staging.readOnlyByDefault);
    expect(ladder()).toEqual(withChange('staging', { readOnlyByDefault: true }));
  });

  it('notes a rung looser than the default, and Reset restores the defaults', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'protection');
    await waitFor('settings.protection');
    expect(byTestId('settings.protection.looser.production.write')).toBeNull();
    byTestId('settings.protection.rung.production.write.allow')?.click();
    await waitFor('settings.protection.looser.production.write');
    expect(byTestId('settings.protection.looser.production.destructive')).toBeNull();
    byTestId('settings.protection.reset')?.click();
    await until(() => ladder().production.write === 'preview');
    expect(ladder()).toEqual(DEFAULT_SAFETY_LADDER);
  });

  it('names each row as a sentence, and notes read-only looser than the default when turned off for Production', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'protection');
    await waitFor('settings.protection');
    expect(byTestId('settings.protection.lead')?.textContent).toContain('In Production, before');
    expect(byTestId('settings.protection.row.production')?.textContent).toContain(
      'deletes or drops something',
    );
    expect(byTestId('settings.protection.ladder')?.textContent).toContain('Code runs start read-only');
    // What each choice means folds under "More"; the helper opened it.
    expect(byTestId('settings.protection.help')?.textContent).toContain(
      'Shows exactly what will happen first',
    );
    expect(byTestId('settings.protection.looser.production.readOnly')).toBeNull();
    byTestId('settings.protection.readOnly.production')?.click();
    await until(() => !ladder().production.readOnlyByDefault);
    await waitFor('settings.protection.looser.production.readOnly');
    // Off is the default for staging: turning it on there is stricter, and off again is no looser than the default.
    byTestId('settings.protection.env.staging')?.click();
    await waitFor('settings.protection.readOnly.staging');
    expect(byTestId('settings.protection.looser.staging.readOnly')).toBeNull();
  });

  it("says SQL follows each connection's safe mode, and that team floors only tighten", async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'protection');
    const note = await waitFor('settings.protection.sqlNote');
    expect(note.textContent).toContain('safe mode');
    expect(byTestId('settings.protection.openSafety')).not.toBeNull();
  });

  it('no longer offers protection.confirmTags', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'protection');
    await waitFor('settings.protection');
    expect(document.querySelector('[data-setting-key="protection.confirmTags"]')).toBeNull();
    expect(document.querySelector('[data-setting-key="safety.ladder"]')).not.toBeNull();
  });
});

describe('Settings → Protected environments: team floors', () => {
  const mountWithProject = async (labs: boolean) => {
    app = await mountTestApp({
      features: [settingsFeature, fixtureFeature],
      catalogs: [settingsCatalog, fixtureCatalog],
      scenario: 'projects',
      settings: { 'labs.projects': labs },
    });
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    await openSettings(app, 'protection');
    await waitFor('settings.protection');
  };

  it("lists the active Project's environments with each class's rung and where it came from", async () => {
    await mountWithProject(true);
    await waitFor('settings.protection.team.production.deploy');
    expect(byTestId('settings.protection.team')?.textContent).toContain('shop');
    expect(byTestId('settings.protection.team.production.deploy')?.textContent).toContain('Block');
    expect(byTestId('settings.protection.team.production.deploy')?.dataset['source']).toBe('team');
    expect(byTestId('settings.protection.team.production.write')?.dataset['source']).toBe('default');
    expect(byTestId('settings.protection.team.staging.provision')?.dataset['source']).toBe('team');
  });

  it('is absent with labs.projects off', async () => {
    await mountWithProject(false);
    await settle(100);
    expect(byTestId('settings.protection.team')).toBeNull();
  });
});
