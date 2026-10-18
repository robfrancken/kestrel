import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CodeRunEvent, CodeRunOutcome, PromptRequest, ServerDraft } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCodeRuns } from '#core/applets/code/runs';
import { dockerRunner } from '#core/applets/code/runners/docker';
import { localRunner } from '#core/applets/code/runners/local';
import { createServerRunner } from '#core/applets/code/runners/server';
import { shellQuote } from '#core/applets/code/runners/types';
import type { RunPlan } from '#core/applets/code/targets';
import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices, OriginPort } from '#core/services';
import { putProjectFile } from '../code/projects';
import { useCore, type TestCore, type Window } from '../code/core';
import { credential } from './live';

// Code runs against the test environment's php-app container (run-code design §7): the server target over SSH,
// directly and through bastion-a, and the docker target through `docker compose exec`; cancel and timeout leave no
// php behind on either.

const GENERATED_DIR = process.env['SUITE_TEST_ENV_HOME']?.trim() || path.join(homedir(), '.suite-test-env');
const ENV_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../test/env');
const KEY = path.join(GENERATED_DIR, 'ssh', 'id_ed25519');
const APP = '/var/www/app';
const SSH_USER = credential('SUITE_SSH_USER');

const start = useCore();

const phpApp = (extra: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'php-app',
  host: '127.0.0.1',
  port: 22023,
  user: SSH_USER,
  auth: 'key',
  keyPath: KEY,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'ask',
  ...extra,
});

const viaBastion = phpApp({
  name: 'php-app via bastion-a',
  host: 'php-app',
  port: 22,
  jumpHosts: [{ alias: null, host: '127.0.0.1', port: 22022, user: SSH_USER, auth: 'key', keyFile: KEY }],
});

/** Saves host keys and confirms protected runs, as a person would. */
function answerPrompts(window: Window): void {
  window.client.on('prompt.request', (request: PromptRequest) => {
    const response =
      request.kind === 'hostKey'
        ? ({ kind: 'hostKey', decision: 'acceptAndSave' } as const)
        : request.kind === 'confirm'
          ? ({ kind: 'confirm', confirmed: true } as const)
          : null;
    if (response) void window.client.prompts.respond({ promptId: request.promptId, response });
  });
}

/** A core with a Project whose production environment runs on `server`. */
async function serverProject(
  server: ServerDraft,
): Promise<TestCore & Window & { projectId: string; serverId: string }> {
  const t = start();
  answerPrompts(t);
  const root = t.folder();
  putProjectFile(root, { code: { environments: { production: { target: 'server', path: APP } } } });
  const { id: projectId } = await t.client.projects.create({ rootPath: root });
  const { id: serverId } = t.store.servers.insert(server);
  await t.client.projects.link({
    projectId,
    environmentKey: 'production',
    applet: 'shared',
    kind: 'server',
    targetId: serverId,
  });
  return { ...t, projectId, serverId };
}

async function runOn(
  t: TestCore & Window & { projectId: string },
  code: string,
  opts: { rollback?: boolean; cancelAfterStart?: boolean } = {},
): Promise<{ events: CodeRunEvent[]; outcome: CodeRunOutcome }> {
  const before = t.of('code.run.finished').length;
  const { runId } = await t.client.code.run({
    code,
    projectId: t.projectId,
    environmentKey: 'production',
    rollback: opts.rollback ?? false,
  });
  const mine = () =>
    t
      .of('code.run.event')
      .filter((e) => e.runId === runId)
      .map((e) => e.event);
  if (opts.cancelAfterStart) {
    await vi.waitFor(
      () => expect(mine().some((e) => e.type === 'status' && e.code === 'started')).toBe(true),
      {
        timeout: 20_000,
      },
    );
    const cancelled = Date.now();
    await t.client.code.cancel({ runId });
    await vi.waitFor(() => expect(t.of('code.run.finished')).toHaveLength(before + 1), { timeout: 3000 });
    expect(Date.now() - cancelled).toBeLessThan(3000);
  }
  await vi.waitFor(() => expect(t.of('code.run.finished')).toHaveLength(before + 1), { timeout: 30_000 });
  const finished = t.of('code.run.finished').find((f) => f.runId === runId);
  return { events: mine(), outcome: finished?.outcome ?? 'failed' };
}

const resultOf = (events: CodeRunEvent[]) => events.find((e) => e.type === 'result');

/** php processes of the ssh user on php-app, asked over SSH. */
async function remotePhp(t: TestCore & { serverId: string }): Promise<string> {
  const session = await runtimeInternals(t.core.services).servers.open(t.serverId, {
    id: -1,
  } as unknown as OriginPort);
  try {
    return (await session.exec(`pgrep -u ${shellQuote(SSH_USER)} -x php || true`)).stdout.trim();
  } finally {
    await session.close();
  }
}

describe('code runs on a Server', () => {
  it('runs User::count() over SSH after confirming production', async () => {
    const t = await serverProject(phpApp());
    const { events, outcome } = await runOn(t, 'User::count()');
    expect(outcome).toBe('ok');
    expect(t.of('prompt.request').some((r) => r.kind === 'confirm')).toBe(true);
    expect(events[0]).toMatchObject({
      type: 'status',
      code: 'started',
      detail: expect.stringMatching(/^8\.3/) as string,
    });
    expect(resultOf(events)).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
  });

  it('runs through bastion-a as a jump host', async () => {
    const t = await serverProject(viaBastion);
    const { events, outcome } = await runOn(t, 'User::count()');
    expect(outcome).toBe('ok');
    expect(resultOf(events)).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
  });

  it('rolls back database writes', async () => {
    const t = await serverProject(phpApp());
    const deleted = await runOn(t, 'User::query()->delete(); return User::count();', { rollback: true });
    expect(resultOf(deleted.events)).toEqual({ type: 'result', node: { type: 'int', value: '0' } });
    expect(deleted.events).toContainEqual({ type: 'status', code: 'rolledBack' });
    expect(resultOf((await runOn(t, 'User::count()')).events)).toEqual({
      type: 'result',
      node: { type: 'int', value: '3' },
    });
  });

  it('cancels a run and leaves no php behind', async () => {
    const t = await serverProject(phpApp());
    const { outcome } = await runOn(t, 'sleep(60);', { cancelAfterStart: true });
    expect(outcome).toBe('cancelled');
    await vi.waitFor(async () => expect(await remotePhp(t)).toBe(''), { timeout: 5000 });
  });

  it('times out and leaves no php behind', async () => {
    const t = await serverProject(phpApp());
    t.store.settings.set('code.timeoutSeconds', 2);
    expect((await runOn(t, 'sleep(60);')).outcome).toBe('timeout');
    await vi.waitFor(async () => expect(await remotePhp(t)).toBe(''), { timeout: 5000 });
  });
});

describe('code runs in Docker', () => {
  const previous = process.env['SUITE_GENERATED_DIR'];
  afterEach(() => {
    if (previous === undefined) delete process.env['SUITE_GENERATED_DIR'];
    else process.env['SUITE_GENERATED_DIR'] = previous;
  });

  /** A run manager whose plan is the php-app service of test/env (its compose file needs SUITE_GENERATED_DIR). */
  function dockerRuns(services: CoreServices) {
    process.env['SUITE_GENERATED_DIR'] = GENERATED_DIR;
    const sent: Array<{
      event: string;
      payload: { runId: string; event?: CodeRunEvent; outcome?: CodeRunOutcome };
    }> = [];
    const plan: RunPlan = {
      target: { kind: 'docker', projectPath: ENV_DIR, composeFile: null, service: 'php-app', path: APP },
      root: APP,
      protection: null,
      label: 'docker',
      scratchpadName: 'scratchpad',
      php: null,
    };
    const runs = createCodeRuns({
      services: {
        ...services,
        events: {
          broadcast: () => undefined,
          toOrigin: (_o, event, payload) => sent.push({ event, payload: payload as never }),
        },
      },
      protection: {
        requireApproval: () => Promise.resolve({ approvalId: 'apr_1' }),
        registerPreview: () => ({ previewId: 'prv_1' }),
        effective: () => Promise.reject(new Error('unused')),
      },
      runners: {
        docker: dockerRunner,
        local: localRunner,
        server: createServerRunner(() => Promise.reject(new Error('unused'))),
      },
      plan: () => Promise.resolve(plan),
    });
    const finished = async (runId: string) => {
      await vi.waitFor(
        () =>
          expect(sent.some((s) => s.event === 'code.run.finished' && s.payload.runId === runId)).toBe(true),
        {
          timeout: 30_000,
        },
      );
      return {
        outcome: sent.find((s) => s.event === 'code.run.finished' && s.payload.runId === runId)?.payload
          .outcome,
        events: sent
          .filter((s) => s.event === 'code.run.event' && s.payload.runId === runId)
          .map((s) => s.payload.event as CodeRunEvent),
      };
    };
    return { runs, finished };
  }

  const inContainer = (script: string): string =>
    execFileSync('docker', ['compose', 'exec', '-T', 'php-app', 'sh', '-c', script], {
      cwd: ENV_DIR,
      encoding: 'utf8',
      env: { ...process.env, SUITE_GENERATED_DIR: GENERATED_DIR },
    }).trim();

  const origin = { id: 1 } as unknown as OriginPort;
  const signal = new AbortController().signal;

  it('runs User::count() with docker compose exec', async () => {
    const { runs, finished } = dockerRuns(start().core.services);
    const { runId } = await runs.start({ code: 'User::count()', rollback: true }, origin, signal);
    const { outcome, events } = await finished(runId);
    expect(outcome).toBe('ok');
    expect(resultOf(events)).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
    expect(inContainer('ls /tmp | grep suite-code || true')).toBe('');
  });

  it('cancels a run: the process in the container and its pid file are gone', async () => {
    const { runs, finished } = dockerRuns(start().core.services);
    const { runId } = await runs.start({ code: 'sleep(60);', rollback: false }, origin, signal);
    await vi.waitFor(() => expect(inContainer('ls /tmp | grep suite-code || true')).not.toBe(''), {
      timeout: 20_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const cancelled = Date.now();
    await runs.cancel(runId, origin);
    expect((await finished(runId)).outcome).toBe('cancelled');
    expect(Date.now() - cancelled).toBeLessThan(3000);
    expect(inContainer('pgrep -x php || true')).toBe('');
    expect(inContainer('ls /tmp | grep suite-code || true')).toBe('');
  });

  it('times out: nothing keeps running in the container', async () => {
    const t = start();
    t.store.settings.set('code.timeoutSeconds', 2);
    const { runs, finished } = dockerRuns(t.core.services);
    const { runId } = await runs.start({ code: 'sleep(60);', rollback: false }, origin, signal);
    expect((await finished(runId)).outcome).toBe('timeout');
    expect(inContainer('pgrep -x php || true')).toBe('');
    expect(inContainer('ls /tmp | grep suite-code || true')).toBe('');
  });
});
