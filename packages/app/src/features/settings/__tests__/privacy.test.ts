import { brand } from '@suite/brand';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MountedApp } from '#app/shell/mount';
import {
  byTestId,
  fakePreload,
  mountSettingsApp,
  mountWithAppInfo,
  resetDocument,
  settle,
  typeInto,
  waitFor,
} from './helpers';

// WP 2.7 item 3 (Privacy and diagnostics), APP-7 and acceptance criterion 6.

let app: MountedApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
  vi.restoreAllMocks();
});

async function openPrivacy(a: MountedApp): Promise<void> {
  await a.shell.commands.execute('settings.open', { section: 'privacy' });
  await waitFor('settings.privacy.statement');
}

describe('privacy section', () => {
  it('states plainly what the app sends', async () => {
    app = await mountSettingsApp();
    await openPrivacy(app);
    // Settings v2 (board SetPrivacy): a green card says it in five words, the whole statement its tooltip.
    const statement = byTestId('settings.privacy.statement');
    expect(statement?.textContent).toContain('Sends nothing about you');
    expect(statement?.querySelector('[title]')?.getAttribute('title')).toBe(
      `${brand.name} has no telemetry. It connects only to what you configured or explicitly started: your databases, your SSH hosts and Servers, and GitHub to check for updates (if enabled). Settings → Network lists every host it has connected to.`,
    );
  });

  it('goes to Network from the green card', async () => {
    app = await mountSettingsApp();
    await openPrivacy(app);
    const run = vi.spyOn(app.shell.commands, 'execute');
    byTestId('settings.privacy.network')?.click();
    await settle();
    expect(run).toHaveBeenCalledWith('settings.open', { section: 'network' });
  });

  it('changes the log level', async () => {
    app = await mountSettingsApp();
    await openPrivacy(app);
    await typeInto(byTestId('settings.setting.privacy.logLevel.control'), 'debug');
    expect(app.shell.settings.get('privacy.logLevel')).toBe('debug');
  });

  it('opens the logs folder through the platform', async () => {
    const { preload, revealed } = fakePreload();
    app = await mountSettingsApp({ preload });
    await openPrivacy(app);
    const info = await app.shell.core.client.app.info();
    expect(byTestId('settings.privacy.logsPath')?.textContent).toContain(`${info.dataDir}/logs`);
    (await waitFor('settings.privacy.openLogs')).click();
    await settle();
    expect(revealed).toEqual([`${info.dataDir}/logs`]);
  });

  it('shows the logs path but no button in a browser', async () => {
    app = await mountSettingsApp();
    await openPrivacy(app);
    await waitFor('settings.privacy.logsPath');
    expect(byTestId('settings.privacy.openLogs')).toBeNull();
  });

  it('copies the core diagnostics text, as the core redacted it', async () => {
    const written: string[] = [];
    app = await mountSettingsApp();
    vi.spyOn(app.shell.platform.clipboard, 'writeText').mockImplementation((text) => {
      written.push(text);
      return Promise.resolve();
    });
    await openPrivacy(app);
    (await waitFor('settings.privacy.copyDiagnostics')).click();
    await settle(10);
    expect(written).toEqual([(await app.shell.core.client.app.diagnostics()).text]);
  });

  it('copies diagnostics from the palette and the Help menu too (APP-4)', async () => {
    const written: string[] = [];
    app = await mountSettingsApp();
    vi.spyOn(app.shell.platform.clipboard, 'writeText').mockImplementation((text) => {
      written.push(text);
      return Promise.resolve();
    });
    const command = app.shell.registry.commands.get('settings.copyDiagnostics');
    expect(command?.palette ?? true).toBe(true);
    expect(
      app.shell.registry.menus.some((m) => m.menu === 'app.help' && m.command === 'settings.copyDiagnostics'),
    ).toBe(true);
    await app.shell.commands.execute('settings.copyDiagnostics');
    expect(written).toEqual([(await app.shell.core.client.app.diagnostics()).text]);
  });

  it('shows the real secret storage from app.info', async () => {
    app = await mountSettingsApp();
    await openPrivacy(app);
    const status = await waitFor('settings.privacy.secretStorage');
    expect(status.textContent).toContain('mock');
    expect(byTestId('settings.privacy.secretStorage.weak')).toBeNull();
  });

  it('warns when the secret storage is weak (Linux without a keyring)', async () => {
    app = await mountWithAppInfo({
      platform: 'linux',
      secretStorage: { available: true, backend: 'basic_text', weak: true },
    });
    await openPrivacy(app);
    await waitFor('settings.privacy.secretStorage');
    expect(byTestId('settings.privacy.secretStorage')?.textContent).toContain('basic_text');
    expect((await waitFor('settings.privacy.secretStorage.weak')).textContent).toContain('keyring');
  });

  it('says so when no secret storage is available', async () => {
    app = await mountWithAppInfo({ secretStorage: { available: false, backend: 'none', weak: true } });
    await openPrivacy(app);
    const alert = await waitFor('settings.privacy.secretStorage.unavailable');
    expect(alert.textContent).toContain('saved');
    // The soft tone wins over the base variant's card fill and text colour.
    const classes = alert.className.split(/\s+/);
    expect(classes).toContain('bg-danger-soft');
    expect(classes).toContain('text-danger');
    expect(classes).not.toContain('bg-card');
    expect(classes).not.toContain('text-card-foreground');
    expect(classes).not.toContain('text-destructive');
  });
});
