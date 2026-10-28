import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  GROUP_IDS,
  mountConnections,
  settle,
  type,
  waitFor,
  type TestApp,
} from './helpers';

// WP 1.11 scope item 2: the engine picker, driver fields, identity, TLS, validation, create and edit.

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
    for (const engine of ['postgres', 'mysql', 'mariadb', 'sqlite', 'libsql'])
      expect(byTestId(`connections.form.engine.${engine}`)).not.toBeNull();
    expect(byTestId('connections.form.engine.postgres')?.getAttribute('aria-checked')).toBe('true');
    expect(input('connections.form.field.port').value).toBe('5432');
    expect(byTestId('connections.form.field.database')).not.toBeNull();
    expect(byTestId('connections.form.field.options.search_path')).toBeNull();
    await click('connections.form.advanced');
    expect(byTestId('connections.form.field.options.search_path')).not.toBeNull();

    await click('connections.form.engine.mysql');
    expect(input('connections.form.field.port').value).toBe('3306');
    expect(input('connections.form.field.options.charset').value).toBe('utf8mb4');

    await click('connections.form.engine.sqlite');
    expect(byTestId('connections.form.field.file')).not.toBeNull();
    expect(byTestId('connections.form.field.host')).toBeNull();
    expect(byTestId('connections.form.tls.mode')).toBeNull();
  });

  // Review of #452, item 1: SQL Server's Prefer and Require encrypt without checking the certificate, and none of its
  // modes falls back to plain text, so its TLS section says so.
  it('says what each TLS mode does on SQL Server', async () => {
    app = await mountConnections();
    await openNew();
    const option = (mode: string): string | undefined =>
      document
        .querySelector(`[data-testid="connections.form.tls.mode"] option[value="${mode}"]`)
        ?.textContent?.trim();
    expect(option('prefer')).toBe('Prefer (use TLS when the server offers it)');
    expect(byTestId('connections.form.tls.help')).toBeNull();

    await click('connections.form.engine.sqlserver');
    expect(input('connections.form.tls.mode').value).toBe('verify-full');
    expect(option('prefer')).toBe('Prefer (encrypted; the certificate isn’t checked)');
    expect(option('require')).toBe('Require (encrypted; the certificate isn’t checked)');
    expect(option('verify-ca')).toBe('Require and verify the CA and host name');
    expect(option('verify-full')).toBe('Require and verify the CA and host name');
    expect(byTestId('connections.form.tls.help')?.textContent).toContain(
      'SQL Server never falls back to an unencrypted connection',
    );
  });

  // WP 5.6 (plan §2.9): Amazon Redshift is a preview until PR 7 checks it against a live cluster. SQL Server is one
  // too (WP 5.3), as its docs say.
  it('notes that Amazon Redshift and SQL Server are previews, and no other engine', async () => {
    app = await mountConnections();
    await openNew();
    for (const engine of ['postgres', 'cockroachdb', 'mysql', 'mariadb', 'sqlite', 'libsql', 'duckdb']) {
      await click(`connections.form.engine.${engine}`);
      expect(byTestId('connections.form.engine.preview'), engine).toBeNull();
    }
    await click('connections.form.engine.redshift');
    expect(byTestId('connections.form.engine.preview')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Preview: Not checked against a live Amazon Redshift cluster yet.',
    );
    await click('connections.form.engine.sqlserver');
    expect(byTestId('connections.form.engine.preview')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Preview: Not checked against a live SQL Server yet.',
    );
  });

  it("shows a driver's own field labels, and the translated ones where a driver keeps the standard label", async () => {
    app = await mountConnections();
    await openNew();
    const label = (forId: string): string | undefined =>
      document.querySelector(`label[for="${forId}"]`)?.textContent?.trim();
    expect(label('connections-secret-dbPassword')).toBe('Password');
    expect(label('connections-form-database')).toBe('Database');

    await click('connections.form.engine.libsql');
    expect(label('connections-secret-dbPassword')).toBe('Auth token');
    expect(byTestId('connections.form.field.database')).toBeNull();
    await click('connections.form.advanced');
    expect(label('connections-form-database')).toBe('Namespace');
    expect(label('connections-form-host')).toMatch(/^Host\b/);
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
    await click('connections.form.advanced');
    expect(input('connections.form.field.options.create').getAttribute('aria-checked')).toBe('true');
  });

  it('the socket field grants nothing', async () => {
    app = await mountConnections();
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/tmp/mysql.sock']);
    await openNew();
    await click('connections.form.engine.mysql');
    await click('connections.form.advanced');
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
    expect(input('connections.form.save').disabled).toBe(true);
    await fillPostgres();
    expect(input('connections.form.save').disabled).toBe(false);
    await type(input('connections.form.field.port'), '70000');
    expect(input('connections.form.save').disabled).toBe(true);
    expect(byTestId('connections.form.error.port')?.textContent).toContain('1 and 65535');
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
    await type(input('connections.form.group'), GROUP_IDS.shop);
    await type(input('connections.form.environment'), 'staging');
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
    expect(input('connections.form.tls.mode').value).toBe('verify-full');
    expect(input('connections.form.tls.caFile').value).toBe('~/certs/staging-ca.pem');
    await click('connections.form.advanced');
    expect(input('connections.form.field.options.charset').value).toBe('utf8mb4');
    await type(input('connections.form.name'), 'staging');
    await click('connections.form.save');
    const saved = app.mock.state.connections.get(CONNECTION_IDS.stagingShop);
    expect(saved?.name).toBe('staging');
    expect(saved?.storedSecrets).toEqual(['dbPassword']);
    expect(app.mock.state.connections.size).toBe(4);
  });
});
