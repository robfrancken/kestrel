import type { CloudToolStatus } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { detection, toolOfSetting } from '../composables/cloud-tools';
import { cloudToolsSection } from '../sections/connections';
import { byTestId, mountSettingsApp, openSettings, settle, typeInto, waitFor } from './helpers';

// Cloud tools (WP 5.19's four path settings, which had no control): {applet.database}'s Settings page lists them in
// their own section after Connections, each a path field with Choose… (main's file dialog) and Detect, which asks the
// core which file it would run (connections.cloud.tools) and says so under the field. Empty finds the tool for you.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const status = (patch: Partial<CloudToolStatus>): CloudToolStatus => ({
  tool: 'aws',
  path: '/opt/homebrew/bin/aws',
  version: '2.31.4',
  configured: false,
  problem: null,
  ...patch,
});

describe('what Detect says', () => {
  it('names the file found or set, and why a tool can’t run', () => {
    expect(detection(status({}))).toEqual({
      key: 'settings.toolPath.found',
      params: { path: '/opt/homebrew/bin/aws', version: '2.31.4' },
    });
    expect(detection(status({ version: null })).key).toBe('settings.toolPath.foundNoVersion');
    expect(detection(status({ configured: true, path: '/opt/aws' })).key).toBe('settings.toolPath.uses');
    expect(detection(status({ configured: true, version: null })).key).toBe(
      'settings.toolPath.usesNoVersion',
    );
    expect(detection(status({ problem: 'missing', path: null, version: null })).key).toBe(
      'settings.toolPath.missing',
    );
    expect(detection(status({ problem: 'missing', configured: true, path: '/nope/aws' }))).toEqual({
      key: 'settings.toolPath.missingSet',
      params: { path: '/nope/aws' },
    });
    expect(detection(status({ problem: 'notApproved', configured: true })).key).toBe(
      'settings.toolPath.notApproved',
    );
    expect(
      detection(status({ problem: 'outdated', tool: 'sessionManagerPlugin', version: '1.2.497.0' })),
    ).toEqual({
      key: 'settings.toolPath.outdated',
      params: { path: '/opt/homebrew/bin/aws', version: '1.2.497.0' },
    });
  });

  it('knows which tool each setting points at', () => {
    expect(cloudToolsSection.keys?.map(toolOfSetting)).toEqual([
      'aws',
      'sessionManagerPlugin',
      'kubectl',
      'az',
      'cloudSqlProxy',
    ]);
  });
});

describe('the Cloud tools section', () => {
  it('follows Connections on the database applet’s page, a path row per tool with no tile', async () => {
    expect(cloudToolsSection).toMatchObject({ id: 'cloudTools', applet: 'database', order: 41 });
    app = await mountSettingsApp();
    await openSettings(app, 'cloudTools');
    for (const key of cloudToolsSection.keys ?? []) {
      const row = await waitFor(`settings.setting.${key}`);
      expect(row.querySelector('[data-slot="icon-tile"]')).toBeNull();
      expect(byTestId(`settings.setting.${key}.control.choose`)).not.toBeNull();
      expect(byTestId(`settings.setting.${key}.control.detect`)).not.toBeNull();
    }
    const input = byTestId('settings.setting.connections.awsCliPath.control') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('Found for you');
  });

  it('sets a typed path, and a chosen file through main’s dialog', async () => {
    app = await mountSettingsApp();
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/usr/local/bin/kubectl']);
    await openSettings(app, 'cloudTools');
    await typeInto(byTestId('settings.setting.connections.awsCliPath.control'), '/opt/aws/bin/aws');
    await settle(50);
    expect(app.shell.settings.settings['connections.awsCliPath']).toBe('/opt/aws/bin/aws');

    byTestId('settings.setting.connections.kubectlPath.control.choose')?.click();
    await settle(50);
    expect(openFile).toHaveBeenCalledWith({ title: 'Choose kubectl' });
    expect(app.shell.settings.settings['connections.kubectlPath']).toBe('/usr/local/bin/kubectl');
  });

  it('says what the core finds on Detect: a tool found for you, and one it can’t find', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'cloudTools');
    byTestId('settings.setting.connections.awsCliPath.control.detect')?.click();
    const found = await waitFor('settings.setting.connections.awsCliPath.control.detected');
    await settle(50);
    expect(found.textContent?.trim()).toBe('Found /opt/homebrew/bin/aws, version 2.31.4');
    byTestId('settings.setting.connections.azCliPath.control.detect')?.click();
    const missing = await waitFor('settings.setting.connections.azCliPath.control.detected');
    await settle(50);
    expect(missing.textContent?.trim()).toBe(
      'Not found on this computer. Install it, or choose where it is.',
    );
  });
});
