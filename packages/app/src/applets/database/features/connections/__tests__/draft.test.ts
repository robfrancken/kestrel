import type { DriverInfo } from '@suite/contracts';
import { createMockCore } from '@suite/mock-core';
import { afterEach, describe, expect, it } from 'vitest';

import { blankDraft, withEngine } from '../stores/draft';
import { byTestId, click, mountConnections, waitFor, watchRequests, type TestApp } from './helpers';

// WP 5.2 PR 6: the form lists the drivers each time it opens, so a driver installed or removed meanwhile shows.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the connection draft', () => {
  it('lists drivers each time the form opens', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    for (let i = 0; i < 2; i++) {
      await click('connections.welcome.new');
      await waitFor('connections.form.body');
      await click('connections.form.cancel');
    }
    expect(requests.filter((r) => r.method === 'drivers.list')).toHaveLength(2);
  });
});

/** The drivers the mock lists, a copy of the real drivers' infos. */
async function mockDrivers(): Promise<Record<string, DriverInfo>> {
  const mock = createMockCore();
  try {
    const list = await mock.createClient({ windowId: 'draft' }).drivers.list();
    return Object.fromEntries(list.map((driver) => [driver.engine, driver]));
  } finally {
    mock.close();
  }
}

// Review of #452, item 1 (a coordinator decision), and WP 5.5: SQL Server's Prefer and Require don't check the
// certificate, and Redshift's and ClickHouse Cloud's certificates chain to public authorities, so a new connection to
// any of them starts at verify-full. Every other engine with TLS starts at prefer.
describe('the TLS mode a draft starts with', () => {
  it('is verify-full for SQL Server, Redshift and ClickHouse, prefer for the other engines with TLS, and off for files', async () => {
    const drivers = await mockDrivers();
    const mode = (engine: string): string => blankDraft(drivers[engine]!).ssl.mode;
    for (const engine of ['sqlserver', 'redshift', 'clickhouse'])
      expect(mode(engine), engine).toBe('verify-full');
    for (const engine of ['postgres', 'cockroachdb', 'mysql', 'mariadb', 'libsql'])
      expect(mode(engine), engine).toBe('prefer');
    for (const engine of ['sqlite', 'duckdb']) expect(mode(engine), engine).toBe('disable');
  });

  it('follows a switch of engine while it is the old engine’s default, and keeps a mode the user chose', async () => {
    const drivers = await mockDrivers();
    const { postgres, mysql, clickhouse, sqlite, sqlserver, redshift } = drivers;
    const switched = (from: DriverInfo, to: DriverInfo, mode?: 'disable' | 'require') => {
      const draft = blankDraft(from);
      if (mode) draft.ssl = { ...draft.ssl, mode };
      return withEngine(draft, from, to).ssl.mode;
    };
    expect(switched(postgres!, clickhouse!)).toBe('verify-full');
    expect(switched(sqlite!, clickhouse!)).toBe('verify-full');
    expect(switched(clickhouse!, postgres!)).toBe('prefer');
    expect(switched(clickhouse!, sqlite!)).toBe('disable');
    expect(switched(postgres!, mysql!)).toBe('prefer');
    expect(switched(sqlite!, postgres!)).toBe('prefer');
    expect(switched(postgres!, clickhouse!, 'require')).toBe('require');
    expect(switched(postgres!, clickhouse!, 'disable')).toBe('disable');
    expect(switched(clickhouse!, postgres!, 'disable')).toBe('disable');
    expect(switched(postgres!, sqlserver!)).toBe('verify-full');
    expect(switched(sqlite!, sqlserver!)).toBe('verify-full');
    expect(switched(sqlserver!, mysql!)).toBe('prefer');
    expect(switched(postgres!, redshift!)).toBe('verify-full');
    expect(switched(sqlserver!, clickhouse!)).toBe('verify-full');
    expect(switched(postgres!, sqlserver!, 'require')).toBe('require');
  });

  it('keeps the CA and client-certificate files while the mode follows the engine', async () => {
    const { postgres, clickhouse } = await mockDrivers();
    const draft = blankDraft(postgres!);
    draft.ssl = { ...draft.ssl, caFile: '/certs/ca.pem' };
    expect(withEngine(draft, postgres!, clickhouse!).ssl).toEqual({
      mode: 'verify-full',
      caFile: '/certs/ca.pem',
      certFile: null,
      keyFile: null,
    });
  });
});

// WP 5.5 (plan §2.4): through an SSH tunnel the port is the server's HTTP port, which the field's help says.
describe('the ClickHouse form', () => {
  it('starts verifying TLS, and shows the port field’s help about 8443, 8123 and SSH tunnels', async () => {
    app = await mountConnections();
    await click('connections.welcome.new');
    await waitFor('connections.form.body');
    await click('connections.form.engine.clickhouse');
    expect((byTestId('connections.form.tls.mode') as HTMLInputElement | null)?.value).toBe('verify-full');
    const port = document.querySelector('label[for="connections-form-port"]')?.parentElement;
    expect(port?.textContent?.replace(/\s+/g, ' ')).toContain(
      'Empty: 8443 for HTTPS, or 8123 for plain HTTP to this computer. Through an SSH tunnel, enter the server’s HTTP port (8123).',
    );
  });
});
