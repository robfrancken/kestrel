import { withBrand } from '@suite/brand';
import {
  CONNECTION_PROPOSAL_TTL_MS,
  CONNECTION_PROPOSALS_MAX,
  CONNECTION_PROPOSALS_PER_CLIENT_MAX,
  type ConnectionDraft,
} from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listProposals, proposeFor } from '#core/mcp-bridge/database/propose';
import { withEnvPassword } from '#core/importers/site-env';
import { agent, project, useBridge, type BridgeFixture } from './harness';

// 2.84.0 (briefs/add-db-from-env-and-mcp.md, PR 3): a connection an agent proposes. The core holds it in memory, its
// password with it; a window lists it with no secret, and nothing is saved or connected until the user saves the
// filled form. The password reaches no window, log, activity entry or error message.

const PASSWORD = 'pr0posed-S3cret';
const URL = `mysql://root:${PASSWORD}@127.0.0.1:3306/migrationexplorer`;

async function setUp(f: BridgeFixture) {
  await f.app.mcp.setEnabled({ enabled: true });
  const shop = await project(f, 'shop', [
    { key: 'production', name: 'Production', tag: 'production' },
    { key: 'local', name: 'Local', tag: 'local' },
  ]);
  return { shop, inShop: (name?: string) => agent(f, { root: shop.root, ...(name ? { name } : {}) }) };
}

const changes = (f: BridgeFixture) => {
  const seen = vi.fn();
  f.app.on('connections.proposals.changed', seen);
  return seen;
};

/** Every secret-free surface a window or an agent reads, as text. */
const visible = async (f: BridgeFixture) =>
  JSON.stringify([await f.app.connections.proposals.list(), await f.app.mcp.activity.list({})]);

describe('bridge.proposeConnection', () => {
  const f = useBridge();

  it('is listed whenever the bridge is on, in a Project or not', async () => {
    const { inShop } = await setUp(f);
    expect((await inShop()).tools).toContain('propose_connection');
    expect((await agent(f, { root: null })).tools).toContain('propose_connection');
  });

  it('holds a proposal from a URL for the user, linked to the agent’s Local environment, its password kept back', async () => {
    const { shop, inShop } = await setUp(f);
    const seen = changes(f);
    const a = await inShop();

    const { proposalId } = await a.bridge.bridge.proposeConnection({ url: URL });

    const [proposal, ...rest] = await f.app.connections.proposals.list();
    expect(rest).toEqual([]);
    expect(proposal).toMatchObject({
      id: proposalId,
      client: 'claude-code',
      hasPassword: true,
      link: { projectId: shop.id, environmentKey: 'local', tag: 'local' },
      draft: {
        name: 'migrationexplorer',
        engine: 'mysql',
        environment: 'local',
        host: '127.0.0.1',
        port: 3306,
        database: 'migrationexplorer',
        user: 'root',
        options: {},
        ssh: null,
      },
    });
    expect(proposal!.draft.secrets).toBeUndefined();
    await vi.waitFor(() => expect(seen).toHaveBeenCalled());
    // A notification says one arrived, which the OS shows while no window is focused.
    expect(await f.app.notifications.list()).toEqual([
      expect.objectContaining({
        applet: 'database',
        level: 'info',
        title: 'claude-code suggested a database',
        body: withBrand('mysql · root@127.0.0.1:3306/migrationexplorer. Review it in {applet.database}.'),
        projectId: shop.id,
        environmentKey: 'local',
      }),
    ]);
    expect(JSON.stringify(await f.app.notifications.list())).not.toContain(PASSWORD);
    expect(await visible(f)).not.toContain(PASSWORD);
    // Nothing was saved.
    expect((await f.app.connections.list()).connections).toEqual([]);
    const [entry] = (await f.app.mcp.activity.list({})).filter((e) => e.tool === 'propose_connection');
    expect(entry).toMatchObject({ status: 'ok', target: 'migrationexplorer', projectId: shop.id });
  });

  it('takes fields, which win over the URL’s, and a name; an agent in no Project links to none', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const a = await agent(f, { root: null });
    await a.bridge.bridge.proposeConnection({
      url: URL,
      database: 'shop_test',
      port: 3307,
      name: 'Shop tests',
    });
    await a.bridge.bridge.proposeConnection({ engine: 'postgres', host: 'localhost', username: 'dev' });
    const [fields, mixed] = await f.app.connections.proposals.list();
    expect(mixed).toMatchObject({
      link: null,
      hasPassword: true,
      draft: {
        name: 'Shop tests',
        database: 'shop_test',
        port: 3307,
        host: '127.0.0.1',
        environment: 'development',
      },
    });
    expect(fields).toMatchObject({
      hasPassword: false,
      draft: {
        name: 'localhost',
        engine: 'postgres',
        host: 'localhost',
        user: 'dev',
        port: null,
        database: null,
      },
    });
  });

  it('refuses an engine it has no driver for, a URL it can’t read, a database file and a value that doesn’t fit, never quoting the URL', async () => {
    const { inShop } = await setUp(f);
    const a = await inShop();
    const invalid = { code: 'INVALID_INPUT' };
    for (const params of [
      { engine: 'oracle', host: 'db' },
      { url: `nosuch://root:${PASSWORD}@db/app` },
      { url: `postgres://root:${PASSWORD}@db:99999/app` },
      { engine: 'postgres', url: URL },
      { engine: 'sqlite', database: '/Users/dev/.ssh/id_ed25519' },
      { url: `mysql://root:${PASSWORD}@db/app%0Adrop` },
    ]) {
      const refused = await a.bridge.bridge.proposeConnection(params).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refused, JSON.stringify(params)).toMatchObject(invalid);
      expect(JSON.stringify(refused)).not.toContain(PASSWORD);
    }
    expect(await f.app.connections.proposals.list()).toEqual([]);
    expect(await visible(f)).not.toContain(PASSWORD);
  });

  it(`refuses an agent past ${CONNECTION_PROPOSALS_PER_CLIENT_MAX} waiting, and every agent past ${CONNECTION_PROPOSALS_MAX}`, async () => {
    const { inShop } = await setUp(f);
    const a = await inShop();
    for (let n = 0; n < CONNECTION_PROPOSALS_PER_CLIENT_MAX; n++)
      await a.bridge.bridge.proposeConnection({ engine: 'mysql', host: `db${n}` });
    const tooMany = { code: 'INVALID_INPUT', data: { reason: 'tooManyProposals' } };
    await expect(
      a.bridge.bridge.proposeConnection({ engine: 'mysql', host: 'one-more' }),
    ).rejects.toMatchObject(tooMany);
    // A dismissed one makes room again.
    const [newest] = await f.app.connections.proposals.list();
    await f.app.connections.proposals.dismiss({ id: newest!.id });
    await a.bridge.bridge.proposeConnection({ engine: 'mysql', host: 'room-again' });

    // Other agents fill the rest.
    for (let n = 1; n < CONNECTION_PROPOSALS_MAX / CONNECTION_PROPOSALS_PER_CLIENT_MAX; n++) {
      const other = await inShop(`agent-${n}`);
      for (let m = 0; m < CONNECTION_PROPOSALS_PER_CLIENT_MAX; m++)
        await other.bridge.bridge.proposeConnection({ engine: 'mysql', host: `db${n}-${m}` });
    }
    expect(await f.app.connections.proposals.list()).toHaveLength(CONNECTION_PROPOSALS_MAX);
    const fresh = await inShop('fresh-agent');
    await expect(
      fresh.bridge.bridge.proposeConnection({ engine: 'mysql', host: 'full' }),
    ).rejects.toMatchObject(tooMany);
    const refused = (await f.app.mcp.activity.list({})).filter((e) => e.reason === 'tooManyProposals');
    expect(refused).toHaveLength(2);
  });

  it('a save with the proposal’s password stores it and ends the proposal; a dismiss ends one too', async () => {
    const { inShop } = await setUp(f);
    const seen = changes(f);
    const a = await inShop();
    await a.bridge.bridge.proposeConnection({ url: URL });
    await a.bridge.bridge.proposeConnection({ engine: 'postgres', host: 'localhost' });
    const [second, first] = await f.app.connections.proposals.list();

    const draft: ConnectionDraft = { ...first!.draft, name: 'Reviewed by the user' };
    const passwordFrom = { kind: 'proposal', proposalId: first!.id } as const;
    // No main process here to encrypt with: what reaches the secret store is what counts.
    const encrypt = vi
      .spyOn(f.core.services.secrets, 'encrypt')
      .mockResolvedValue({ ciphertext: 'sealed', backend: 'test' });
    const saved = await f.app.connections.save({ draft, passwordFrom });
    expect(encrypt).toHaveBeenCalledWith(PASSWORD);
    expect(saved).toMatchObject({ name: 'Reviewed by the user', storedSecrets: ['dbPassword'] });
    expect((await f.app.connections.proposals.list()).map((p) => p.id)).toEqual([second!.id]);
    // Saved once: the proposal is gone, so its password is too.
    const gone = { code: 'INVALID_INPUT', data: { reason: 'proposalGone' } };
    await expect(f.app.connections.save({ draft, passwordFrom })).rejects.toMatchObject(gone);
    await expect(f.app.connections.test({ draft, passwordFrom })).rejects.toMatchObject(gone);

    await f.app.connections.proposals.dismiss({ id: second!.id });
    // Gone already: nothing happens.
    await f.app.connections.proposals.dismiss({ id: second!.id });
    expect(await f.app.connections.proposals.list()).toEqual([]);
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(4));
    expect(await visible(f)).not.toContain(PASSWORD);
  });
});

describe('a proposal’s lifetime', () => {
  const f = useBridge();
  afterEach(() => {
    vi.useRealTimers();
  });

  it(`is gone ${CONNECTION_PROPOSAL_TTL_MS / 60_000} minutes after it was made, and a save or test with it is refused then`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const services = f.core.services;
    const seen = vi.fn();
    f.app.on('connections.proposals.changed', seen);
    const { proposalId } = proposeFor(services, {
      client: 'claude-code',
      project: null,
      params: { url: URL },
    });
    const draft = listProposals(services)[0]!.draft;
    const passwordFrom = { kind: 'proposal', proposalId } as const;
    expect(await withEnvPassword(services, draft, passwordFrom)).toMatchObject({
      secrets: { dbPassword: PASSWORD },
    });

    vi.advanceTimersByTime(CONNECTION_PROPOSAL_TTL_MS - 1);
    expect(listProposals(services)).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(listProposals(services)).toEqual([]);
    await expect(withEnvPassword(services, draft, passwordFrom)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'proposalGone' },
    });
  });
});
