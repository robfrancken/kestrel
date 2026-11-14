import { EXPLAIN_HIGHLIGHT_KINDS, type ExplainNode } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { ids, open, setup } from './helpers';

// explain.* in the mock core (WP 5.9 plan §3.2): the fixture plans the Plan sub-tab is built against, the gate as the
// core will apply it, and exports into the pretend file system.

/** Every node of a plan, depth first, with its depth (the root is 1). */
function nodes(root: ExplainNode): { node: ExplainNode; depth: number }[] {
  const found: { node: ExplainNode; depth: number }[] = [];
  const visit = (node: ExplainNode, depth: number): void => {
    found.push({ node, depth });
    for (const child of node.children) visit(child, depth + 1);
  };
  visit(root, 1);
  return found;
}

describe('explain.plan', () => {
  it('plans three levels, with one highlight of each kind under ANALYZE', async () => {
    const { core, close } = setup();
    await open(core, ids.prodEu);
    const params = { connectionId: ids.prodEu, sessionKey: 'tab:t1' as const, sql: 'SELECT * FROM orders' };
    const planned = await core.explain.plan(params);
    if (planned.status !== 'done') throw new Error('A plan-only SELECT asks nothing');
    const all = nodes(planned.plan.root);
    expect(Math.max(...all.map((n) => n.depth))).toBe(3);
    expect(all.every((n) => n.node.actualRows === null)).toBe(true);
    expect(planned.plan.highlights.map((h) => h.kind)).toEqual(['seqScanLarge']);
    const asked = await core.explain.plan({ ...params, analyze: true });
    if (asked.status !== 'needsConfirmation') throw new Error('prod-eu is protected');
    const analyzed = await core.explain.plan({ ...params, analyze: true, confirmationToken: asked.token });
    if (analyzed.status !== 'done') throw new Error('The token confirms it');
    const { highlights, root } = analyzed.plan;
    expect(highlights.map((h) => h.kind).sort()).toEqual([...EXPLAIN_HIGHLIGHT_KINDS].sort());
    const byId = new Map(nodes(root).map(({ node }) => [node.id, node]));
    for (const highlight of highlights) expect(byId.has(highlight.nodeId), highlight.kind).toBe(true);
    expect(highlights.find((h) => h.kind === 'estimateMiss')?.ratio).toBeGreaterThanOrEqual(10);
    close();
  });

  it('serves a 5,000-node plan in the bigPlan scenario', async () => {
    const { core, close } = setup({ scenario: 'bigPlan' });
    await open(core, ids.prodEu);
    const result = await core.explain.plan({
      connectionId: ids.prodEu,
      sessionKey: 'tab:t1',
      sql: 'SELECT * FROM orders',
    });
    if (result.status !== 'done') throw new Error('A plan-only SELECT asks nothing');
    const all = nodes(result.plan.root);
    expect(all).toHaveLength(5_000);
    expect(new Set(all.map(({ node }) => node.id)).size).toBe(5_000);
    expect(Math.max(...all.map((n) => n.depth))).toBeGreaterThan(3);
    close();
  });

  it('asks before ANALYZE on a connection a team floor protects', async () => {
    const { mock, core, close } = setup();
    await open(core, ids.devMaria);
    const params = {
      connectionId: ids.devMaria,
      sessionKey: 'tab:t1' as const,
      sql: 'SELECT * FROM orders',
      analyze: true,
    };
    // dev-maria is a development connection: unprotected, so ANALYZE of a read runs without asking.
    expect(await core.explain.plan(params)).toMatchObject({ status: 'done' });
    const root = '/tmp/suite-mock-explain/shop';
    const project = await core.projects.create({ rootPath: root });
    mock.state.projectFiles.set(root, {
      version: 1,
      environments: [{ key: 'live', name: 'Live', tag: 'development' }],
      safety: { live: { execute: 'confirm' } },
    });
    await core.projects.link({
      projectId: project.id,
      environmentKey: 'live',
      applet: 'database',
      kind: 'connection',
      targetId: ids.devMaria,
    });
    expect(await core.explain.plan(params)).toMatchObject({ status: 'needsConfirmation' });
    close();
  });
});

describe('explain.export', () => {
  it("writes into the mock's pretend file system", async () => {
    const { mock, core, close } = setup();
    expect(await core.explain.export({ path: '/tmp/plan.svg', format: 'svg', data: '<svg/>' })).toBeNull();
    expect(mock.state.files.get('/tmp/plan.svg')).toBe('<svg/>');
    close();
  });
});
