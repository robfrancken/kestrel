import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, mountServers, SAVED_SERVER_IDS, settle, until, waitFor, type TestApp } from './helpers';

// UI design pass principle 9 (UI-19; board ShellPalette): Search finds the saved Servers by name. With shop open, its
// Servers come under Go to and open their page; a Server in no Project comes under In other projects.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function search(target: TestApp, query: string): Promise<void> {
  target.shell.palette.value = true;
  await settle();
  const input = byTestId('shell.palette.input') as HTMLInputElement;
  input.value = query;
  input.dispatchEvent(new Event('input'));
  await settle();
}

describe('Search’s Servers', () => {
  it('lists shop’s under Go to and opens its page; one in no Project is under In other projects', async () => {
    app = await mountServers();
    const servers = await app.mock.createClient().servers.list();
    const staging = servers.find((server) => server.id === SAVED_SERVER_IDS.shopStaging);
    const fresh = servers.find((server) => server.id === SAVED_SERVER_IDS.fresh1);
    await search(app, fresh?.name ?? '');
    await waitFor(`shell.palette.elsewhere.deploy.servers.${SAVED_SERVER_IDS.fresh1}`);

    await search(app, staging?.name ?? '');
    (await waitFor(`shell.palette.goTo.deploy.servers.${SAVED_SERVER_IDS.shopStaging}`)).click();
    await until(() => byTestId('deploy.server') !== null);
    expect(app.shell.workspace.activeApplet).toBe('deploy');
  });
});
