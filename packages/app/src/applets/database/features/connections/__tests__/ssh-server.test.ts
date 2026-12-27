import { SAVED_SERVER_IDS } from '@suite/mock-core';
import { afterEach, describe, expect, it } from 'vitest';

import { defineFeature } from '#app/shell/types';
import { useConnectionsUiStore } from '../stores/ui';
import { byTestId, click, mountConnections, openMore, settle, type, waitFor, type TestApp } from './helpers';

// 2.55.0, board NebAdd: "Connect through an SSH server" picks a saved Server to tunnel through, the connection's own
// hops, or "Add a server…", which opens the projects feature's Server form through `projects.newServer`.

const asked: unknown[] = [];
/** Stands in for the projects feature's command, so "Add a server…" is offered. */
const projects = defineFeature({
  id: 'new-server-probe',
  commands: [{ id: 'projects.newServer', title: 'connections.category', run: (args) => asked.push(args) }],
});

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const input = (id: string): HTMLInputElement => {
  const el = byTestId(id);
  if (!el) throw new Error(`No ${id}`);
  return el as HTMLInputElement;
};

const route = (): HTMLSelectElement => input('connections.form.ssh.route') as unknown as HTMLSelectElement;
const options = (): string[] => [...route().options].map((o) => o.textContent?.trim() ?? '');
const summary = (): string => byTestId('connections.form.ssh.summary')?.textContent?.trim() ?? '';
const saved = (name: string) =>
  [...(app?.mock.state.connections.values() ?? [])].find((c) => c.name === name);

async function newPostgres(): Promise<void> {
  await click('connections.welcome.new');
  await waitFor('connections.form.body');
  await type(input('connections.form.name'), 'via-server');
  await type(input('connections.form.field.host'), 'localhost');
  await type(input('connections.form.field.user'), 'app');
}

describe('Connect through an SSH server', () => {
  it('lists the saved Servers, then its own hops and "Add a server…", and picks the first Server', async () => {
    app = await mountConnections({ scenario: 'projects', extra: [projects] });
    await newPostgres();
    expect(byTestId('connections.form.ssh.route')).toBeNull();
    await click('connections.form.ssh.enabled');
    expect(options()).toEqual([
      'shop-prod (deploy@shop-prod.example.com)',
      'Enter the SSH details here',
      'Add a server…',
    ]);
    expect(route().value).toBe(SAVED_SERVER_IDS.shopProd);
    // UI-27 (board NebAdd): the server picker sits in the switch's own row.
    expect(route().closest('[data-testid="connections.form.ssh.row"]')).toBe(
      byTestId('connections.form.ssh.row'),
    );
    expect(byTestId('connections.form.ssh.row')?.contains(byTestId('connections.form.ssh.enabled'))).toBe(
      true,
    );
    expect(byTestId('connections.form.ssh.0.host')).toBeNull();
    expect(summary()).toBe('via bastion-eu → shop-prod.example.com');

    await click('connections.form.save');
    expect(saved('via-server')).toMatchObject({ sshServerId: SAVED_SERVER_IDS.shopProd, ssh: null });
  });

  it('switches between a Server and its own hops, never keeping both', async () => {
    app = await mountConnections({ scenario: 'projects' });
    await newPostgres();
    await click('connections.form.ssh.enabled');
    await type(route(), ':hops');
    expect(byTestId('connections.form.ssh.0.host')).not.toBeNull();
    await type(input('connections.form.ssh.0.host'), 'bastion');
    expect(summary()).toBe('via bastion');
    await type(route(), SAVED_SERVER_IDS.shopProd);
    expect(byTestId('connections.form.ssh.0.host')).toBeNull();
    await click('connections.form.save');
    expect(saved('via-server')).toMatchObject({ sshServerId: SAVED_SERVER_IDS.shopProd, ssh: null });

    // Off drops the Server as well.
    useConnectionsUiStore().openForm({ connectionId: saved('via-server')?.id ?? null });
    await waitFor('connections.form.body');
    expect(route().value).toBe(SAVED_SERVER_IDS.shopProd);
    await click('connections.form.ssh.enabled');
    expect(byTestId('connections.form.ssh.route')).toBeNull();
    await click('connections.form.save');
    expect(saved('via-server')).toMatchObject({ sshServerId: null, ssh: null });
  });

  it('keeps the Server when a saved connection is edited', async () => {
    app = await mountConnections({ scenario: 'projects' });
    await newPostgres();
    await click('connections.form.ssh.enabled');
    await click('connections.form.save');
    const id = saved('via-server')?.id ?? null;
    useConnectionsUiStore().openForm({ connectionId: id });
    await waitFor('connections.form.body');
    await type(input('connections.form.name'), 'renamed');
    await click('connections.form.save');
    expect(saved('renamed')).toMatchObject({ sshServerId: SAVED_SERVER_IDS.shopProd });
  });

  it('turns on its own hops when no Server is saved, as before, and offers no form it cannot open', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    expect(options()).toEqual(['Enter the SSH details here']);
    expect(route().value).toBe(':hops');
    expect(byTestId('connections.form.ssh.0.host')).not.toBeNull();
  });

  it('opens the Server form from "Add a server…" and picks the Server created there', async () => {
    asked.length = 0;
    app = await mountConnections({ extra: [projects] });
    await newPostgres();
    await click('connections.form.ssh.enabled');
    await type(route(), ':add');
    expect(asked).toHaveLength(1);
    // The choice stays where it was until a Server is created.
    expect(route().value).toBe(':hops');
    const server = await app.shell.core.client.servers.create({
      draft: {
        name: 'new-bastion',
        host: 'bastion.example.com',
        port: 2222,
        user: '',
        auth: 'agent',
        keyPath: null,
        jumpHosts: [],
        environment: 'production',
        color: null,
        secretPolicy: 'store',
      },
    });
    await settle(20);
    expect(route().value).toBe(server.id);
    expect(options()[0]).toBe('new-bastion (bastion.example.com:2222)');
    expect(byTestId('connections.form.ssh.0.host')).toBeNull();
  });

  it("names a Server that isn't on this computer instead of dropping it", async () => {
    app = await mountConnections({ scenario: 'projects' });
    await newPostgres();
    await click('connections.form.ssh.enabled');
    await click('connections.form.save');
    const id = saved('via-server')?.id ?? null;
    app.mock.state.savedServers.delete(SAVED_SERVER_IDS.shopProd);
    useConnectionsUiStore().openForm({ connectionId: id });
    await waitFor('connections.form.body');
    expect(route().value).toBe(SAVED_SERVER_IDS.shopProd);
    expect(options()[0]).toBe("A server that isn't on this computer");
  });

  it('keeps the cloud tunnel off while a Server is chosen, saying why', async () => {
    app = await mountConnections({ scenario: 'projects' });
    await newPostgres();
    await click('connections.form.ssh.enabled');
    // The cloud tunnel folds under More (board NebAdd).
    await openMore();
    expect(byTestId('connections.cloud.tunnel.conflict')).not.toBeNull();
  });
});
