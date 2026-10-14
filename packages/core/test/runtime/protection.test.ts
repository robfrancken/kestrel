import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DEFAULT_SAFETY_LADDER,
  PREVIEW_TTL_MS,
  RISK_CLASSES,
  type ApprovalRequest,
  type EnvironmentTag,
  type ProjectEnvironment,
  type ProjectFile,
  type PromptRequest,
  type PromptResponse,
  type Rung,
  type SafetyLadder,
} from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { projectFilePath } from '../../src/projects/file';
import { createProjectsService } from '../../src/projects/service';
import { createPromptManager } from '../../src/runtime/prompts';
import { createProtection, type ApprovalDecision } from '../../src/runtime/protection';
import { createMemoryStore } from '../../src/store/memory';
import type { AppStore } from '../../src/store/types';
import { recordingEvents, recordingLogger, windowA } from './fakes';

// The safety ladder in the core (suite principles §4.4, F3 Review Focus 1 and 2): requireApproval, registerPreview,
// effective and floorForConnection, with a fake recorder and a fake clock.

type ConfirmRequest = Extract<PromptRequest, { kind: 'confirm' }>;
type Answer = (request: ConfirmRequest) => PromptResponse | null;

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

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
  const projects = createProjectsService({ store, events, logger });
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
  const cases = RISK_CLASSES.flatMap((riskClass) =>
    (['allow', 'confirm', 'preview', 'typed', 'block'] as Rung[]).map((rung) => ({ riskClass, rung })),
  );

  it.each(cases)('$riskClass at $rung', async ({ riskClass, rung }) => {
    let typedText: string | undefined = 'live';
    const { store, requests, protection, clock } = setup(() => ({
      kind: 'confirm',
      confirmed: true,
      ...(typedText === undefined ? {} : { typedText }),
    }));
    store.settings.set('safety.ladder', ladderWith('production', { [riskClass]: rung }));
    const project = insertProject(store);
    const context = { projectId: project.id, environmentKey: 'live' };
    const ask = (extra: Partial<ApprovalRequest> = {}) =>
      protection.requireApproval(request({ riskClass, context, ...extra }), windowA);

    switch (rung) {
      case 'allow':
        await expect(ask()).resolves.toEqual({ approvalId: expect.stringMatching(/^apr_[0-9a-f-]{36}$/) });
        expect(requests).toEqual([]);
        break;
      case 'confirm':
        await expect(ask()).resolves.toMatchObject({ approvalId: expect.any(String) });
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          riskClass,
          rung: 'confirm',
          rungSource: DEFAULT_SAFETY_LADDER.production[riskClass] === 'confirm' ? 'default' : 'personal',
        });
        expect(requests[0]?.typed).toBeUndefined();
        break;
      case 'preview': {
        const missing = await rejection(ask());
        expect(missing).toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'missing', riskClass } });
        expect(await rejection(ask({ previewHash: HASH_A }))).toMatchObject({ data: { reason: 'missing' } });
        protection.registerPreview({
          applet: 'code',
          riskClass,
          target: 'web-1',
          payloadHash: HASH_B,
          summary: 'b',
        });
        expect(await rejection(ask({ previewHash: HASH_A }))).toMatchObject({
          code: 'PREVIEW_REQUIRED',
          data: { reason: 'mismatch', target: 'web-1' },
        });
        // 16 minutes later.
        clock.now = new Date(clock.now.getTime() + PREVIEW_TTL_MS + 60 * 1000);
        expect(await rejection(ask({ previewHash: HASH_B }))).toMatchObject({ data: { reason: 'expired' } });
        protection.registerPreview({
          applet: 'code',
          riskClass,
          target: 'web-1',
          payloadHash: HASH_A,
          summary: 'UPDATE orders … (3 rows)',
        });
        expect(requests).toEqual([]);
        await expect(ask({ previewHash: HASH_A })).resolves.toMatchObject({ approvalId: expect.any(String) });
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          rung: 'confirm',
          preview: { summary: 'UPDATE orders … (3 rows)', registeredAt: clock.now.toISOString() },
        });
        // Single use: the approval consumed it.
        expect(await rejection(ask({ previewHash: HASH_A }))).toMatchObject({ data: { reason: 'missing' } });
        break;
      }
      case 'typed':
        typedText = 'Live shop';
        expect(await rejection(ask())).toMatchObject({ code: 'PROMPT_CANCELLED' });
        expect(requests[0]).toMatchObject({ rung: 'typed', typed: { expected: 'live' } });
        typedText = undefined;
        expect(await rejection(ask())).toMatchObject({ code: 'PROMPT_CANCELLED' });
        typedText = '  live ';
        await expect(ask()).resolves.toMatchObject({ approvalId: expect.any(String) });
        break;
      case 'block':
        expect(await rejection(ask())).toMatchObject({ code: 'READ_ONLY_VIOLATION' });
        expect(requests).toEqual([]);
        break;
    }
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
    ).toEqual({ previewId: expect.stringMatching(/^prv_[0-9a-f-]{36}$/) });
    expect(() =>
      protection.registerPreview({
        applet: 'code',
        riskClass: 'write',
        target: 't',
        payloadHash: 'nope',
        summary: 's',
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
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

  it('rejects PROMPT_CANCELLED when declined', async () => {
    const { protection } = setup(() => ({ kind: 'confirm', confirmed: false }));
    expect(await rejection(protection.requireApproval(request(), windowA))).toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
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
        { projectName: 'shop', environmentKey: 'live' },
        { projectName: 'blog', environmentKey: 'live' },
      ],
    });
    expect(protection.floorForConnection('conn-2')).toEqual({
      floor: { write: 'block' },
      from: [{ projectName: 'blog', environmentKey: 'local' }],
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
      request: expect.objectContaining({ applet: 'code', riskClass: 'write' }),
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
      approvalId: expect.any(String),
    });
    expect(logger.lines.some((line) => line.includes('recorder'))).toBe(true);
  });
});
