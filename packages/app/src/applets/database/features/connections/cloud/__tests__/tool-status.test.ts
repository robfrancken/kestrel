import type { CloudToolStatus } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  mountConnections,
  settle,
  type,
  waitFor,
  watchCalls,
  type TestApp,
} from '#app/applets/database/features/connections/__tests__/helpers';
import { answerCore, chooseTunnel, input, newPostgres } from './helpers';

// WP 5.19 PR 7 (plan §3.10, Q13): the status of each cloud tool the chosen tunnel and sign-in need, from
// connections.cloud.tools: found, missing, not approved, or outdated.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

const tools = (plugin: Partial<CloudToolStatus>): CloudToolStatus[] => [
  { tool: 'aws', path: '/opt/homebrew/bin/aws', version: '2.31.4', configured: false, problem: null },
  {
    tool: 'sessionManagerPlugin',
    path: '/usr/local/bin/session-manager-plugin',
    version: '1.2.497.0',
    configured: false,
    problem: null,
    ...plugin,
  },
  { tool: 'kubectl', path: null, version: null, configured: false, problem: 'missing' },
  { tool: 'az', path: null, version: null, configured: false, problem: 'missing' },
];

describe('the cloud tool status', () => {
  it('shows each tool SSM needs; a missing plugin gets install guidance and a link to Settings', async () => {
    app = await mountConnections({ scenario: 'cloudToolsMissing' });
    const openExternal = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    await newPostgres();
    await chooseTunnel('awsSsm');
    const execute = vi.spyOn(app.shell.featureContext.commands, 'execute').mockResolvedValue(undefined);
    await waitFor('connections.cloud.tools.sessionManagerPlugin');
    expect(text('connections.cloud.tools.aws')).toContain('/opt/homebrew/bin/aws');
    expect(text('connections.cloud.tools.aws')).toContain('2.31.4');
    expect(text('connections.cloud.tools.sessionManagerPlugin')).toContain("isn't installed");
    expect(byTestId('connections.cloud.tools.kubectl')).toBeNull();

    await click('connections.cloud.tools.sessionManagerPlugin.install');
    expect(openExternal).toHaveBeenCalledWith(expect.stringContaining('docs.aws.amazon.com'));
    await click('connections.cloud.tools.sessionManagerPlugin.settings');
    expect(execute).toHaveBeenCalledWith('settings.open', { section: 'connections' });
  });

  it('asks the core once a cloud kind is chosen, and shows only the tools that kind needs', async () => {
    app = await mountConnections();
    const calls = watchCalls(app);
    await newPostgres();
    await settle(50);
    expect(calls).not.toContain('connections.cloud.tools');
    expect(byTestId('connections.cloud.tools')).toBeNull();
    await chooseTunnel('kubernetes');
    await waitFor('connections.cloud.tools.kubectl');
    expect(byTestId('connections.cloud.tools.aws')).toBeNull();
    await type(input('connections.cloud.signIn.kind'), 'azureEntra');
    await waitFor('connections.cloud.tools.az');
    expect(calls.filter((method) => method === 'connections.cloud.tools')).toHaveLength(1);
  });

  it('warns about an outdated Session Manager plugin, which gets the session token in its arguments', async () => {
    app = await mountConnections();
    answerCore(app, { 'connections.cloud.tools': () => ({ tools: tools({ problem: 'outdated' }) }) });
    await newPostgres();
    await chooseTunnel('awsSsm');
    await waitFor('connections.cloud.tools.sessionManagerPlugin');
    const row = text('connections.cloud.tools.sessionManagerPlugin');
    expect(row).toContain('1.2.497.0');
    expect(row).toContain('older than 1.2.536.0');
    expect(byTestId('connections.cloud.tools.sessionManagerPlugin.install')).not.toBeNull();
  });

  it('says when a configured tool wasn’t approved, and checks again on request', async () => {
    app = await mountConnections();
    let asked = 0;
    answerCore(app, {
      'connections.cloud.tools': () => {
        asked++;
        return {
          tools: tools({ path: '/opt/aws/plugin', version: null, configured: true, problem: 'notApproved' }),
        };
      },
    });
    await newPostgres();
    await chooseTunnel('awsSsm');
    await waitFor('connections.cloud.tools.sessionManagerPlugin');
    expect(text('connections.cloud.tools.sessionManagerPlugin')).toContain('/opt/aws/plugin');
    expect(text('connections.cloud.tools.sessionManagerPlugin')).toContain('allow');
    await click('connections.cloud.tools.recheck');
    expect(asked).toBe(2);
  });
});
