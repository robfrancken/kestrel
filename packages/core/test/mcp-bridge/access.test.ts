import { MCP_CALLS_PER_CLIENT_MAX, MCP_PROTECTED_CALLS_MAX } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { BridgeMethodHandlers } from '#core/mcp-bridge';
import { runtimeInternals } from '#core/runtime/internals';
import { agent, connection, link, project, useBridge } from './harness';

// WP 5.18 PR 2 (MCP-2, review focus 4, plan §3.1.4): per-connection access, held by the core and checked on every
// call. `notVisible` is one answer for every connection an agent may not see, so it never says one exists. A protected
// connection takes at most two calls at once across every agent, and turning access off cancels what runs on it.

/** A stand-in for PR 3's bridge.schemas: it waits until released, or until its signal aborts. */
function holding() {
  const waiting: (() => void)[] = [];
  const handlers: BridgeMethodHandlers = {
    'bridge.schemas': (_params, { signal }) =>
      new Promise((resolve, reject) => {
        const done = () => resolve({ databases: [], omitted: 0 });
        waiting.push(done);
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { code: 'CANCELLED' })),
        );
      }),
    // One that finishes whatever its signal says, as a driver past the point of cancelling would.
    'bridge.explain': () =>
      new Promise((resolve) => waiting.push(() => resolve({ text: 'Seq Scan', truncated: false }))),
  };
  return { handlers, waiting, releaseAll: () => waiting.splice(0).forEach((done) => done()) };
}

describe('who sees what', () => {
  const held = holding();
  const f = useBridge({ handlers: held.handlers });

  it('notVisible is the same for unknown, not opted-in, out-of-scope and needs-confirm ids', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const notOptedIn = await connection(f, 'not-opted-in', 'development', { read: false });
    const elsewhere = await connection(f, 'elsewhere');
    const shop = await project(f, 'shop');
    await link(f, shop.id, 'local', elsewhere);
    const retagged = await connection(f, 'retagged', 'development');
    const config = await f.app.connections.get({ id: retagged });
    await f.app.connections.save({ draft: { ...config, environment: 'production' } });
    await expect(f.app.mcp.access.list()).resolves.toContainEqual(
      expect.objectContaining({ connectionId: retagged, needsConfirm: true }),
    );

    const a = await agent(f);
    const errors = [];
    for (const connectionId of ['no-such-id', notOptedIn, elsewhere, retagged])
      errors.push(await a.bridge.bridge.schemas({ connectionId }).catch((error: unknown) => error));
    expect(errors[0]).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notVisible' } });
    for (const error of errors.slice(1)) expect(error).toEqual(errors[0]);
    await expect(a.bridge.bridge.connections()).resolves.toEqual([]);
  });

  it('lists a visible connection by allow-listed fields: no host, port, user or database', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev', 'development', { writes: true });
    const a = await agent(f);
    expect(a.tools).toContain('run_write');
    const listed = await a.bridge.bridge.connections();
    expect(listed).toEqual([
      {
        id,
        name: 'shop-dev',
        engine: 'postgres',
        environment: { tag: 'development', key: null, name: null },
        project: null,
        writes: true,
      },
    ]);
    expect(JSON.stringify(listed)).not.toMatch(/db\.internal|5432|admin|"app"/);
  });

  it('a protected connection lists without writes, and takes 2 calls in flight across clients', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const prod = await connection(f, 'shop-prod', 'production');
    const a = await agent(f);
    const b = await agent(f, { name: 'cursor' });
    expect(a.tools).not.toContain('run_write');
    const first = a.bridge.bridge.schemas({ connectionId: prod });
    const second = b.bridge.bridge.schemas({ connectionId: prod });
    await vi.waitFor(() => expect(held.waiting).toHaveLength(MCP_PROTECTED_CALLS_MAX));
    await expect(b.bridge.bridge.schemas({ connectionId: prod })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'busy' },
    });
    held.releaseAll();
    await Promise.all([first, second]);
    const third = a.bridge.bridge.schemas({ connectionId: prod });
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    held.releaseAll();
    await expect(third).resolves.toEqual({ databases: [], omitted: 0 });
  });

  it(`one client has at most ${MCP_CALLS_PER_CLIENT_MAX} calls in flight`, async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev');
    const a = await agent(f);
    const calls = Array.from({ length: MCP_CALLS_PER_CLIENT_MAX }, () =>
      a.bridge.bridge.schemas({ connectionId: id }),
    );
    await vi.waitFor(() => expect(held.waiting).toHaveLength(MCP_CALLS_PER_CLIENT_MAX));
    await expect(a.bridge.bridge.connections()).rejects.toMatchObject({ data: { reason: 'busy' } });
    held.releaseAll();
    await Promise.all(calls);
    await expect(a.bridge.bridge.connections()).resolves.toHaveLength(1);
  });

  it('turning access off cancels the running call, and the next is notVisible', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev');
    const a = await agent(f);
    const running = a.bridge.bridge.schemas({ connectionId: id });
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    await f.app.mcp.access.set({ connectionId: id, read: false, writes: false });
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    await expect(a.bridge.bridge.schemas({ connectionId: id })).rejects.toMatchObject({
      data: { reason: 'notVisible' },
    });
    held.releaseAll();
  });

  // Review of #433, item 4: what a revoked call read never reaches the agent, even when it finishes anyway.
  it('a call that finishes after access is turned off answers CANCELLED', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev');
    const a = await agent(f);
    const running = a.bridge.bridge.explain({ connectionId: id, sql: 'SELECT 1' });
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    await f.app.mcp.access.set({ connectionId: id, read: false, writes: false });
    held.releaseAll();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  // Review of #433, item 4: a stricter rung protects the connection, which then needs confirming again.
  it('raising a safety.ladder rung cancels the running call on a connection it protects', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev', 'development');
    const a = await agent(f);
    const running = a.bridge.bridge.schemas({ connectionId: id });
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    const { 'safety.ladder': ladder } = await f.app.settings.get();
    await f.app.settings.set({
      key: 'safety.ladder',
      value: { ...ladder, development: { ...ladder.development, execute: 'confirm' } },
    });
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    await expect(a.bridge.bridge.schemas({ connectionId: id })).rejects.toMatchObject({
      data: { reason: 'notVisible' },
    });
    held.releaseAll();
  });

  // Review of #496, item 3: sync (WP 5.20 PR 4) imports settings straight into the store, with no settings.set call;
  // the store's change hook still makes the bridge check access again, so it never keeps access a ladder took away.
  it('a safety.ladder written straight to the store cancels the running call on a connection it protects', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev', 'development');
    const a = await agent(f);
    const running = a.bridge.bridge.schemas({ connectionId: id });
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    const { store } = f.core.services;
    const ladder = store.settings.get()['safety.ladder'];
    store.settings.set('safety.ladder', {
      ...ladder,
      development: { ...ladder.development, execute: 'confirm' },
    });
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    await expect(a.bridge.bridge.schemas({ connectionId: id })).rejects.toMatchObject({
      data: { reason: 'notVisible' },
    });
    held.releaseAll();
  });

  // Review of #427, item 3: scope and protection change outside mcp.access too, and a call running then is cancelled.
  it('retagging the connection as production cancels the running call', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev');
    const a = await agent(f);
    const running = a.bridge.bridge.schemas({ connectionId: id });
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    const { store } = f.core.services;
    store.connections.save({ ...store.connections.get(id)!, environment: 'production' });
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    held.releaseAll();
  });

  it('unlinking the connection from the agent’s Project cancels the running call', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const shop = await project(f, 'shop');
    const id = await connection(f, 'shop-local', 'local');
    await link(f, shop.id, 'local', id);
    const a = await agent(f, { root: shop.root });
    const running = a.bridge.bridge.schemas({ connectionId: id });
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    await f.app.projects.unlink({
      projectId: shop.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: id,
    });
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    held.releaseAll();
  });

  it('a change that leaves the connection visible doesn’t cancel the running call', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev');
    const a = await agent(f);
    const running = a.bridge.bridge.schemas({ connectionId: id });
    await vi.waitFor(() => expect(held.waiting).toHaveLength(1));
    const { store } = f.core.services;
    store.connections.save({ ...store.connections.get(id)!, name: 'shop-dev-2' });
    held.releaseAll();
    await expect(running).resolves.toEqual({ databases: [], omitted: 0 });
  });
});

describe('protection', () => {
  const f = useBridge();

  // Review of #430: the tag alone protects, so lowering production's execute rung changes nothing for agents.
  it('a production connection stays protected when its execute rung is lowered to allow', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { 'safety.ladder': ladder } = await f.app.settings.get();
    await f.app.settings.set({
      key: 'safety.ladder',
      value: { ...ladder, production: { ...ladder.production, execute: 'allow' } },
    });
    const id = await connection(f, 'shop-prod', 'production', { read: false });
    expect(runtimeInternals(f.core.services).protection.connectionPolicy(id).protected).toBe(false);
    await expect(
      f.app.mcp.access.set({ connectionId: id, read: true, writes: true, confirmName: 'shop-prod' }),
    ).rejects.toMatchObject({ data: { reason: 'protectedEnvironment' } });
    await expect(f.app.mcp.access.set({ connectionId: id, read: true, writes: false })).rejects.toMatchObject(
      {
        data: { reason: 'nameMismatch' },
      },
    );
    await f.app.mcp.access.set({ connectionId: id, read: true, writes: false, confirmName: 'shop-prod' });
    const a = await agent(f);
    await expect(a.bridge.bridge.connections()).resolves.toMatchObject([{ id, writes: false }]);
  });
});

describe('what each client is told', () => {
  const f = useBridge();

  const nextChange = (a: Awaited<ReturnType<typeof agent>>) =>
    new Promise<{ tools: string[] }>((resolve) => {
      const off = a.bridge.on('bridge.changed', (payload) => {
        off();
        resolve(payload);
      });
    });

  it('bridge.changed tells each client its own tools when access or sources change', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const shop = await project(f, 'shop');
    const inShop = await agent(f, { root: shop.root });
    const outside = await agent(f);
    expect(inShop.project).toEqual({ id: shop.id, name: 'shop' });

    const shopChange = nextChange(inShop);
    await f.app.mcp.sources.set({ source: 'findings', enabled: true });
    await expect(shopChange).resolves.toEqual({
      tools: expect.arrayContaining(['list_findings', 'get_finding']) as string[],
    });

    // A Project link brings a writable connection into the outside agent's scope only once it is unlinked.
    const local = await connection(f, 'shop-local', 'local', { read: false });
    await link(f, shop.id, 'local', local);
    const outsideChange = nextChange(outside);
    const shopWrites = nextChange(inShop);
    await f.app.mcp.access.set({ connectionId: local, read: true, writes: true });
    await expect(shopWrites).resolves.toEqual({ tools: expect.arrayContaining(['run_write']) as string[] });
    await f.app.projects.unlink({
      projectId: shop.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: local,
    });
    await expect(outsideChange).resolves.toEqual({
      tools: expect.arrayContaining(['run_write']) as string[],
    });
  });

  it('records each call in the activity log with the tool, the agent and a name, never SQL', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const a = await agent(f, { name: 'claude-code' });
    const seen = new Promise((resolve) => {
      const off = f.app.on('mcp.activity', (entry) => {
        off();
        resolve(entry);
      });
    });
    await a.bridge.bridge.connections();
    await a.bridge.bridge.schemas({ connectionId: 'nope' }).catch(() => undefined);
    await expect(seen).resolves.toMatchObject({
      tool: 'list_connections',
      agent: 'claude-code',
      status: 'ok',
    });
    const activity = await f.app.mcp.activity.list({});
    expect(activity.map(({ tool, status, reason, target }) => ({ tool, status, reason, target }))).toEqual([
      { tool: 'list_connections', status: 'ok', reason: null, target: null },
      { tool: 'list_schemas', status: 'refused', reason: 'notVisible', target: null },
    ]);
    await expect(f.app.mcp.activity.list({ limit: 1 })).resolves.toHaveLength(1);
  });
});
