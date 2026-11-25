import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DEFAULT_SAFETY_LADDER,
  type ApprovalRequest,
  type EnvironmentTag,
  type ProjectEnvironment,
  type ProjectFile,
  type PromptRequest,
  type PromptResponse,
  type SafetyLadder,
} from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { projectFilePath } from '#core/projects/file';
import { createProjectsService } from '#core/projects/service';
import { createPromptManager } from '#core/runtime/prompts';
import { createProtection, type ApprovalDecision } from '#core/runtime/protection';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';
import {
  connectionConfig,
  grantProjectFolder,
  recordingEvents,
  recordingLogger,
  savedGrants,
  windowA,
} from './fakes';
import { checkRung, HASH_A, LADDER_CASES } from './ladder-cases';

// The safety ladder in the core (suite principles §4.4, F3 Review Focus 1 and 2): requireApproval, registerPreview,
// effective and floorForConnection, with a fake recorder and a fake clock.

type ConfirmRequest = Extract<PromptRequest, { kind: 'confirm' }>;
type Answer = (request: ConfirmRequest) => PromptResponse | null;

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

function setup(answer: Answer = () => ({ kind: 'confirm', confirmed: true })) {
  const store = createMemoryStore();
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const projects = createProjectsService({ store, events, logger, grants: savedGrants(store) });
  const requests: ConfirmRequest[] = [];
  events.toOrigin = (origin, event, payload) => {
    if (event !== 'prompt.request') return;
    const request = payload as ConfirmRequest;
    requests.push(request);
    const response = answer(request);
    if (response) queueMicrotask(() => prompts.respond(origin, request.promptId, response));
  };
  const clock = { now: new Date('2026-10-14T10:00:00.000Z') };
  const protection = createProtection({ store, prompts, projects, logger, now: () => clock.now });
  const decisions: ApprovalDecision[] = [];
  protection.setRecorder({ record: (decision) => decisions.push(decision) });
  return { store, requests, protection, decisions, clock, logger, projects };
}

const LIVE: ProjectEnvironment = { key: 'live', name: 'Live shop', tag: 'production' };
const ENVIRONMENTS: ProjectEnvironment[] = [{ key: 'local', name: 'Local', tag: 'local' }, LIVE];

/** A Project whose folder is gone, so the core keeps its environments and last valid file as they are. */
function insertProject(store: AppStore, lastGoodFile: ProjectFile | null = null, name = 'shop') {
  return store.projects.insert({
    rootPath: `/nowhere/${name}-${Math.random().toString(36).slice(2)}`,
    data: {
      name,
      color: null,
      environments: structuredClone(lastGoodFile?.environments ?? ENVIRONMENTS),
      detected: {
        laravel: false,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile,
    },
  });
}

const fileWith = (safety: ProjectFile['safety'], environments = ENVIRONMENTS): ProjectFile => ({
  version: 1,
  name: 'shop',
  environments,
  ...(safety === undefined ? {} : { safety }),
});

function ladderWith(tag: EnvironmentTag, changes: Partial<SafetyLadder[EnvironmentTag]>): SafetyLadder {
  const ladder = structuredClone(DEFAULT_SAFETY_LADDER) as SafetyLadder;
  ladder[tag] = { ...ladder[tag], ...changes };
  return ladder;
}

const request = (overrides: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  applet: 'code',
  riskClass: 'execute',
  target: 'web-1',
  context: { tag: 'production', name: 'web-1' },
  summary: 'scratch.php on web-1\nsecond line',
  ...overrides,
});

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error as { code: string; data?: unknown },
  );

describe('requireApproval: every rung, for every risk class (Review Focus 1)', () => {
  it.each(LADDER_CASES)('$riskClass at $rung', async ({ riskClass, rung }) => {
    let typedText: string | undefined;
    const { store, requests, protection, clock } = setup(() => ({
      kind: 'confirm',
      confirmed: true,
      ...(typedText === undefined ? {} : { typedText }),
    }));
    const project = insertProject(store);
    await checkRung(
      {
        setRung: (c, r) => store.settings.set('safety.ladder', ladderWith('production', { [c]: r })),
        context: { projectId: project.id, environmentKey: 'live' },
        requireApproval: (r) => protection.requireApproval(r, windowA),
        registerPreview: (p) => protection.registerPreview(p),
        advance: (ms) => (clock.now = new Date(clock.now.getTime() + ms)),
        now: () => clock.now,
        prompts: requests,
        typeText: (text) => (typedText = text),
      },
      riskClass,
      rung,
    );
  });

  it('typed in a tag-only context types the name it was given', async () => {
    const { store, requests, protection } = setup(() => ({
      kind: 'confirm',
      confirmed: true,
      typedText: 'web-1',
    }));
    store.settings.set('safety.ladder', ladderWith('production', { execute: 'typed' }));
    await protection.requireApproval(request(), windowA);
    expect(requests[0]).toMatchObject({ rung: 'typed', typed: { expected: 'web-1' } });
  });

  it('typed with an empty context name types the target instead', async () => {
    const { store, requests, protection } = setup(() => ({
      kind: 'confirm',
      confirmed: true,
      typedText: '',
    }));
    store.settings.set('safety.ladder', ladderWith('production', { execute: 'typed' }));
    const blank = request({ context: { tag: 'production', name: ' ' } });
    expect(await rejection(protection.requireApproval(blank, windowA))).toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    expect(requests[0]).toMatchObject({ typed: { expected: 'web-1' } });
  });

  it('a preview matches only its applet, class and target', async () => {
    const { store, protection } = setup();
    store.settings.set('safety.ladder', ladderWith('production', { execute: 'preview' }));
    protection.registerPreview({
      applet: 'code',
      riskClass: 'execute',
      target: 'web-2',
      payloadHash: HASH_A,
      summary: 's',
    });
    protection.registerPreview({
      applet: 'deploy',
      riskClass: 'execute',
      target: 'web-1',
      payloadHash: HASH_A,
      summary: 's',
    });
    protection.registerPreview({
      applet: 'code',
      riskClass: 'write',
      target: 'web-1',
      payloadHash: HASH_A,
      summary: 's',
    });
    expect(
      await rejection(protection.requireApproval(request({ previewHash: HASH_A }), windowA)),
    ).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
  });

  it('a supplied hash must match on the confirm and typed rungs too', async () => {
    const { protection, requests } = setup();
    expect(
      await rejection(protection.requireApproval(request({ previewHash: HASH_A }), windowA)),
    ).toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    expect(requests).toEqual([]);
    protection.registerPreview({
      applet: 'code',
      riskClass: 'execute',
      target: 'web-1',
      payloadHash: HASH_A,
      summary: 'p',
    });
    await protection.requireApproval(request({ previewHash: HASH_A }), windowA);
    expect(requests[0]).toMatchObject({ rung: 'confirm', preview: { summary: 'p' } });
  });

  it('registerPreview answers with an id and validates its input', () => {
    const { protection } = setup();
    expect(
      protection.registerPreview({
        applet: 'code',
        riskClass: 'write',
        target: 't',
        payloadHash: HASH_A,
        summary: 's',
      }),
    ).toEqual({ previewId: expect.stringMatching(/^prv_[0-9a-f-]{36}$/) as string });
    expect(() =>
      protection.registerPreview({
        applet: 'code',
        riskClass: 'write',
        target: 't',
        payloadHash: 'nope',
        summary: 's',
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }) as unknown);
  });

  it('keeps at most 200 previews, dropping the oldest', async () => {
    const { store, protection } = setup();
    store.settings.set('safety.ladder', ladderWith('production', { execute: 'preview' }));
    const hash = (n: number) => n.toString(16).padStart(64, '0');
    for (let n = 0; n < 201; n++)
      protection.registerPreview({
        applet: 'code',
        riskClass: 'execute',
        target: 'web-1',
        payloadHash: hash(n),
        summary: 's',
      });
    expect(
      await rejection(protection.requireApproval(request({ previewHash: hash(0) }), windowA)),
    ).toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    await expect(
      protection.requireApproval(request({ previewHash: hash(1) }), windowA),
    ).resolves.toBeDefined();
  });

  it('rejects an invalid request', async () => {
    const { protection } = setup();
    expect(
      await rejection(protection.requireApproval(request({ applet: 'Not an applet!' }), windowA)),
    ).toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(await rejection(protection.requireApproval(request({ summary: '' }), windowA))).toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});

describe('requireApproval: the prompt (I2 expectations through the ladder)', () => {
  it('asks before running code in production, and resolves when confirmed', async () => {
    const { protection, requests } = setup();
    await protection.requireApproval(request(), windowA);
    expect(requests).toEqual([
      {
        promptId: expect.any(String) as string,
        kind: 'confirm',
        applet: 'code',
        action: 'scratch.php on web-1',
        target: 'web-1',
        environment: { name: 'web-1', tag: 'production' },
        riskClass: 'execute',
        rung: 'confirm',
        rungSource: 'default',
        summary: 'scratch.php on web-1\nsecond line',
      },
    ]);
  });

  // Hunt 7 S4: a share is rated as a deploy, and its prompt read "Confirm: Deploy" with a Deploy button.
  it('titles a prompt by the action it names, without the risk class, which still sets the rung', async () => {
    const { protection, requests } = setup();
    const share = request({
      riskClass: 'deploy',
      context: { tag: 'local', name: 'Local' },
      atLeast: 'confirm',
    });
    await protection.requireApproval(share, windowA, undefined, { action: 'Share shop' });
    await protection.requireApproval(share, windowA);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ action: 'Share shop', rung: 'confirm', rungSource: 'default' });
    expect(requests[0]).not.toHaveProperty('riskClass');
    expect(requests[1]).toMatchObject({ riskClass: 'deploy', rung: 'confirm', rungSource: 'default' });
  });

  it('rejects PROMPT_CANCELLED when declined', async () => {
    const { protection } = setup(() => ({ kind: 'confirm', confirmed: false }));
    expect(await rejection(protection.requireApproval(request(), windowA))).toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
  });

  it('raises the rung to atLeast, keeping its source; a looser atLeast changes nothing (review of #147)', async () => {
    const { protection, requests } = setup((r) => ({
      kind: 'confirm',
      confirmed: true,
      ...(r.typed ? { typedText: r.typed.expected } : {}),
    }));
    const staging = { context: { tag: 'staging', name: 'stage' } } as const;
    await protection.requireApproval(request({ ...staging, atLeast: 'typed' }), windowA);
    await protection.requireApproval(request({ ...staging, atLeast: 'allow' }), windowA);
    expect(requests.map((r) => [r.rung, r.rungSource, r.typed?.expected])).toEqual([
      ['typed', 'default', 'stage'],
      ['confirm', 'default', undefined],
    ]);
    await protection.requireApproval(
      request({ context: { tag: 'local', name: 'mine' }, atLeast: 'confirm' }),
      windowA,
    );
    expect(requests).toHaveLength(3);
  });

  it('names the release gate as the source when atLeastFrom gate is what raised the rung (WP 15.8)', async () => {
    const { protection, requests, decisions } = setup((r) => ({
      kind: 'confirm',
      confirmed: true,
      ...(r.typed ? { typedText: r.typed.expected } : {}),
    }));
    const gate = { atLeast: 'typed', atLeastFrom: 'gate' } as const;
    await protection.requireApproval(
      request({ context: { tag: 'staging', name: 'stage' }, ...gate }),
      windowA,
    );
    // Staging confirms already: a gate floor of confirm raised nothing, so the rung keeps its own source.
    await protection.requireApproval(
      request({ context: { tag: 'staging', name: 'stage' }, atLeast: 'confirm', atLeastFrom: 'gate' }),
      windowA,
    );
    // On an allow rung the gate still asks: it only ever raises.
    await protection.requireApproval(request({ context: { tag: 'local', name: 'mine' }, ...gate }), windowA);
    expect(requests.map((r) => [r.rung, r.rungSource])).toEqual([
      ['typed', 'gate'],
      ['confirm', 'default'],
      ['typed', 'gate'],
    ]);
    // Only protected environments' decisions are recorded: local's isn't.
    expect(decisions.map((d) => [d.rung, d.source, d.team])).toEqual([
      ['typed', 'gate', null],
      ['confirm', 'default', null],
    ]);
  });

  it('asks in staging now (its execute rung is confirm), never in local', async () => {
    const { protection, requests } = setup();
    await protection.requireApproval(request({ context: { tag: 'staging', name: 'stage' } }), windowA);
    await protection.requireApproval(request({ context: { tag: 'local', name: 'mine' } }), windowA);
    expect(requests.map((r) => r.environment.tag)).toEqual(['staging']);
  });

  it("uses the Project environment's tag and name; unknown Projects and environments are NOT_FOUND", async () => {
    const { protection, requests, store } = setup();
    const project = insertProject(store);
    await protection.requireApproval(
      request({ context: { projectId: project.id, environmentKey: 'local' } }),
      windowA,
    );
    expect(requests).toEqual([]);
    await protection.requireApproval(
      request({ context: { projectId: project.id, environmentKey: 'live' } }),
      windowA,
    );
    expect(requests).toEqual([
      expect.objectContaining({ environment: { name: 'Live shop', tag: 'production' } }),
    ]);
    expect(
      await rejection(
        protection.requireApproval(
          request({ context: { projectId: project.id, environmentKey: 'nope' } }),
          windowA,
        ),
      ),
    ).toMatchObject({ code: 'NOT_FOUND' });
    expect(
      await rejection(
        protection.requireApproval(
          request({ context: { projectId: 'nope', environmentKey: 'live' } }),
          windowA,
        ),
      ),
    ).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('logs ids, applets, classes, rungs and outcomes, never the summary or the target', async () => {
    const { protection, logger } = setup();
    await protection.requireApproval(
      request({ summary: 'UPDATE secret_table', target: 'hidden-target' }),
      windowA,
    );
    const text = logger.lines.join('\n');
    expect(text).toContain('apr_');
    expect(text).toContain('execute');
    expect(text).not.toContain('secret_table');
    expect(text).not.toContain('hidden-target');
  });
});

describe('team floors (Review Focus 2)', () => {
  it('a floor tightens a looser personal rung, and says it came from the team', async () => {
    const { store, protection, requests } = setup(() => ({
      kind: 'confirm',
      confirmed: true,
      typedText: 'live',
    }));
    store.settings.set('safety.ladder', ladderWith('production', { execute: 'allow' }));
    const project = insertProject(store, fileWith({ live: { execute: 'preview' } }));
    const context = { projectId: project.id, environmentKey: 'live' };
    const policy = await protection.effective(context);
    expect(policy.rungs.execute).toBe('preview');
    expect(policy.sources.execute).toBe('team');
    expect(policy.team).toEqual({ projectName: 'shop', environmentKey: 'live' });
    expect(await rejection(protection.requireApproval(request({ context }), windowA))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    store.projects.update(project.id, { lastGoodFile: fileWith({ live: { execute: 'typed' } }) });
    await protection.requireApproval(request({ context }), windowA);
    expect(requests[0]).toMatchObject({
      rung: 'typed',
      rungSource: 'team',
      team: { projectName: 'shop', environmentKey: 'live' },
    });
  });

  it('a stricter personal rung stays, with its own source', async () => {
    const { store, protection } = setup();
    store.settings.set('safety.ladder', ladderWith('production', { execute: 'typed' }));
    const project = insertProject(store, fileWith({ live: { execute: 'confirm' } }));
    const policy = await protection.effective({ projectId: project.id, environmentKey: 'live' });
    expect(policy.rungs.execute).toBe('typed');
    expect(policy.sources.execute).toBe('personal');
  });

  it('a floor can make local protected; a personal allow makes production unprotected', async () => {
    const { store, protection, decisions } = setup();
    store.settings.set('safety.ladder', ladderWith('production', { execute: 'allow' }));
    const project = insertProject(store, fileWith({ local: { execute: 'confirm' } }));
    const local = await protection.effective({ projectId: project.id, environmentKey: 'local' });
    expect(local.protected).toBe(true);
    await protection.requireApproval(
      request({ context: { projectId: project.id, environmentKey: 'local' } }),
      windowA,
    );
    expect(decisions).toHaveLength(1);
    const live = await protection.effective({ projectId: project.id, environmentKey: 'live' });
    expect(live.protected).toBe(false);
    await protection.requireApproval(
      request({ context: { projectId: project.id, environmentKey: 'live' } }),
      windowA,
    );
    expect(decisions).toHaveLength(1);
  });

  it('ignores floors for environment keys the file does not define, and files without a floor', async () => {
    const { store, protection } = setup();
    const withStray = insertProject(store, fileWith({ elsewhere: { execute: 'block' } }));
    expect((await protection.effective({ projectId: withStray.id, environmentKey: 'live' })).team).toBeNull();
    const plain = insertProject(store, fileWith(undefined));
    const policy = await protection.effective({ projectId: plain.id, environmentKey: 'live' });
    expect(policy.team).toBeNull();
    expect(Object.values(policy.sources)).not.toContain('team');
  });

  it('an invalid or deleted project file keeps the last valid floor', async () => {
    const { store, protection, projects } = setup();
    const base = mkdtempSync(path.join(tmpdir(), 'suite-floors-'));
    dirs.push(base);
    const root = path.join(base, 'shop');
    mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
    const write = (text: string) => writeFileSync(projectFilePath(root), text);
    write(JSON.stringify(fileWith({ live: { write: 'block' } })));
    grantProjectFolder(store, root);
    const project = await projects.create({ rootPath: root });
    const context = { projectId: project.id, environmentKey: 'live' };
    expect((await protection.effective(context)).rungs.write).toBe('block');
    write('{ "version": 1, "environments": [');
    expect((await protection.effective(context)).rungs.write).toBe('block');
    rmSync(projectFilePath(root));
    expect((await protection.effective(context)).rungs.write).toBe('block');
    // Removing a floor takes a valid file without it.
    write(JSON.stringify(fileWith(undefined)));
    expect((await protection.effective(context)).rungs.write).toBe('preview');
    expect(store.projects.get(project.id)?.data.lastGoodFile?.safety).toBeUndefined();
  });

  it('floorForConnection merges the floors of every Project environment the connection is linked to', () => {
    const { store, protection } = setup();
    const shop = insertProject(store, fileWith({ live: { write: 'confirm', destructive: 'typed' } }), 'shop');
    const blog = insertProject(
      store,
      fileWith({ live: { write: 'typed' }, local: { write: 'block' } }),
      'blog',
    );
    const link = (projectId: string, environmentKey: string, targetId = 'conn-1') =>
      store.projectLinks.add({ projectId, environmentKey, applet: 'database', kind: 'connection', targetId });
    expect(protection.floorForConnection('conn-1')).toBeNull();
    link(shop.id, 'live');
    link(blog.id, 'live');
    link(blog.id, 'local', 'conn-2');
    store.projectLinks.add({
      projectId: blog.id,
      environmentKey: 'local',
      applet: 'shared',
      kind: 'server',
      targetId: 'conn-1',
    });
    expect(protection.floorForConnection('conn-1')).toEqual({
      floor: { write: 'typed', destructive: 'typed' },
      from: [
        { projectName: 'shop', environmentKey: 'live', rungs: { write: 'confirm', destructive: 'typed' } },
        { projectName: 'blog', environmentKey: 'live', rungs: { write: 'typed' } },
      ],
    });
    expect(protection.floorForConnection('conn-2')).toEqual({
      floor: { write: 'block' },
      from: [{ projectName: 'blog', environmentKey: 'local', rungs: { write: 'block' } }],
    });
  });

  it('a tag-only context has no floor', async () => {
    const { protection } = setup();
    const policy = await protection.effective({ tag: 'production' });
    expect(policy).toMatchObject({
      tag: 'production',
      environment: null,
      team: null,
      protected: true,
      flags: { readOnlyByDefault: true },
      rungs: { write: 'preview' },
      sources: { write: 'default' },
    });
  });
});

// WP 5.9: whether a database connection is protected (effective `execute` rung above `allow`), for EXPLAIN ANALYZE.
describe('connectionPolicy', () => {
  const save = (store: AppStore, environment: EnvironmentTag) =>
    store.connections.save(connectionConfig({ environment }));
  const link = (store: AppStore, projectId: string, environmentKey: string) =>
    store.projectLinks.add({
      projectId,
      environmentKey,
      applet: 'database',
      kind: 'connection',
      targetId: 'conn-1',
    });

  it('a production connection is protected by default', () => {
    const { store, protection } = setup();
    save(store, 'production');
    expect(protection.connectionPolicy('conn-1')).toMatchObject({
      tag: 'production',
      environment: null,
      team: null,
      protected: true,
      rungs: { execute: 'confirm' },
      sources: { execute: 'default' },
    });
    store.settings.set('safety.ladder', ladderWith('production', { execute: 'allow' }));
    expect(protection.connectionPolicy('conn-1').protected).toBe(false);
  });

  it('a local connection linked to a protected Project environment is protected', () => {
    const { store, protection } = setup();
    save(store, 'local');
    const docs = insertProject(store, fileWith({ local: { write: 'typed' } }), 'docs');
    const shop = insertProject(store, fileWith({ local: { execute: 'confirm' } }), 'shop');
    const blog = insertProject(store, fileWith({ local: { execute: 'typed' } }), 'blog');
    link(store, docs.id, 'local');
    link(store, shop.id, 'local');
    link(store, blog.id, 'local');
    // The team named is the one whose `execute` rung is the merged one (review of #139), not the first linked.
    expect(protection.connectionPolicy('conn-1')).toMatchObject({
      tag: 'local',
      protected: true,
      rungs: { execute: 'typed', write: 'typed' },
      sources: { execute: 'team' },
      team: { projectName: 'blog', environmentKey: 'local' },
    });
  });

  it('a local connection is not', () => {
    const { store, protection } = setup();
    save(store, 'local');
    expect(protection.connectionPolicy('conn-1')).toMatchObject({
      tag: 'local',
      protected: false,
      team: null,
    });
    // A floor that leaves `execute` alone doesn't protect it either.
    const project = insertProject(store, fileWith({ local: { write: 'typed' } }));
    link(store, project.id, 'local');
    expect(protection.connectionPolicy('conn-1')).toMatchObject({
      protected: false,
      rungs: { write: 'typed' },
    });
    expect(() => protection.connectionPolicy('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});

describe('the approval recorder', () => {
  it('records every outcome on a protected environment, allow included', async () => {
    let confirmed = true;
    const { store, protection, decisions, clock } = setup(() => ({ kind: 'confirm', confirmed }));
    const project = insertProject(store, fileWith({ live: { deploy: 'block' } }));
    const context = { projectId: project.id, environmentKey: 'live' };
    store.settings.set('safety.ladder', ladderWith('production', { write: 'allow' }));
    const allowed = await protection.requireApproval(request({ riskClass: 'write', context }), windowA);
    await protection.requireApproval(request({ context }), windowA);
    confirmed = false;
    await rejection(protection.requireApproval(request({ context }), windowA));
    await rejection(protection.requireApproval(request({ riskClass: 'deploy', context }), windowA));
    expect(decisions.map((d) => [d.outcome, d.request.riskClass, d.rung, d.source])).toEqual([
      ['approved', 'write', 'allow', 'personal'],
      ['approved', 'execute', 'confirm', 'default'],
      ['cancelled', 'execute', 'confirm', 'default'],
      ['blocked', 'deploy', 'block', 'team'],
    ]);
    expect(decisions[0]).toEqual({
      approvalId: allowed.approvalId,
      request: expect.objectContaining({ applet: 'code', riskClass: 'write' }) as unknown,
      outcome: 'approved',
      rung: 'allow',
      source: 'personal',
      team: null,
      protected: true,
      projectId: project.id,
      environmentKey: 'live',
      actor: { kind: 'user' },
      at: clock.now.toISOString(),
    });
    expect(decisions[3]?.team).toEqual({ projectName: 'shop', environmentKey: 'live' });
  });

  it('records a wrong typed text as cancelled, and never records PREVIEW_REQUIRED', async () => {
    const { store, protection, decisions } = setup(() => ({
      kind: 'confirm',
      confirmed: true,
      typedText: 'x',
    }));
    store.settings.set('safety.ladder', ladderWith('production', { execute: 'typed', write: 'preview' }));
    await rejection(protection.requireApproval(request(), windowA));
    await rejection(protection.requireApproval(request({ riskClass: 'write' }), windowA));
    expect(decisions.map((d) => [d.outcome, d.projectId, d.environmentKey])).toEqual([
      ['cancelled', null, null],
    ]);
  });

  it('records nothing on an unprotected environment', async () => {
    const { protection, decisions } = setup();
    await protection.requireApproval(request({ context: { tag: 'local', name: 'mine' } }), windowA);
    expect(decisions).toEqual([]);
  });

  it('a recorder that throws does not break approvals', async () => {
    const { protection, logger } = setup();
    protection.setRecorder({
      record() {
        throw new Error('disk full');
      },
    });
    await expect(protection.requireApproval(request(), windowA)).resolves.toMatchObject({
      approvalId: expect.any(String) as string,
    });
    expect(logger.lines.some((line) => line.includes('recorder'))).toBe(true);
  });
});
