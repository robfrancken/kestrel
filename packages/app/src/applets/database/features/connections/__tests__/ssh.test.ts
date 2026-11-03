import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  settle,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';
import { inert, off, reasonOf } from '#app/shell/__tests__/tooltip';

// WP 1.11 scope item 2 (SSH): hops added, removed and reordered, ssh-config aliases, the summary line.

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

async function newPostgres(): Promise<void> {
  await click('connections.welcome.new');
  await waitFor('connections.form.body');
  await type(input('connections.form.name'), 'via-ssh');
  await type(input('connections.form.field.host'), 'db.internal');
  await type(input('connections.form.field.user'), 'app');
}

const summary = (): string => byTestId('connections.form.ssh.summary')?.textContent?.trim() ?? '';

describe('SSH hops', () => {
  it('grants key to the private key picked with Browse (ROB-121)', async () => {
    app = await mountConnections();
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/keys/id_work']);
    await newPostgres();
    await click('connections.form.ssh.enabled');
    await type(input('connections.form.ssh.0.auth'), 'key');
    await click('connections.form.ssh.0.keyFile.browse');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ grant: 'key' }));
    expect(input('connections.form.ssh.0.keyFile').value).toBe('/keys/id_work');
  });

  it('says why moving a hop is disabled, and why Add hop is once there are five', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    // One hop: it can move neither way.
    expect(reasonOf('connections.form.ssh.0.up')).toBe('This is already the first hop');
    expect(reasonOf('connections.form.ssh.0.down')).toBe('This is already the last hop');
    await click('connections.form.ssh.add');
    expect(reasonOf('connections.form.ssh.0.down')).toBeNull();
    expect(inert('connections.form.ssh.0.down')).toBe(false);
    expect(reasonOf('connections.form.ssh.1.down')).toBe('This is already the last hop');

    expect(byTestId('connections.form.ssh.add.reason')).toBeNull();
    for (let n = 2; n < 5; n++) await click('connections.form.ssh.add');
    expect(inert('connections.form.ssh.add')).toBe(true);
    expect(byTestId('connections.form.ssh.add.reason')?.textContent?.trim()).toBe(
      'A connection can go through at most 5 hops',
    );
  });

  it('keeps Add hop focusable and inert at five hops, and announces why (disabledReason)', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    for (let n = 1; n < 5; n++) await click('connections.form.ssh.add');
    const hops = (): number =>
      document.querySelectorAll('[data-testid$=".up"][data-testid^="connections.form.ssh."]').length;
    expect(hops()).toBe(5);
    const add = byTestId('connections.form.ssh.add') as HTMLButtonElement;
    expect(add.hasAttribute('disabled')).toBe(false);
    expect(add.getAttribute('aria-disabled')).toBe('true');
    add.focus();
    expect(document.activeElement).toBe(add);
    add.click();
    add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    add.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    await settle();
    expect(hops()).toBe(5);
    expect(reasonOf('connections.form.ssh.add')).toBe('A connection can go through at most 5 hops');
  });

  it('adds hops, autocompletes aliases from ssh.configHosts, and summarises the route', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    expect(byTestId('connections.form.ssh.0.alias')).not.toBeNull();
    const options = [...document.querySelectorAll('#connections-ssh-aliases option')].map(
      (o) => (o as HTMLOptionElement).value,
    );
    expect(options).toEqual(['bastion-eu', 'db-eu']);
    await type(input('connections.form.ssh.0.alias'), 'bastion-eu');
    expect(input('connections.form.ssh.0.host').placeholder).toBe('bastion.eu.example.com');
    await click('connections.form.ssh.add');
    await type(input('connections.form.ssh.1.host'), 'jump.internal');
    await type(input('connections.form.ssh.1.user'), 'deploy');
    await type(input('connections.form.ssh.1.auth'), 'key');
    await type(input('connections.form.ssh.1.keyFile'), '~/.ssh/id_ed25519');
    expect(summary()).toBe('via bastion-eu → jump.internal');

    await click('connections.form.ssh.0.down');
    expect(summary()).toBe('via jump.internal → bastion-eu');
    await click('connections.form.ssh.1.up');
    expect(summary()).toBe('via bastion-eu → jump.internal');

    await click('connections.form.save');
    const saved = [...app.mock.state.connections.values()].find((c) => c.name === 'via-ssh');
    expect(saved?.ssh?.hops).toEqual([
      { alias: 'bastion-eu', host: null, port: null, user: null, auth: 'auto', keyFile: null },
      {
        alias: null,
        host: 'jump.internal',
        port: null,
        user: 'deploy',
        auth: 'key',
        keyFile: '~/.ssh/id_ed25519',
      },
    ]);
  });

  it('removes hops, and turning SSH off drops them', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    await click('connections.form.ssh.add');
    await click('connections.form.ssh.0.remove');
    expect(byTestId('connections.form.ssh.1.alias')).toBeNull();
    await click('connections.form.ssh.0.remove');
    expect(byTestId('connections.form.ssh.0.alias')).toBeNull();
    expect(byTestId('connections.form.ssh.enabled')?.getAttribute('aria-checked')).toBe('false');
  });

  it('allows at most five hops', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    for (let i = 0; i < 4; i++) await click('connections.form.ssh.add');
    expect(inert('connections.form.ssh.add')).toBe(true);
  });

  it('needs a host or alias on every hop', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    expect(off('connections.form.save')).toBe(true);
    expect(byTestId('connections.form.error.ssh.0.host')).toBeNull();
    await type(input('connections.form.ssh.0.host'), '');
    expect(byTestId('connections.form.error.ssh.0.host')).not.toBeNull();
    await type(input('connections.form.ssh.0.host'), 'bastion');
    expect(off('connections.form.save')).toBe(false);
  });

  it("shows a saved connection's hops and their per-hop secrets", async () => {
    app = await mountConnections();
    useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.prodEu });
    await waitFor('connections.form.body');
    expect(input('connections.form.ssh.0.alias').value).toBe('bastion-eu');
    expect(input('connections.form.ssh.1.host').value).toBe('jump-2.eu.internal');
    expect(input('connections.form.ssh.1.auth').value).toBe('key');
    expect(byTestId('connections.form.secret.sshPassphrase:1')).not.toBeNull();
    expect(summary()).toBe('via bastion-eu → jump-2.eu.internal');
  });

  it('sets a hop passphrase to "ask every time"', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    await type(input('connections.form.ssh.0.host'), 'bastion');
    await type(input('connections.form.ssh.0.auth'), 'key');
    await type(input('connections.form.secret.sshPassphrase:0.policy'), 'ask');
    await click('connections.form.save');
    const saved = [...app.mock.state.connections.values()].find((c) => c.name === 'via-ssh');
    expect(saved?.secretPolicy).toEqual({ 'sshPassphrase:0': 'ask' });
  });

  it('moves typed hop secrets with their hop, and drops stored ones whose hop moved', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    await type(input('connections.form.ssh.0.host'), 'first');
    await type(input('connections.form.ssh.0.auth'), 'password');
    await type(input('connections.form.secret.sshPassword:0'), 'hop-secret');
    await click('connections.form.save');
    const saved = [...app.mock.state.connections.values()].find((c) => c.name === 'via-ssh');
    expect(saved?.storedSecrets).toEqual(['sshPassword:0']);

    const requests = watchRequests(app);
    useConnectionsUiStore().openForm({ connectionId: saved?.id ?? null });
    await waitFor('connections.form.body');
    await click('connections.form.ssh.add');
    await type(input('connections.form.ssh.1.host'), 'second');
    await click('connections.form.ssh.0.down');
    await settle();
    expect(input('connections.form.secret.sshPassword:1').placeholder).not.toContain('Saved');
    await click('connections.form.save');
    const draft = (
      requests.find((r) => r.method === 'connections.save')?.params as { draft: { secrets?: unknown } }
    ).draft;
    expect(draft.secrets).toEqual({ 'sshPassword:0': null });
  });
});
