import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, click, CONNECTION_IDS, mountConnections, settle, waitFor, type TestApp } from './helpers';

// WP 1.11 scope item 6 and acceptance criterion 3: the known-hosts manager.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const SUITE = '0191f0a0-0000-7000-8000-00000000b002';
const OPENSSH = '0191f0a0-0000-7000-8000-00000000b001';

describe('known hosts', () => {
  it('lists suite and OpenSSH entries; OpenSSH ones are read-only', async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.manageKnownHosts');
    await waitFor('connections.knownHosts');
    await settle(20);
    const suite = await waitFor(`connections.knownHosts.row.${SUITE}`);
    expect(suite.textContent).toContain('old-bastion.example.com');
    expect(suite.textContent).toContain('2222');
    expect(suite.textContent).toContain('ssh-rsa');
    const openssh = await waitFor(`connections.knownHosts.row.${OPENSSH}`);
    expect(openssh.textContent).toContain('~/.ssh/known_hosts');
    expect(byTestId(`connections.knownHosts.remove.${OPENSSH}`)).toBeNull();
  });

  it('removes a suite entry', async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.manageKnownHosts');
    await click(`connections.knownHosts.remove.${SUITE}`);
    await click('shell.dialog.confirm');
    await settle(20);
    expect(app.mock.state.knownHosts.some((k) => k.id === SUITE)).toBe(false);
    expect(byTestId(`connections.knownHosts.row.${SUITE}`)).toBeNull();
  });

  it('lists a key accepted and saved while opening prod-eu', async () => {
    app = await mountConnections();
    const done = app.shell.commands.execute('connections.open', { connectionId: CONNECTION_IDS.prodEu });
    await click('connections.prompt.hostKey.acceptAndSave');
    await done;
    await app.shell.commands.execute('connections.manageKnownHosts');
    await waitFor('connections.knownHosts');
    await settle(20);
    expect(byTestId('connections.knownHosts')?.textContent).toContain('bastion.eu.example.com');
  });
});
