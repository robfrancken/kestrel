import { MCP_DEPLOYS_MAX, McpDeploySchema, type DeployRun } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { runtimeInternals } from '#core/runtime/internals';
import type { StoredDeployRun } from '#core/store/types';
import { agent, project, useBridge, type BridgeFixture } from './harness';

// WP 5.18 PR 10 (MCP-8; plan §3.5.3, Q6, Q8): a Project's deploy history for coding agents. It is invisible until the
// user turns the source on, scoped to the agent's Project, and read-only. Records only, from this computer's store: no
// call opens a session to a Server, and no log, path, Server name or error text a Server wrote leaves the bridge.

const ENVIRONMENTS = [
  { key: 'local', name: 'Local', tag: 'local' as const },
  { key: 'staging', name: 'Staging', tag: 'staging' as const },
  { key: 'production', name: 'Production', tag: 'production' as const },
];

let minute = 0;

/** A finished deploy of `projectId` as the deploy applet stores it, with what only a Server knows filled in. */
function run(
  projectId: string,
  deployId: string,
  patch: Partial<Omit<DeployRun, 'plan'>> = {},
): StoredDeployRun {
  minute++;
  return {
    run: {
      deployId,
      projectId,
      environmentKey: 'staging',
      kind: 'deploy',
      strategy: 'releases',
      serverId: null,
      serverName: 'web-1.internal',
      path: '/var/www/shop',
      branch: 'main',
      sha: 'a'.repeat(40),
      commitSubject: 'Fix checkout',
      releaseId: '20261020-104212-aaaaaaa',
      state: 'succeeded',
      startedAt: `2026-10-20T10:${String(minute).padStart(2, '0')}:00.000Z`,
      finishedAt: `2026-10-20T10:${String(minute).padStart(2, '0')}:30.000Z`,
      failedStep: null,
      revertedTo: null,
      live: false,
      serverCount: 1,
      partial: false,
      servers: [],
      ref: 'main',
      previousReleaseId: null,
      approvalId: null,
      steps: [],
      failedTail: null,
      error: null,
      ...patch,
    },
    planHash: null,
    migrations: null,
    recipe: 'laravel',
  };
}

const put = (f: BridgeFixture, ...rows: StoredDeployRun[]) => {
  for (const row of rows) f.core.services.store.deployRuns.put(row);
};

async function setUp(f: BridgeFixture, { deploys = true } = {}) {
  await f.app.mcp.setEnabled({ enabled: true });
  if (deploys) await f.app.mcp.sources.set({ source: 'deploys', enabled: true });
  const shop = await project(f, 'shop', ENVIRONMENTS);
  const other = await project(f, 'other', ENVIRONMENTS);
  return { shop, other, inShop: () => agent(f, { root: shop.root }) };
}

const idsOf = (deploys: { deployId: string }[]) => deploys.map((deploy) => deploy.deployId);

describe('bridge.deploys', () => {
  const f = useBridge();

  it('invisible while the source is off', async () => {
    const { shop, inShop } = await setUp(f, { deploys: false });
    put(f, run(shop.id, 'd1'));
    const a = await inShop();
    expect(a.tools).not.toContain('list_deploys');
    const off = { code: 'INVALID_INPUT', data: { reason: 'sourceOff' } };
    await expect(a.bridge.bridge.deploys.list({})).rejects.toMatchObject(off);

    await f.app.mcp.sources.set({ source: 'deploys', enabled: true });
    expect(idsOf(await a.bridge.bridge.deploys.list({}))).toEqual(['d1']);
    expect((await inShop()).tools).toContain('list_deploys');

    // Turned off while the agent is connected: the next call is refused.
    await f.app.mcp.sources.set({ source: 'deploys', enabled: false });
    await expect(a.bridge.bridge.deploys.list({})).rejects.toMatchObject(off);
  });

  it("only the Project's deploys, and every hidden environment reads as one with none", async () => {
    const { shop, other, inShop } = await setUp(f);
    put(
      f,
      run(shop.id, 'd1'),
      run(other.id, 'o1', { environmentKey: 'production' }),
      run(shop.id, 'd2', { environmentKey: 'production' }),
      run(other.id, 'o2', { environmentKey: 'review' }),
    );
    const a = await inShop();

    expect(idsOf(await a.bridge.bridge.deploys.list({}))).toEqual(['d2', 'd1']);
    expect(idsOf(await a.bridge.bridge.deploys.list({ environmentKey: 'production' }))).toEqual(['d2']);
    // Another Project's environment, and one nobody has: the same empty answer as an environment with no deploys.
    for (const environmentKey of ['review', 'nowhere', 'local'])
      await expect(a.bridge.bridge.deploys.list({ environmentKey })).resolves.toEqual([]);

    // An agent in no Project has no deploys at all.
    const outside = await agent(f, { root: null });
    expect(outside.tools).not.toContain('list_deploys');
    await expect(outside.bridge.bridge.deploys.list({})).resolves.toEqual([]);
    await expect(outside.bridge.bridge.deploys.list({ environmentKey: 'production' })).resolves.toEqual([]);

    // The activity log names the environment asked for, never a deploy or a Server.
    const entries = await f.app.mcp.activity.list({});
    expect(entries.filter((entry) => entry.tool === 'list_deploys').map((entry) => entry.target)).toEqual([
      null,
      'production',
      'review',
      'nowhere',
      'local',
      null,
      'production',
    ]);
  });

  it('newest first, at most the limit', async () => {
    const { shop, inShop } = await setUp(f);
    put(f, ...Array.from({ length: MCP_DEPLOYS_MAX + 5 }, (_, n) => run(shop.id, `d${n}`)));
    const a = await inShop();
    const all = await a.bridge.bridge.deploys.list({ limit: MCP_DEPLOYS_MAX });
    expect(all).toHaveLength(MCP_DEPLOYS_MAX);
    expect(all[0]?.deployId).toBe(`d${MCP_DEPLOYS_MAX + 4}`);
    expect(idsOf(await a.bridge.bridge.deploys.list({ limit: 2 }))).toEqual([
      `d${MCP_DEPLOYS_MAX + 4}`,
      `d${MCP_DEPLOYS_MAX + 3}`,
    ]);
    expect(await a.bridge.bridge.deploys.list({})).toHaveLength(10);
  });

  // Plan Q8: records only. The servers service is a spy; deploy's own service is never started either.
  it('records come from the local store, and no SSH session is opened', async () => {
    const { shop, inShop } = await setUp(f);
    const servers = runtimeInternals(f.core.services).servers;
    const spies = (Object.keys(servers) as (keyof typeof servers)[])
      .filter((name) => typeof servers[name] === 'function')
      .map((name) => [name, vi.spyOn(servers, name)] as const);
    expect(spies.map(([name]) => name)).toContain('open');
    const stored = run(shop.id, 'd1', {
      kind: 'rollback',
      state: 'failed',
      failedStep: 'build:1',
      revertedTo: '20261019-090000-bbbbbbb',
      serverCount: 2,
      partial: true,
      servers: [
        {
          serverId: null,
          serverName: 'web-2.internal',
          migrate: false,
          state: 'failed',
          releaseId: null,
          previousReleaseId: null,
          sha: null,
          failedStep: 'build:1',
          revertedTo: null,
          live: false,
          steps: [],
        },
      ],
      failedTail: 'cat: /var/www/shop/shared/.env: Permission denied\n',
      error: { code: 'TOOL_FAILED', message: 'build:1 failed on web-1.internal', retryable: false },
    });
    put(f, stored);
    const [deploy] = await (await inShop()).bridge.bridge.deploys.list({});
    for (const [name, spy] of spies) expect(spy, name).not.toHaveBeenCalled();

    expect(deploy).toEqual({
      deployId: 'd1',
      environmentKey: 'staging',
      kind: 'rollback',
      state: 'failed',
      branch: 'main',
      sha: 'a'.repeat(40),
      commitSubject: 'Fix checkout',
      startedAt: stored.run.startedAt,
      finishedAt: stored.run.finishedAt,
      failedStep: 'build:1',
      revertedTo: '20261019-090000-bbbbbbb',
      serverCount: 2,
      partial: true,
    });
    expect(McpDeploySchema.parse(deploy)).toEqual(deploy);
    const text = JSON.stringify(deploy);
    for (const never of ['/var/www', 'Permission denied', 'web-1', 'web-2', 'TOOL_FAILED', 'laravel'])
      expect(text).not.toContain(never);
  });

  // Plan §3.5.3: a commit subject is text the Server's checkout gave; secret shapes in it are redacted.
  it("the commit subject's secrets are redacted", async () => {
    const { shop, inShop } = await setUp(f);
    const token = 'ghp_0123456789abcdefABCDEF0123456789abcd';
    put(f, run(shop.id, 'd1', { commitSubject: `Rotate keys: password=hunter2 and ${token}` }));
    const [deploy] = await (await inShop()).bridge.bridge.deploys.list({});
    expect(deploy?.commitSubject).toContain('[redacted]');
    expect(deploy?.commitSubject).not.toContain('hunter2');
    expect(deploy?.commitSubject).not.toContain(token);
    expect(deploy?.commitSubject).toMatch(/^Rotate keys: /);
  });
});
