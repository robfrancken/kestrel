import { DEFAULT_SAFETY_LADDER, type SafetyLadder } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type OriginPort } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { registerPreview, requireApproval } from '../src/runtime/protection';
import { createMockCore, type MockCore } from '../src/testing';
import { checkRung, LADDER_CASES, type ConfirmPrompt } from './ladder-cases';

// The mock's twin of the core's safety ladder (suite principles §4.4): the same rung table as the core's
// protection.test.ts, through the mock's requireApproval and registerPreview.

let mock: MockCore | null = null;
afterEach(() => {
  mock?.close();
  mock = null;
});

async function setup() {
  const clock = { now: new Date('2026-10-14T10:00:00.000Z') };
  mock = createMockCore({ validateResults: true, now: () => clock.now });
  const [client, server] = createMemoryPair();
  const origin: OriginPort = mock.connect(server);
  const core = createCoreClient(client, { windowId: 'w1', validateResults: true });
  const prompts: ConfirmPrompt[] = [];
  let typedText: string | undefined;
  core.on('prompt.request', (prompt) => {
    if (prompt.kind !== 'confirm') return;
    prompts.push(prompt);
    void core.prompts.respond({
      promptId: prompt.promptId,
      response: { kind: 'confirm', confirmed: true, ...(typedText === undefined ? {} : { typedText }) },
    });
  });
  const project = await core.projects.create({ rootPath: '/tmp/suite-mock-ladder/shop' });
  await core.projects.update({
    projectId: project.id,
    patch: {
      environments: [
        { key: 'local', name: 'Local', tag: 'local' },
        { key: 'live', name: 'Live shop', tag: 'production' },
      ],
    },
  });
  const state = mock.state;
  return {
    state,
    core,
    origin,
    clock,
    prompts,
    project,
    typeText: (text: string | undefined) => (typedText = text),
  };
}

describe('requireApproval in the mock: every rung, for every risk class', () => {
  it.each(LADDER_CASES)('$riskClass at $rung', async ({ riskClass, rung }) => {
    const t = await setup();
    await checkRung(
      {
        setRung: (c, r) => {
          const ladder = structuredClone(DEFAULT_SAFETY_LADDER) as SafetyLadder;
          ladder.production[c] = r;
          t.state.settings['safety.ladder'] = ladder;
        },
        context: { projectId: t.project.id, environmentKey: 'live' },
        requireApproval: (r) => requireApproval(t.state, r, t.origin),
        registerPreview: (p) => registerPreview(t.state, p),
        advance: (ms) => (t.clock.now = new Date(t.clock.now.getTime() + ms)),
        now: () => t.clock.now,
        prompts: t.prompts,
        typeText: t.typeText,
      },
      riskClass,
      rung,
    );
  });

  it('a tag-only context types the name it was given; staging asks for code runs, local never', async () => {
    const t = await setup();
    t.typeText('web-1');
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER) as SafetyLadder;
    ladder.production.execute = 'typed';
    t.state.settings['safety.ladder'] = ladder;
    const request = (tag: 'production' | 'staging' | 'local') => ({
      applet: 'code',
      riskClass: 'execute' as const,
      target: 'web-1',
      context: { tag, name: 'web-1' },
      summary: 'scratch on web-1',
    });
    await requireApproval(t.state, request('production'), t.origin);
    await requireApproval(t.state, request('staging'), t.origin);
    await requireApproval(t.state, request('local'), t.origin);
    expect(t.prompts.map((p) => [p.environment.tag, p.rung, p.typed?.expected])).toEqual([
      ['production', 'typed', 'web-1'],
      ['staging', 'confirm', undefined],
    ]);
  });
});

describe('team floors in the mock', () => {
  it("reads shop's floor from its project file, and ignores it for the database applet's classes", async () => {
    const t = await setup();
    const shop = await t.core.projects.create({ rootPath: '/Users/dev/Code/shop' });
    const production = await t.core.safety.effectivePolicy({
      projectId: shop.id,
      environmentKey: 'production',
    });
    expect(production).toMatchObject({
      rungs: { deploy: 'block', write: 'preview' },
      sources: { deploy: 'team', write: 'default' },
      team: { projectName: 'shop', environmentKey: 'production' },
    });
    const staging = await t.core.safety.effectivePolicy({ projectId: shop.id, environmentKey: 'staging' });
    expect(staging).toMatchObject({ rungs: { provision: 'typed' }, sources: { provision: 'team' } });
    const local = await t.core.safety.effectivePolicy({ projectId: shop.id, environmentKey: 'local' });
    expect(local.team).toBeNull();
  });
});

describe('approvals on the mock timeline (suite principles §6)', () => {
  const request = (projectId: string, environmentKey: string) => ({
    applet: 'code',
    riskClass: 'execute' as const,
    target: 'prod-eu',
    context: { projectId, environmentKey },
    summary: 'User::count()\nmore',
  });

  it('records protected decisions with their rung, and nothing for local runs or bare tags', async () => {
    const t = await setup();
    const { approvalId } = await requireApproval(t.state, request(t.project.id, 'live'), t.origin);
    await requireApproval(t.state, request(t.project.id, 'local'), t.origin);
    await requireApproval(
      t.state,
      { ...request(t.project.id, 'live'), context: { tag: 'production', name: 'prod-eu' } },
      t.origin,
    );
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER) as SafetyLadder;
    ladder.production.execute = 'block';
    t.state.settings['safety.ladder'] = ladder;
    await expect(requireApproval(t.state, request(t.project.id, 'live'), t.origin)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    const { events } = await t.core.timeline.list({ projectId: t.project.id });
    expect(events.map((e) => [e.kind, e.outcome, e.rung, e.rungSource, e.environmentKey])).toEqual([
      ['approval', 'blocked', 'block', 'personal', 'live'],
      ['approval', 'approved', 'confirm', 'default', 'live'],
    ]);
    expect(events[1]).toMatchObject({
      summary: 'User::count()',
      targetRef: approvalId,
      data: { riskClass: 'execute', target: 'prod-eu', team: null },
    });
  });
});
