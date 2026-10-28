import type { ConnectionDraft, EnvironmentTag } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract } from './_harness';

// mcp.* (WP 5.18, 2.39.0, 02 §5.ap): the suite MCP server's switch, each connection's access, the readable sources and
// the activity log. Owner: WP 5.18. Every param is bounded, so the bounds case runs on both targets now: the RPC server
// refuses it before any handler. The rest run on the mock until WP 5.18's PR 2 implements the bridge in the core.

const MOCK = { mockOnly: '5.18' } as const;

const draft = (name: string, environment: EnvironmentTag): ConnectionDraft => ({
  name,
  engine: 'postgres',
  groupId: null,
  color: null,
  environment,
  safeMode: 'default',
  host: 'localhost',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'me',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
});

const saved = async (core: CoreClient, name: string, environment: EnvironmentTag): Promise<string> =>
  (await core.connections.save({ draft: draft(name, environment) })).id;

contract('mcp', ({ test }) => {
  test('refuses unbounded params before anything runs', async ({ core }) => {
    const refused = (call: Promise<unknown>) => expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await refused(core.mcp.access.set({ connectionId: 'c1', read: false, writes: true }));
    await refused(core.mcp.access.set({ connectionId: '', read: true, writes: false }));
    await refused(
      core.mcp.access.set({ connectionId: 'c1', read: true, writes: false, confirmName: 'x'.repeat(257) }),
    );
    await refused(core.mcp.sources.set({ source: 'logs' as never, enabled: true }));
    await refused(core.mcp.activity.list({ limit: 501 }));
    await refused(core.mcp.setEnabled({ enabled: 'yes' as never }));
  });

  test(
    'status shows no clients while off',
    async ({ core }) => {
      await expect(core.mcp.status()).resolves.toMatchObject({
        enabled: false,
        listening: false,
        clients: [],
      });
      await core.mcp.setEnabled({ enabled: true });
      await core.mcp.setEnabled({ enabled: false });
      await expect(core.mcp.status()).resolves.toMatchObject({
        enabled: false,
        listening: false,
        clients: [],
      });
    },
    MOCK,
  );

  test(
    'lists access only for opted-in connections',
    async ({ core }) => {
      const local = await saved(core, 'mcp-local', 'local');
      const dev = await saved(core, 'mcp-dev', 'development');
      await core.mcp.access.set({ connectionId: local, read: true, writes: true });
      await core.mcp.access.set({ connectionId: dev, read: true, writes: false });
      await core.mcp.access.set({ connectionId: dev, read: false, writes: false });
      const access = await core.mcp.access.list();
      expect(access.map((a) => a.connectionId)).toEqual([local]);
      expect(access[0]).toMatchObject({ read: true, writes: true, needsConfirm: false });
    },
    MOCK,
  );

  test(
    'access.set refuses writes on production',
    async ({ core }) => {
      const prod = await saved(core, 'mcp-prod', 'production');
      await expect(
        core.mcp.access.set({ connectionId: prod, read: true, writes: true, confirmName: 'mcp-prod' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'protectedEnvironment' } });
    },
    MOCK,
  );

  test(
    'access.set needs the name for production',
    async ({ core }) => {
      const prod = await saved(core, 'mcp-prod', 'production');
      await expect(
        core.mcp.access.set({ connectionId: prod, read: true, writes: false }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'nameMismatch' },
      });
      await expect(
        core.mcp.access.set({ connectionId: prod, read: true, writes: false, confirmName: 'mcp-prod' }),
      ).resolves.toMatchObject({ read: true, writes: false, needsConfirm: false });
    },
    MOCK,
  );

  test(
    'access shows needsConfirm after a connection becomes protected',
    async ({ core }) => {
      const id = await saved(core, 'mcp-dev', 'development');
      await core.mcp.access.set({ connectionId: id, read: true, writes: true });
      await core.connections.save({ draft: { ...draft('mcp-dev', 'staging'), id } });
      await expect(core.mcp.access.list()).resolves.toEqual([
        expect.objectContaining({ connectionId: id, read: true, needsConfirm: true }),
      ]);
    },
    MOCK,
  );

  test(
    'snippets carry the launcher, never the token or a pipe name',
    async ({ core }) => {
      await core.mcp.setEnabled({ enabled: true });
      const snippets = await core.mcp.snippets();
      for (const snippet of snippets) {
        // A pipe name, raw or escaped in JSON, and anything shaped like the 32-byte base64url token.
        expect(snippet.text.toLowerCase(), snippet.client).not.toContain('pipe\\');
        expect(snippet.text, snippet.client).not.toMatch(/[A-Za-z0-9_-]{43}/);
        expect(snippet.text, snippet.client).not.toContain('bridge.json');
      }
      await core.mcp.setEnabled({ enabled: false });
    },
    MOCK,
  );

  test(
    'rotating the token answers nothing and leaves the switch as it was',
    async ({ core }) => {
      await core.mcp.setEnabled({ enabled: true });
      await expect(core.mcp.rotateToken()).resolves.toBeNull();
      await expect(core.mcp.status()).resolves.toMatchObject({ enabled: true, listening: true, clients: [] });
      await core.mcp.setEnabled({ enabled: false });
      await expect(core.mcp.rotateToken()).resolves.toBeNull();
      await expect(core.mcp.status()).resolves.toMatchObject({ enabled: false, listening: false });
    },
    MOCK,
  );

  test(
    'lists no activity before any agent connects, and honours the limit',
    async ({ core }) => {
      await expect(core.mcp.activity.list({})).resolves.toEqual([]);
      await expect(core.mcp.activity.list({ limit: 1 })).resolves.toEqual([]);
    },
    MOCK,
  );

  test(
    'turns a source on, and says so to every window',
    async ({ core, openWindow }) => {
      const other = openWindow('w2');
      const changed = new Promise((resolve) => {
        const off = other.on('mcp.changed', (status) => {
          off();
          resolve(status.sources);
        });
      });
      await core.mcp.sources.set({ source: 'findings', enabled: true });
      await expect(changed).resolves.toEqual({ findings: true, requests: false, deploys: false });
    },
    MOCK,
  );
});
