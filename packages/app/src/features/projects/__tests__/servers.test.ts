import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRIMARY_BUTTON } from '#app/shared/components/__tests__/buttons';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';
import { useProjectsStore } from '../stores/projects';
import { useServersStore } from '../stores/servers';
import {
  byTestId,
  click,
  mountProjects,
  openMenu,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Suite integration §5.4, I4 task 6: Settings → Servers lists, creates, edits, tests and removes Servers.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

async function type(testId: string, value: string): Promise<void> {
  const input = (await waitFor(testId)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

async function openServers(options: Parameters<typeof mountProjects>[0] = {}): Promise<void> {
  app = await mountProjects(options);
  await app.shell.commands.execute('settings.open', { section: 'servers' });
  await waitFor('projects.servers');
  await settle(20);
}

/** Runs one of shop-prod's ··· menu items (Settings v2: Test, Edit and Delete sit in the card's menu). */
async function serverAction(action: 'edit' | 'test' | 'remove'): Promise<void> {
  await openMenu(`projects.servers.more.${SAVED_SERVER_IDS.shopProd}`);
  await click(`projects.servers.${action}.${SAVED_SERVER_IDS.shopProd}`);
}
describe('Settings → Servers', () => {
  it('is listed only with labs.projects on', async () => {
    app = await mountProjects({ settings: { 'labs.projects': false } });
    await app.shell.commands.execute('settings.open');
    await waitFor('settings.sections');
    expect(byTestId('settings.sections.servers')).toBeNull();
    await app.shell.settings.set('labs.projects', true);
    await settle();
    expect(byTestId('settings.sections.servers')).not.toBeNull();
  });

  it('lists the saved Servers', async () => {
    await openServers();
    const item = await waitFor(`projects.servers.item.${SAVED_SERVER_IDS.shopProd}`);
    expect(item.textContent).toContain('shop-prod');
    expect(item.textContent).toContain('deploy@shop-prod.example.com:22');
    expect(item.textContent).toContain('via 1 jump host');
    expect(item.textContent).not.toContain('|');
  });

  it('creates a Server with a jump host', async () => {
    await openServers();
    await click('projects.servers.new');
    await waitFor('projects.servers.form');
    await type('projects.servers.form.name', 'staging-box');
    await type('projects.servers.form.host', 'staging.example.com');
    await type('projects.servers.form.user', 'deploy');
    await click('projects.servers.form.addJump');
    await type('projects.servers.form.jump.0.host', 'bastion.example.com');
    await click('projects.servers.form.save');
    await until(() => byTestId('projects.servers.form') === null);
    const created = useServersStore().servers.find((s) => s.name === 'staging-box');
    expect(created).toMatchObject({ host: 'staging.example.com', user: 'deploy', port: 22 });
    expect(created?.jumpHosts[0]?.host).toBe('bastion.example.com');
  });

  it('the server key and jump host key fields have Browse with grant key', async () => {
    await openServers();
    const openFile = vi.spyOn(app!.shell.platform, 'openFile').mockResolvedValue(['/keys/id_work']);
    await click('projects.servers.new');
    await waitFor('projects.servers.form');
    await type('projects.servers.form.name', 'staging-box');
    await type('projects.servers.form.host', 'staging.example.com');
    await type('projects.servers.form.user', 'deploy');
    await click('projects.servers.form.keyPath.browse');
    expect(openFile).toHaveBeenLastCalledWith(expect.objectContaining({ grant: 'key' }));
    expect((byTestId('projects.servers.form.keyPath') as HTMLInputElement).value).toBe('/keys/id_work');
    await click('projects.servers.form.addJump');
    await type('projects.servers.form.jump.0.host', 'bastion.example.com');
    await click('projects.servers.form.jump.0.keyFile.browse');
    expect(openFile).toHaveBeenLastCalledWith(expect.objectContaining({ grant: 'key' }));
    await type('projects.servers.form.keyPath', '');
    await click('projects.servers.form.save');
    await until(() => byTestId('projects.servers.form') === null);
    const created = useServersStore().servers.find((s) => s.name === 'staging-box');
    expect(created?.keyPath).toBeNull();
    expect(created?.jumpHosts[0]?.keyFile).toBe('/keys/id_work');
  });

  it('the form dialog has Save as its only default button', async () => {
    await openServers();
    await click('projects.servers.new');
    const dialog = await waitFor('projects.servers.form');
    expect(dialog.querySelectorAll(PRIMARY_BUTTON)).toHaveLength(1);
    expect(byTestId('projects.servers.form.save')?.matches(PRIMARY_BUTTON)).toBe(true);
  });

  it('lists Servers as cards, with Add a server in the page header (Settings v2, board SetServers)', async () => {
    await openServers();
    await waitFor('projects.servers');
    expect(byTestId('settings.page.actions')?.contains(byTestId('projects.servers.new'))).toBe(true);
    const item = byTestId(`projects.servers.item.${SAVED_SERVER_IDS.shopProd}`);
    expect(item?.querySelector('[data-slot="card"]')).not.toBeNull();
    expect(byTestId(`projects.servers.state.${SAVED_SERVER_IDS.shopProd}`)?.textContent?.trim()).toBe(
      'Not checked',
    );
  });

  it('picks how to sign in from segmented choices, with Cancel as the secondary button (board SetServerForm v2)', async () => {
    await openServers();
    await click('projects.servers.new');
    const auth = await waitFor('projects.servers.form.auth');
    expect(auth.getAttribute('role')).toBe('radiogroup');
    expect(byTestId('projects.servers.form.auth.auto')?.getAttribute('aria-checked')).toBe('true');
    await click('projects.servers.form.auth.password');
    expect(byTestId('projects.servers.form.auth.password')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('projects.servers.form.cancel')?.getAttribute('data-variant')).toBe('secondary');
  });

  it('edits a Server', async () => {
    await openServers();
    await serverAction('edit');
    await type('projects.servers.form.port', '2222');
    await click('projects.servers.form.save');
    await until(() => useServersStore().servers[0]?.port === 2222);
  });

  it('warns, then asks on Save, when a Server’s environment gets looser', async () => {
    await openServers();
    await serverAction('edit');
    expect(byTestId('projects.servers.form')?.textContent).toContain('How careful');
    expect(byTestId('projects.servers.form.looser')).toBeNull();
    const select = (await waitFor('projects.servers.form.environment')) as HTMLSelectElement;
    select.value = 'local';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor('projects.servers.form.looser');
    void click('projects.servers.form.save');
    await waitFor('shell.dialog');
    await click('shell.dialog.cancel');
    await settle(20);
    expect(byTestId('projects.servers.form')).not.toBeNull();
    expect(useServersStore().servers.find((s) => s.id === SAVED_SERVER_IDS.shopProd)?.environment).toBe(
      'production',
    );

    void click('projects.servers.form.save');
    await waitFor('shell.dialog');
    await click('shell.dialog.confirm');
    await until(
      () =>
        useServersStore().servers.find((s) => s.id === SAVED_SERVER_IDS.shopProd)?.environment === 'local',
    );
  });

  it('tests a Server and shows the round trip', async () => {
    await openServers();
    await serverAction('test');
    expect((await waitFor(`projects.servers.testOk.${SAVED_SERVER_IDS.shopProd}`)).textContent).toMatch(
      /\d+ ms/,
    );
  });

  it('refuses to delete a Server in use and shows its uses', async () => {
    await openServers();
    void serverAction('remove');
    await waitFor('shell.dialog');
    await click('shell.dialog.confirm');
    const uses = await waitFor(`projects.servers.inUse.${SAVED_SERVER_IDS.shopProd}`);
    expect(uses.textContent).toContain('shop · production');
    expect(useServersStore().servers).toHaveLength(1);
  });

  // 2.56.0: a connection that tunnels through the Server keeps it too, and the list names the connection.
  it('names the connections that tunnel through a Server it refuses to delete', async () => {
    await openServers();
    app?.mock.state.projectLinks.splice(0);
    const [connection] = [...(app?.mock.state.connections.values() ?? [])];
    if (!connection) throw new Error('No fixture connection');
    connection.sshServerId = SAVED_SERVER_IDS.shopProd;
    void serverAction('remove');
    await waitFor('shell.dialog');
    await click('shell.dialog.confirm');
    const uses = await waitFor(`projects.servers.inUse.${SAVED_SERVER_IDS.shopProd}`);
    expect(uses.textContent).toContain(`${connection.name} · database connection`);
    expect(useServersStore().servers).toHaveLength(1);
  });

  it('opens the new-Server form from projects.newServer, so another feature can offer it', async () => {
    app = await mountProjects({ settings: { 'labs.projects': false } });
    await app.shell.commands.execute('projects.newServer');
    expect(await waitFor('projects.servers.form')).not.toBeNull();
  });

  it('deletes a Server nothing uses, after a confirm that names it', async () => {
    await openServers();
    app?.mock.state.projectLinks.splice(0);
    await openMenu(`projects.servers.more.${SAVED_SERVER_IDS.shopProd}`);
    const button = byTestId(`projects.servers.remove.${SAVED_SERVER_IDS.shopProd}`);
    expect(button?.textContent?.trim()).toBe('Delete server…');
    void click(`projects.servers.remove.${SAVED_SERVER_IDS.shopProd}`);
    expect((await waitFor('shell.dialog')).textContent).toContain("can't be undone");
    expect(byTestId('shell.dialog.confirm')?.textContent?.trim()).toBe('Delete server');
    await click('shell.dialog.confirm');
    await until(() => useServersStore().servers.length === 0);
    expect(byTestId('projects.servers.empty')).not.toBeNull();
  });

  // The polish pass (2026-12-24): a new Server's empty fields aren't marked on open; a field shows its error once it is
  // left, and every field does after a Save that found one, which saves nothing.
  it("shows a field's error once it is left, or every error after Save, never on open", async () => {
    await openServers();
    await click('projects.servers.new');
    await waitFor('projects.servers.form');
    const invalid = (field: string) =>
      byTestId(`projects.servers.form.${field}`)?.getAttribute('aria-invalid');
    expect(invalid('name')).toBeNull();
    expect(invalid('host')).toBeNull();
    expect(byTestId('projects.servers.form.saveBlocked')).toBeNull();
    byTestId('projects.servers.form.name')?.dispatchEvent(new FocusEvent('blur'));
    await settle();
    expect(invalid('name')).toBe('true');
    expect(invalid('host')).toBeNull();
    await click('projects.servers.form.save');
    expect(invalid('host')).toBe('true');
    expect(byTestId('projects.servers.form')).not.toBeNull();
    expect(useServersStore().servers.some((server) => server.name === '')).toBe(false);
  });

  // UI clarity, pass 2: Save and Add jump host say why they're off, and Remove asks once when pressed twice.
  it('says why Save and Add jump host are off, and the reason goes once it no longer applies', async () => {
    await openServers();
    await click('projects.servers.new');
    await waitFor('projects.servers.form');
    await click('projects.servers.form.save');
    expect(byTestId('projects.servers.form.saveBlocked')?.textContent).toContain('Check this field');
    await type('projects.servers.form.name', 'staging-box');
    await type('projects.servers.form.host', 'staging.example.com');
    await type('projects.servers.form.user', 'deploy');
    expect(byTestId('projects.servers.form.saveBlocked')).toBeNull();

    expect(byTestId('projects.servers.form.addJumpBlocked')).toBeNull();
    for (let i = 0; i < 4; i++) await click('projects.servers.form.addJump');
    expect(inert('projects.servers.form.addJump')).toBe(true);
    expect(byTestId('projects.servers.form.addJumpBlocked')?.textContent?.trim()).toBe(
      'A server goes through at most 4 jump hosts.',
    );
    await click('projects.servers.form.jump.3.remove');
    expect(byTestId('projects.servers.form.addJumpBlocked')).toBeNull();
  });

  // disabledReason rollout: a button that's off still takes focus, ignores presses and announces its reason.
  it('keeps Add jump host focusable at the limit, ignores presses and announces why', async () => {
    await openServers();
    await click('projects.servers.new');
    await waitFor('projects.servers.form');
    for (let i = 0; i < 4; i++) await click('projects.servers.form.addJump');
    const button = byTestId('projects.servers.form.addJump')!;
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute('disabled')).toBe(false);
    button.click();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(byTestId('projects.servers.form.jump.4')).toBeNull();
    expect(reasonOf('projects.servers.form.addJump')).toBe('A server goes through at most 4 jump hosts.');
    await click('projects.servers.form.jump.3.remove');
    expect(inert('projects.servers.form.addJump')).toBe(false);
    expect(reasonOf('projects.servers.form.addJump')).toBeNull();
  });

  it('asks once when Remove is pressed twice, and Cancel keeps the Server', async () => {
    await openServers();
    const confirm = vi.spyOn(app!.shell.dialogs, 'confirm');
    await openMenu(`projects.servers.more.${SAVED_SERVER_IDS.shopProd}`);
    const remove = await waitFor(`projects.servers.remove.${SAVED_SERVER_IDS.shopProd}`);
    remove.click();
    remove.click();
    await waitFor('shell.dialog');
    expect(confirm).toHaveBeenCalledTimes(1);
    await click('shell.dialog.cancel');
    await settle(10);
    expect(useServersStore().servers.some((s) => s.id === SAVED_SERVER_IDS.shopProd)).toBe(true);
  });

  it("the overview's Create new… → Server opens the same form and links the new Server", async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    useProjectsStore().select(PROJECT_IDS.shop);
    await app.shell.commands.execute('projects.showOverview');
    await openMenu('projects.overview.environment.staging.more');
    await openMenu('projects.overview.createNew.staging');
    await click('projects.overview.create.staging.shared.server');
    await type('projects.servers.form.name', 'shop-staging');
    await type('projects.servers.form.host', 'staging.shop.example.com');
    await click('projects.servers.form.save');
    await until(() => useServersStore().servers.some((s) => s.name === 'shop-staging'));
    const id = useServersStore().servers.find((s) => s.name === 'shop-staging')?.id ?? '';
    await waitFor(`projects.overview.link.shared.server.${id}`);
  });
});
