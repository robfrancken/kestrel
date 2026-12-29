import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useConnectionsUiStore } from '../stores/ui';
import {
  allEngines,
  byTestId,
  click,
  CONNECTION_IDS,
  GROUP_IDS,
  mountConnections,
  openMore,
  settle,
  type,
  waitFor,
  type TestApp,
} from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// WP 1.11 scope item 2: the engine picker, driver fields, identity, TLS, validation, create and edit; UI-4a: the form as
// a page (board NebAdd), with the rarely changed fields under "More".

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

async function openNew(): Promise<void> {
  await click('connections.welcome.new');
  await waitFor('connections.form.body');
}

async function fillPostgres(): Promise<void> {
  await type(input('connections.form.name'), 'analytics');
  await type(input('connections.form.field.host'), 'db.example.com');
  await type(input('connections.form.field.user'), 'reporter');
}

describe('engine and fields', () => {
  it('offers the engines from drivers.list and renders their fields', async () => {
    app = await mountConnections();
    await openNew();
    // The four common engines in the board's order (NebAdd), then More… for the rest.
    const engines = (): string[] =>
      [
        ...document.querySelectorAll<HTMLElement>('[data-testid^="connections.form.engine."][role="radio"]'),
      ].map((card) => card.dataset['testid']?.replace('connections.form.engine.', '') ?? '');
    expect(engines()).toEqual(['postgres', 'mysql', 'mariadb', 'sqlite']);
    expect(byTestId('connections.form.engine.libsql')).toBeNull();
    await allEngines();
    expect(byTestId('connections.form.engine.libsql')).not.toBeNull();
    expect(byTestId('connections.form.engine.more')).toBeNull();
    expect(byTestId('connections.form.engine.postgres')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('connections.form.field.database')).not.toBeNull();
    // Board NebAdd: the port sits beside the host; the advanced fields fold under More.
    expect(input('connections.form.field.port').value).toBe('5432');
    expect(byTestId('connections.form.field.options.search_path')).toBeNull();
    await openMore();
    expect(byTestId('connections.form.field.options.search_path')).not.toBeNull();

    await click('connections.form.engine.mysql');
    expect(input('connections.form.field.port').value).toBe('3306');
    expect(input('connections.form.field.options.charset').value).toBe('utf8mb4');

    await click('connections.form.engine.sqlite');
    expect(byTestId('connections.form.field.file')).not.toBeNull();
    expect(byTestId('connections.form.field.host')).toBeNull();
    expect(byTestId('connections.form.tls.mode')).toBeNull();
  });

  // WP 5.6 (plan §2.9): Amazon Redshift is a preview until PR 7 checks it against a live cluster.
  it('notes that Amazon Redshift is a preview, and no other engine', async () => {
    app = await mountConnections();
    await openNew();
    await allEngines();
    for (const engine of ['postgres', 'cockroachdb', 'mysql', 'mariadb', 'sqlite', 'libsql', 'duckdb']) {
      await click(`connections.form.engine.${engine}`);
      expect(byTestId('connections.form.engine.preview'), engine).toBeNull();
    }
    await click('connections.form.engine.redshift');
    expect(byTestId('connections.form.engine.preview')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Preview: Not checked against a live Amazon Redshift cluster yet.',
    );
  });

  it("shows a driver's own field labels, and the translated ones where a driver keeps the standard label", async () => {
    app = await mountConnections();
    await openNew();
    const label = (forId: string): string | undefined =>
      document.querySelector(`label[for="${forId}"]`)?.textContent?.trim();
    expect(label('connections-secret-dbPassword')).toBe('Password');
    expect(label('connections-form-database')).toBe('Database');

    await allEngines();
    await click('connections.form.engine.libsql');
    expect(label('connections-secret-dbPassword')).toBe('Auth token');
    expect(byTestId('connections.form.field.database')).toBeNull();
    await openMore();
    expect(label('connections-form-database')).toBe('Namespace');
    expect(label('connections-form-host')).toMatch(/^Host\b/);
  });

  it("shows a driver's placeholders as examples, so an empty field doesn't read as filled in", async () => {
    app = await mountConnections();
    await openNew();
    expect(input('connections.form.field.host').placeholder).toBe('e.g. localhost');
    expect(input('connections.form.field.database').placeholder).toBe('e.g. postgres');
    expect(input('connections.form.field.user').placeholder).toBe('');
  });

  it('picks files through the platform dialogs', async () => {
    app = await mountConnections();
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/data/shop.sqlite']);
    await openNew();
    await click('connections.form.engine.sqlite');
    await click('connections.form.field.file.browse');
    expect(openFile).toHaveBeenCalled();
    expect(input('connections.form.field.file').value).toBe('/data/shop.sqlite');
  });

  // ROB-121: a saved path is used only if a dialog granted it for that use.
  it('the SQLite file field grants database and New… turns on create', async () => {
    app = await mountConnections();
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/data/shop.sqlite']);
    const saveFile = vi.spyOn(app.shell.platform, 'saveFile').mockResolvedValue('/data/new.sqlite');
    await openNew();
    await click('connections.form.engine.sqlite');
    await click('connections.form.field.file.browse');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ grant: 'database' }));
    await click('connections.form.field.file.new');
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ grant: 'database' }));
    expect(input('connections.form.field.file').value).toBe('/data/new.sqlite');
    await openMore();
    expect(input('connections.form.field.options.create').getAttribute('aria-checked')).toBe('true');
  });

  // Hunt 5, design call 8: a new SQLite connection is named after its file until the user types a name, and the file
  // field holds the whole path in its title.
  it('names a new SQLite connection after its file until a name is typed, and titles the field with the path', async () => {
    app = await mountConnections();
    const picks = ['/Users/dev/Projects/shop/data/shop.db', '/data/orders.sqlite3', '/data/later.db'];
    vi.spyOn(app.shell.platform, 'openFile').mockImplementation(() => Promise.resolve([picks.shift() ?? '']));
    await openNew();
    await click('connections.form.engine.sqlite');
    await click('connections.form.field.file.browse');
    expect(input('connections.form.name').value).toBe('shop');
    expect(input('connections.form.field.file').title).toBe('/Users/dev/Projects/shop/data/shop.db');
    await click('connections.form.field.file.browse');
    expect(input('connections.form.name').value).toBe('orders');
    await type(input('connections.form.name'), 'Orders archive');
    await click('connections.form.field.file.browse');
    expect(input('connections.form.name').value).toBe('Orders archive');
  });

  it("keeps a saved connection's name when its file changes", async () => {
    app = await mountConnections();
    vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/data/moved.sqlite']);
    useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.localSqlite });
    await waitFor('connections.form.body');
    await click('connections.form.field.file.browse');
    expect(input('connections.form.field.file').value).toBe('/data/moved.sqlite');
    expect(input('connections.form.name').value).toBe('local.sqlite');
  });

  it('the socket field grants nothing', async () => {
    app = await mountConnections();
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/tmp/mysql.sock']);
    await openNew();
    await click('connections.form.engine.mysql');
    await openMore();
    await click('connections.form.field.socketPath.browse');
    expect(openFile).toHaveBeenCalled();
    expect(openFile.mock.calls[0]?.[0]).not.toHaveProperty('grant');
    expect(byTestId('connections.form.field.socketPath.new')).toBeNull();
  });
});

describe('identity', () => {
  it('has name, group, color, environment and safe mode (default: the environment default)', async () => {
    app = await mountConnections();
    await openNew();
    expect(byTestId('connections.form.environment')).not.toBeNull();
    await openMore();
    const group = input('connections.form.group') as unknown as HTMLSelectElement;
    expect([...group.options].map((o) => o.value)).toEqual(['', GROUP_IDS.local, GROUP_IDS.shop]);
    const safeMode = input('connections.form.safeMode') as unknown as HTMLSelectElement;
    expect(safeMode.value).toBe('default');
    expect(safeMode.selectedOptions[0]?.textContent).toContain('Use environment default');
    expect(byTestId('connections.form.color.none')?.getAttribute('aria-checked')).toBe('true');
  });
});

describe('TLS', () => {
  it('sets the mode and the CA, certificate and key files', async () => {
    app = await mountConnections();
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/certs/ca.pem']);
    await openNew();
    await fillPostgres();
    await openMore();
    await type(input('connections.form.tls.mode'), 'verify-full');
    await click('connections.form.tls.caFile.browse');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ grant: 'key' }));
    await type(input('connections.form.tls.certFile'), '/certs/client.pem');
    await type(input('connections.form.tls.keyFile'), '/certs/client.key');
    await click('connections.form.save');
    const saved = [...app.mock.state.connections.values()].find((c) => c.name === 'analytics');
    expect(saved?.ssl).toEqual({
      mode: 'verify-full',
      caFile: '/certs/ca.pem',
      certFile: '/certs/client.pem',
      keyFile: '/certs/client.key',
    });
  });
});

describe('validation and saving', () => {
  it('keeps save disabled until the form is valid, with inline errors', async () => {
    app = await mountConnections();
    await openNew();
    expect(off('connections.form.save')).toBe(true);
    await fillPostgres();
    expect(off('connections.form.save')).toBe(false);
    await openMore();
    await type(input('connections.form.field.port'), '70000');
    expect(off('connections.form.save')).toBe(true);
    expect(byTestId('connections.form.error.port')?.textContent).toContain('1 and 65535');
  });

  it('says why Test and Save are disabled, and counts the fields left to fix', async () => {
    app = await mountConnections();
    await openNew();
    const reason = (): string | null =>
      byTestId('connections.form.disabledReason')?.textContent?.trim() ?? null;
    expect(reason()).toMatch(/^Fill in or correct \d+ fields? first$/);
    await fillPostgres();
    expect(reason()).toBeNull();
    await openMore();
    await type(input('connections.form.field.port'), '70000');
    expect(reason()).toBe('Fill in or correct 1 field first');
    expect(off('connections.form.test')).toBe(true);
  });

  it("opens without errors and shows a field's error once the user leaves it", async () => {
    app = await mountConnections();
    await openNew();
    expect(byTestId('connections.form.error.name')).toBeNull();
    expect(byTestId('connections.form.error.host')).toBeNull();
    input('connections.form.name').dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle();
    expect(byTestId('connections.form.error.name')?.textContent).toContain('Required');
    expect(byTestId('connections.form.error.host')).toBeNull();
  });

  it('creates a connection through connections.save and updates the shell store', async () => {
    app = await mountConnections();
    await openNew();
    await fillPostgres();
    await openMore();
    await type(input('connections.form.group'), GROUP_IDS.shop);
    await click('connections.form.environment.staging');
    await type(input('connections.form.safeMode'), 'confirmWrites');
    await click('connections.form.color.#7c3aed');
    await click('connections.form.save');
    const saved = [...app.mock.state.connections.values()].find((c) => c.name === 'analytics');
    expect(saved).toMatchObject({
      engine: 'postgres',
      host: 'db.example.com',
      port: 5432,
      user: 'reporter',
      groupId: GROUP_IDS.shop,
      environment: 'staging',
      safeMode: 'confirmWrites',
      color: '#7c3aed',
    });
    expect(useConnectionsStore().byId(saved?.id ?? null)?.name).toBe('analytics');
    expect(useConnectionsUiStore().form).toBeNull();
    await settle();
    expect(byTestId(`connections.tree.row.${saved?.id ?? ''}`)).not.toBeNull();
  });

  it('edits an existing connection in place', async () => {
    app = await mountConnections();
    useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.stagingShop });
    await waitFor('connections.form');
    await settle();
    expect(input('connections.form.name').value).toBe('staging-shop');
    expect(byTestId('connections.form.engine.mysql')?.getAttribute('aria-checked')).toBe('true');
    expect(input('connections.form.field.host').value).toBe('staging-db.example.com');
    await openMore();
    expect(input('connections.form.tls.mode').value).toBe('verify-full');
    expect(input('connections.form.tls.caFile').value).toBe('~/certs/staging-ca.pem');
    expect(input('connections.form.field.options.charset').value).toBe('utf8mb4');
    await type(input('connections.form.name'), 'staging');
    await click('connections.form.save');
    const saved = app.mock.state.connections.get(CONNECTION_IDS.stagingShop);
    expect(saved?.name).toBe('staging');
    expect(saved?.storedSecrets).toEqual(['dbPassword']);
    expect(app.mock.state.connections.size).toBe(4);
  });
});

describe('the page', () => {
  it("takes the start page's place, titled Add a database, and Back returns to the list", async () => {
    app = await mountConnections();
    await openNew();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(byTestId('connections.tree')).toBeNull();
    expect(byTestId('connections.form.title')?.textContent).toBe('Add a database');
    expect(byTestId('connections.form.cancel')?.textContent).toBe('← Databases');
    expect(byTestId('connections.form.passwordNote')?.textContent).toContain('secret storage');
    await click('connections.form.cancel');
    expect(useConnectionsUiStore().form).toBeNull();
    expect(await waitFor('connections.tree')).not.toBeNull();
  });

  it('takes focus when it opens and gives it back to what opened it', async () => {
    app = await mountConnections();
    (await waitFor('connections.welcome.new')).focus();
    await openNew();
    expect(document.activeElement).toBe(byTestId('connections.form'));
    await click('connections.form.cancel');
    await settle();
    expect(document.activeElement).toBe(byTestId('connections.welcome.new'));
  });

  it('goes back with Escape, as the dialog closed with it', async () => {
    app = await mountConnections();
    await openNew();
    input('connections.form.name').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await settle();
    expect(useConnectionsUiStore().form).toBeNull();
  });

  it("is titled with a saved connection's name when editing it", async () => {
    app = await mountConnections();
    useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.stagingShop });
    await waitFor('connections.form.body');
    await settle();
    expect(byTestId('connections.form.title')?.textContent).toBe('staging-shop');
  });

  it("gives each environment's card its protection in a few words, and no line repeating the chosen one", async () => {
    app = await mountConnections();
    await openNew();
    const line = (env: string): string =>
      byTestId(`connections.form.environment.${env}.help`)?.textContent?.trim() ?? '';
    await click('connections.form.environment.staging');
    // Board NebAdd: each environment is a pick card with its protection in a few words.
    expect(byTestId('connections.form.environment.staging')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('connections.form.environment.production')?.getAttribute('aria-checked')).toBe('false');
    expect(line('staging')).toBe('Asks before changes');
    expect(byTestId('connections.form.environmentHint')).toBeNull();
    // The connection's own safe mode is what each card says it would run at.
    await openMore();
    await type(input('connections.form.safeMode'), 'readOnly');
    expect(line('staging')).toBe('Read-only');
    expect(line('local')).toBe('Read-only');
  });

  it('moves the environment with the arrow keys, as a radio group does', async () => {
    app = await mountConnections();
    await openNew();
    const staging = byTestId('connections.form.environment.staging') as HTMLButtonElement;
    await click('connections.form.environment.staging');
    staging.focus();
    staging.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    // The radio group checks the item its focus moved to a tick later, so a busy machine waits for it.
    await vi.waitFor(() =>
      expect(byTestId('connections.form.environment.production')?.getAttribute('aria-checked')).toBe('true'),
    );
    expect(document.activeElement).toBe(byTestId('connections.form.environment.production'));
    expect(byTestId('connections.form.environment.production')?.getAttribute('tabindex')).toBe('0');
    expect(staging.getAttribute('tabindex')).toBe('-1');
  });

  it('names what is under More, and keeps it open while a field in it has an error', async () => {
    app = await mountConnections();
    await openNew();
    const expanded = (): string | null | undefined =>
      byTestId('connections.form.more.toggle')?.getAttribute('aria-expanded');
    // Board NebAdd: "More", then the name of each thing in it, in words (calm-UI pass).
    const chips = [
      ...(byTestId('connections.form.more.toggle')?.querySelectorAll('[data-slot="more-fold-name"]') ?? []),
    ].map((name) => name.textContent?.trim());
    expect(chips).toEqual([
      'TLS',
      'Options',
      'Sign in',
      'Cloud tunnel',
      'Safe mode',
      'Group',
      'Colour',
      'SQL on connect',
      'Command first',
    ]);
    await openMore();
    await click('connections.form.startup.toggle');
    await click('connections.form.preConnect.enabled');
    await type(input('connections.form.preConnect.cwd'), 'work');
    await click('connections.form.more.toggle');
    expect(expanded()).toBe('true');
    expect(byTestId('connections.form.error.preConnect.cwd')).not.toBeNull();
    // Fixed, it closes as it was asked to.
    await type(input('connections.form.preConnect.cwd'), '/Users/me/work');
    expect(expanded()).toBe('false');
  });

  it('Save and open saves the connection and opens it', async () => {
    app = await mountConnections();
    await openNew();
    await click('connections.form.engine.sqlite');
    await type(input('connections.form.name'), 'scratch');
    await type(input('connections.form.field.file'), ':memory:');
    await click('connections.form.saveAndConnect');
    await settle(100);
    const saved = [...app.mock.state.connections.values()].find((c) => c.name === 'scratch');
    expect(saved).toBeDefined();
    expect(useConnectionsUiStore().form).toBeNull();
    expect(app.shell.workspace.activeConnectionId).toBe(saved?.id);
  });

  it("opens in front of the window's connection, and Back shows that connection again", async () => {
    app = await mountConnections();
    await app.shell.featureContext.commands.execute('connections.open', {
      connectionId: CONNECTION_IDS.localSqlite,
    });
    await settle(50);
    expect(app.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.localSqlite);
    await app.shell.featureContext.commands.execute('connections.edit', {});
    await waitFor('connections.form.body');
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    expect(byTestId('connections.form.cancel')?.textContent).toBe('← local.sqlite');
    await click('connections.form.cancel');
    expect(app.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.localSqlite);
  });

  it('leaves Home to show the form', async () => {
    app = await mountConnections();
    app.shell.workspace.home = true;
    await app.shell.featureContext.commands.execute('connections.new');
    expect(app.shell.workspace.home).toBe(false);
    expect(await waitFor('connections.form.body')).not.toBeNull();
  });
});
