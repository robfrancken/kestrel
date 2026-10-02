import { afterEach, describe, expect, it } from 'vitest';

import { ids, record, setup, until } from './helpers';

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());
const start = (scenario?: 'errors') => {
  const harness = setup(scenario ? { scenario } : {});
  teardown = harness.close;
  return harness;
};

describe('fixture connections', () => {
  it('has prod-eu, staging-shop, dev-maria and local.sqlite in two groups', async () => {
    const { core } = start();
    const { connections, groups } = await core.connections.list();
    expect(groups).toHaveLength(2);
    expect(connections.map((c) => [c.name, c.engine, c.environment]).sort()).toEqual([
      ['dev-maria', 'mariadb', 'development'],
      ['local.sqlite', 'sqlite', 'local'],
      ['prod-eu', 'postgres', 'production'],
      ['staging-shop', 'mysql', 'staging'],
    ]);
    expect(connections.find((c) => c.name === 'prod-eu')?.ssh?.hops).toHaveLength(2);
  });
});

describe('connections.open', () => {
  it('asks about prod-eu’s host key the first time, then remembers an accepted-and-saved key', async () => {
    const { core } = start();
    const events = record(core, ['connection.state', 'prompt.request']);
    core.on('prompt.request', (p) => {
      void core.prompts.respond({
        promptId: p.promptId,
        response: { kind: 'hostKey', decision: 'acceptAndSave' },
      });
    });
    const info = await core.connections.open({ id: ids.prodEu });
    expect(info).toMatchObject({
      engine: 'postgres',
      currentDatabase: 'shop',
      currentSchema: 'public',
      safety: { level: 'confirmWrites', source: 'environmentDefault' },
    });
    const prompts = events.filter((e) => e.name === 'prompt.request').map((e) => e.payload);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ kind: 'hostKey', hop: 0, host: 'bastion.eu.example.com', port: 22 });
    expect(
      events.filter((e) => e.name === 'connection.state').map((e) => (e.payload as { state: string }).state),
    ).toEqual(['opening', 'sshConnecting', 'sshConnecting', 'connecting', 'ready']);
    expect(
      (await core.knownHosts.list()).some(
        (k) => k.host === 'bastion.eu.example.com' && k.source === 'freetable',
      ),
    ).toBe(true);
    await core.connections.close({ id: ids.prodEu });
    const again = record(core, ['prompt.request']);
    await core.connections.open({ id: ids.prodEu });
    expect(again).toEqual([]);
  });

  it('fails with SSH_HOST_KEY_UNKNOWN when the key is rejected', async () => {
    const { core } = start();
    core.on('prompt.request', (p) => {
      void core.prompts.respond({ promptId: p.promptId, response: { kind: 'hostKey', decision: 'reject' } });
    });
    await expect(core.connections.open({ id: ids.prodEu })).rejects.toMatchObject({
      code: 'SSH_HOST_KEY_UNKNOWN',
    });
    expect(await core.connections.state({ id: ids.prodEu })).toMatchObject({
      state: 'error',
      error: { code: 'SSH_HOST_KEY_UNKNOWN' },
    });
  });

  it('asks dev-maria for its password, and fails with PROMPT_CANCELLED when none is given', async () => {
    const { core } = start();
    core.on('prompt.request', (p) => {
      expect(p).toMatchObject({ kind: 'secret', secret: 'dbPassword', canRemember: true });
      void core.prompts.respond({
        promptId: p.promptId,
        response: { kind: 'secret', value: null, remember: false },
      });
    });
    await expect(core.connections.open({ id: ids.devMaria })).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
  });

  it('cancels the prompt when the open request is cancelled', async () => {
    const { core } = start();
    const cancelled = record(core, ['prompt.cancelled']);
    const controller = new AbortController();
    const opening = core.connections.open({ id: ids.prodEu }, { signal: controller.signal });
    await until(() => true);
    await new Promise((resolve) => setTimeout(resolve, 80));
    controller.abort();
    await expect(opening).rejects.toMatchObject({ code: 'CANCELLED' });
    await until(() => cancelled.length === 1);
  });

  it('fails each fixture connection differently in the errors scenario', async () => {
    const { core } = start('errors');
    await expect(core.connections.open({ id: ids.stagingShop })).rejects.toMatchObject({
      code: 'CONNECTION_REFUSED',
    });
    const test = await core.connections.test({
      draft: { ...(await core.connections.get({ id: ids.devMaria })) },
    });
    expect(test.ok).toBe(false);
    expect(test.steps.find((s) => s.status === 'error')).toMatchObject({
      step: 'auth',
      error: { code: 'AUTH_FAILED' },
    });
  });

  it('rejects calls that need an open connection', async () => {
    const { core } = start();
    await expect(
      core.sessions.state({ connectionId: ids.stagingShop, sessionKey: 'browse' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('connections.test, parseUrl, save and files', () => {
  it('reports each step, failing at tcp for an unreachable host', async () => {
    const { core } = start();
    const draft = { ...(await core.connections.get({ id: ids.stagingShop })), host: 'invalid.example.com' };
    const result = await core.connections.test({ draft });
    expect(result).toMatchObject({ ok: false, serverVersion: null });
    expect(result.steps.map((s) => [s.step, s.status])).toEqual([
      ['tcp', 'error'],
      ['tls', 'skipped'],
    ]);
  });

  it('parses connection URLs and file paths', async () => {
    const { core } = start();
    expect(
      await core.connections.parseUrl({
        url: 'postgresql://ada:s%40cret@db.example.com:6543/app?sslmode=verify-full&search_path=x&foo=1',
      }),
    ).toEqual({
      draft: {
        engine: 'postgres',
        host: 'db.example.com',
        port: 6543,
        database: 'app',
        user: 'ada',
        secrets: { dbPassword: 's@cret' },
        ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
        options: { search_path: 'x' },
      },
      warnings: ['Ignored the "foo" parameter.'],
    });
    expect((await core.connections.parseUrl({ url: 'mariadb://root@localhost/shop' })).draft).toMatchObject({
      engine: 'mariadb',
      port: 3306,
    });
    expect((await core.connections.parseUrl({ url: '/Users/ada/app.db' })).draft).toEqual({
      engine: 'sqlite',
      file: '/Users/ada/app.db',
    });
    await expect(core.connections.parseUrl({ url: 'redis://x' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('keeps secrets write-only: saving records which exist, never their values', async () => {
    const { core } = start();
    const config = await core.connections.get({ id: ids.localSqlite });
    const saved = await core.connections.save({ draft: { ...config, secrets: { 'sshPassword:0': 'pw' } } });
    expect(saved.storedSecrets).toEqual(['sshPassword:0']);
    expect(JSON.stringify(await core.connections.list())).not.toContain('"pw"');
    const cleared = await core.connections.save({ draft: { ...config, secrets: { 'sshPassword:0': null } } });
    expect(cleared.storedSecrets).toEqual([]);
  });

  it('exports and re-imports connections without secrets', async () => {
    const { core, mock } = start();
    await core.connections.exportFile({ ids: [ids.prodEu], filePath: '/x/conns.json' });
    expect(mock.state.files.get('/x/conns.json')).not.toContain('storedSecrets');
    const { imported } = await core.connections.importFile({ filePath: '/x/conns.json' });
    expect((await core.connections.get({ id: imported[0] ?? '' })).storedSecrets).toEqual([]);
    await expect(core.connections.importFile({ filePath: '/nope.json' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
