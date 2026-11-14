import type { CodeRunEvent, CoreEvents } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CODE_SCRATCHPAD_IDS } from '#mock-core/applets/code/fixtures';
import { cannedRun } from '#mock-core/applets/code/canned';
import { PROJECT_IDS } from '#mock-core/testing';
import { setup, until } from '../helpers';

const SHOP = PROJECT_IDS.shop;
const BLOG_FOLDER = '/Users/dev/Code/blog';

type Seen =
  | { name: 'event'; runId: string; event: CodeRunEvent }
  | ({ name: 'finished' } & CoreEvents['code.run.finished']);

/** Records a window's code.run.* events in order. */
function watch(core: CoreClient): Seen[] {
  const seen: Seen[] = [];
  core.on('code.run.event', (p) => seen.push({ name: 'event', ...p }));
  core.on('code.run.finished', (p) => seen.push({ name: 'finished', ...p }));
  return seen;
}

const events = (seen: Seen[]): CodeRunEvent[] => seen.flatMap((s) => (s.name === 'event' ? [s.event] : []));
const finished = (seen: Seen[]) => seen.find((s) => s.name === 'finished');
const done = (seen: Seen[]) => until(() => finished(seen) !== undefined);

/** Runs `code` in a local folder and waits for the end. */
async function runLocal(core: CoreClient, code: string, path = BLOG_FOLDER, rollback = false) {
  const seen = watch(core);
  const { runId } = await core.code.run({ code, rollback, target: { kind: 'local', path } });
  await done(seen);
  return { runId, seen, events: events(seen), finished: finished(seen)! };
}

afterEach(() => vi.useRealTimers());

describe('code.run', () => {
  it('resolves { runId } before the first event and ends with finished', async () => {
    const { core, close } = setup();
    const seen = watch(core);
    const { runId } = await core.code.run({ code: 'return 2;', rollback: false });
    expect(seen).toEqual([]);
    await done(seen);
    expect(seen.at(-1)).toMatchObject({ name: 'finished', runId, outcome: 'ok', php: { version: '8.3.12' } });
    expect(seen.every((s) => s.runId === runId)).toBe(true);
    close();
  });

  it('returns an integer', async () => {
    const { core, close } = setup();
    const run = await runLocal(core, 'return 2;');
    expect(run.events).toEqual([
      { type: 'status', code: 'started', detail: '8.3.12' },
      { type: 'result', node: { type: 'int', value: '2' } },
      { type: 'status', code: 'complete' },
    ]);
    expect(run.finished.outcome).toBe('ok');
    close();
  });

  it('throws an exception at the line of the throw', async () => {
    const { core, close } = setup();
    const run = await runLocal(core, "$a = 1;\nthrow new \\RuntimeException('boom');");
    const exception = run.events.find((e) => e.type === 'exception');
    expect(exception).toMatchObject({
      class: 'RuntimeException',
      message: 'boom',
      file: 'code://scratchpad',
      line: 2,
    });
    if (exception?.type !== 'exception') throw new Error('unreachable');
    expect(exception.trace.filter((f) => f.vendor)).toHaveLength(1);
    expect(run.events.at(-1)).toEqual({ type: 'status', code: 'complete' });
    expect(run.finished.outcome).toBe('exception');
    close();
  });

  it('names the scratchpad in an exception’s file', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const seen = watch(core);
    await core.code.run({
      code: 'throw new Oops("no");',
      scratchpadId: CODE_SCRATCHPAD_IDS.scratch,
      rollback: false,
    });
    await done(seen);
    expect(events(seen).find((e) => e.type === 'exception')).toMatchObject({
      class: 'Oops',
      message: 'no',
      file: 'code://scratch',
    });
    await expect(core.code.run({ code: '1;', scratchpadId: 'nope', rollback: false })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    close();
  });

  it('refuses a run that names both an environment and a local folder', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const seen = watch(core);
    await expect(
      core.code.run({
        code: 'return 1;',
        projectId: SHOP,
        environmentKey: 'local',
        target: { kind: 'local', path: BLOG_FOLDER },
        level: 'write',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen).toEqual([]);
    close();
  });

  it('streams echoed string literals as stdout', async () => {
    const { core, close } = setup();
    const run = await runLocal(core, 'echo "hi\\n"; print \'there\';');
    expect(run.events).toContainEqual({ type: 'output', stream: 'stdout', text: 'hi\nthere' });
    expect(run.finished.outcome).toBe('ok');
    close();
  });

  it('plays the showcase for anything else', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const run = await runLocal(core, 'User::latest()->first();', '/Users/dev/Code/shop', true);
    const kinds = run.events.map((e) => (e.type === 'status' ? `status:${e.code}` : e.type));
    expect(kinds).toEqual([
      'status:started',
      'query',
      'query',
      'query',
      'dump',
      'output',
      'result',
      'writes',
      'status:rolledBack',
      'status:complete',
    ]);
    expect(run.events.find((e) => e.type === 'output')).toMatchObject({ text: 'Loaded 1 user\n' });
    expect(run.events.find((e) => e.type === 'result')).toMatchObject({
      node: { type: 'model', class: 'App\\Models\\User', key: 42 },
    });
    close();
  });

  it('says rollback is unavailable for plain PHP, and runs it on the old rollback flag outside a Project', async () => {
    const { core, close } = setup();
    const run = await runLocal(core, 'return 1;', BLOG_FOLDER, true);
    expect(run.events).toEqual([
      { type: 'status', code: 'started', detail: '8.3.12' },
      { type: 'status', code: 'rollbackUnavailable' },
      { type: 'result', node: { type: 'int', value: '1' } },
      { type: 'status', code: 'complete' },
    ]);
    expect(run.finished.outcome).toBe('ok');
    close();
  });

  it('fails each target in the errors scenario', async () => {
    const { core, close } = setup({ scenario: 'errors' });
    const local = await runLocal(core, 'return 1;');
    expect(local.events).toEqual([{ type: 'status', code: 'phpNotFound' }]);
    expect(local.finished).toMatchObject({ outcome: 'failed', php: null });
    close();

    const code = setup({ scenario: 'code' });
    code.mock.state.settings['code.phpBinary'] = '/no/php';
    expect((await runLocal(code.core, 'return 1;')).events).toEqual([
      { type: 'status', code: 'phpNotFound' },
    ]);
    code.close();
  });

  it('fails a run through Lerd’s PHP in a folder its container can’t reach (2.77.0)', async () => {
    const { core, mock, close } = setup({ scenario: 'code' });
    mock.state.settings['code.phpBinary'] = '/Users/dev/.local/share/lerd/bin/php';
    expect((await runLocal(core, 'return 1;', '/Volumes/Work/blog')).events).toEqual([
      { type: 'status', code: 'folderUnreachable', detail: '/Volumes/Work/blog' },
    ]);
    expect((await runLocal(core, 'return 1;')).finished.outcome).toBe('ok');
    // A global scratchpad runs from the app's temp folder, which Lerd reaches.
    const global = watch(core);
    await core.code.run({ code: 'return 1;', rollback: false });
    await done(global);
    expect(finished(global)?.outcome).toBe('ok');
    close();
  });

  it('fails docker and server targets in the errors scenario, and an invalid target anywhere', async () => {
    const errors = setup({ scenario: 'errors' });
    const shop = await errors.core.projects.create({ rootPath: '/Users/dev/Code/shop' });
    const server = await errors.core.servers.create({
      draft: {
        name: 'web',
        host: 'web.example.com',
        port: 22,
        user: 'deploy',
        auth: 'agent',
        keyPath: null,
        jumpHosts: [],
        environment: 'production',
        color: null,
        secretPolicy: 'store',
      },
    });
    await errors.core.projects.link({
      projectId: shop.id,
      environmentKey: 'production',
      applet: 'shared',
      kind: 'server',
      targetId: server.id,
    });
    errors.core.on('prompt.request', (prompt) => {
      void errors.core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'confirm', confirmed: true },
      });
    });
    const failureIn = async (environmentKey: string) => {
      const seen = watch(errors.core);
      await errors.core.code.run({ code: '1;', projectId: shop.id, environmentKey, level: 'readOnly' });
      await done(seen);
      return events(seen);
    };
    expect(await failureIn('local')).toEqual([
      { type: 'status', code: 'serviceNotRunning', detail: 'laravel.test' },
    ]);
    expect(await failureIn('production')).toEqual([
      { type: 'status', code: 'sshFailed', detail: 'SSH_AUTH_FAILED' },
    ]);
    errors.close();

    const { core, close } = setup({ scenario: 'code' });
    await core.code.environments.save({
      projectId: SHOP,
      environmentKey: 'staging',
      settings: { target: 'server', path: '/srv' },
    });
    const invalid = watch(core);
    await core.code.run({ code: '1;', projectId: SHOP, environmentKey: 'staging', rollback: false });
    await done(invalid);
    expect(events(invalid)).toEqual([{ type: 'status', code: 'targetInvalid', detail: 'noServer' }]);
    expect(finished(invalid)).toMatchObject({ outcome: 'failed', php: null });
    close();
  });

  it('cancels a run mid-stream (Review Focus 4)', async () => {
    const { core, close } = setup();
    const seen = watch(core);
    const { runId } = await core.code.run({ code: 'sleep(60);', rollback: false });
    await until(() => events(seen).some((e) => e.type === 'status' && e.code === 'started'));
    await core.code.cancel({ runId });
    expect(seen.at(-1)).toMatchObject({ name: 'finished', outcome: 'cancelled' });
    const count = seen.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seen).toHaveLength(count);
    await expect(core.code.cancel({ runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    close();
  });

  it('times out after code.timeoutSeconds', async () => {
    vi.useFakeTimers();
    const { core, close } = setup();
    await core.settings.set({ key: 'code.timeoutSeconds', value: 1 });
    const seen = watch(core);
    await core.code.run({ code: 'sleep(60);', rollback: false });
    await vi.advanceTimersByTimeAsync(999);
    expect(finished(seen)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(finished(seen)).toMatchObject({ outcome: 'timeout', php: { version: '8.3.12' } });
    close();
  });

  it('sends events only to the window that started the run (Review Focus 2)', async () => {
    const { mock, core, close } = setup();
    const other = mock.createClient({ windowId: 'w2' });
    const mine = watch(core);
    const theirs = watch(other);
    const { runId } = await core.code.run({ code: 'sleep(60);', rollback: false });
    await until(() => mine.length > 0);
    await expect(other.code.cancel({ runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await core.code.cancel({ runId });
    expect(theirs).toEqual([]);
    close();
  });

  it('stops a run silently when its window disconnects', async () => {
    const { mock, close } = setup();
    const window = mock.createClient({ windowId: 'w2' });
    const seen = watch(window);
    // The showcase streams for a few hundred ms: a disconnect after its first event must stop the rest.
    await window.code.run({ code: 'User::first();', rollback: false });
    await until(() => seen.length > 0);
    const sent = vi.spyOn(mock.state.events, 'toOrigin');
    window.close();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(sent).not.toHaveBeenCalled();
    close();
  });
});

describe('protected environments (Review Focus 3)', () => {
  it('asks before a production run, and a refusal sends no run events', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const seen = watch(core);
    const prompts: CoreEvents['prompt.request'][] = [];
    core.on('prompt.request', (prompt) => {
      prompts.push(prompt);
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'confirm', confirmed: false },
      });
    });
    await expect(
      core.code.run({ code: 'return 1;', projectId: SHOP, environmentKey: 'production', rollback: true }),
    ).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(prompts).toEqual([
      expect.objectContaining({
        kind: 'confirm',
        applet: 'code',
        action: 'dryRun · return 1;',
        target: 'shop · Production (server shop-prod:/var/www/shop/current)',
        environment: { name: 'Production', tag: 'production' },
        riskClass: 'execute',
        rung: 'confirm',
      }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen).toEqual([]);
    close();
  });

  it('asks before a staging run too (the ladder: staging execute is confirm)', async () => {
    const { core, close } = setup({ scenario: 'code' });
    await core.code.environments.save({
      projectId: SHOP,
      environmentKey: 'staging',
      settings: { target: 'docker', service: 'laravel.test', path: '/var/www/html' },
    });
    const asked: string[] = [];
    core.on('prompt.request', (prompt) => {
      if (prompt.kind === 'confirm') asked.push(prompt.environment.tag);
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'confirm', confirmed: true },
      });
    });
    const seen = watch(core);
    await core.code.run({ code: 'return 1;', projectId: SHOP, environmentKey: 'staging', rollback: true });
    await done(seen);
    expect(asked).toEqual(['staging']);
    close();
  });

  it('runs after a yes, and never asks for local or global runs', async () => {
    const { core, close } = setup({ scenario: 'code' });
    let asked = 0;
    core.on('prompt.request', (prompt) => {
      asked++;
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'confirm', confirmed: true },
      });
    });
    const seen = watch(core);
    await core.code.run({ code: 'return 1;', projectId: SHOP, environmentKey: 'production', rollback: true });
    await done(seen);
    expect(asked).toBe(1);
    expect(finished(seen)?.outcome).toBe('ok');
    seen.length = 0;
    await core.code.run({ code: 'return 1;', projectId: SHOP, environmentKey: 'local', rollback: false });
    await done(seen);
    seen.length = 0;
    await core.code.run({ code: 'return 1;', rollback: false });
    await done(seen);
    expect(asked).toBe(1);
    close();
  });
});

// Query-lens design §5.1: the old rollback flag maps onto the levels.
describe('run levels', () => {
  it('plays a Dry run exactly as the rollback flag did, and a Write run without rolling back', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const play = async (level: { level: 'dryRun' | 'write' } | { rollback: boolean }) => {
      const seen = watch(core);
      await core.code.run({
        code: 'return 1;',
        target: { kind: 'local', path: '/Users/dev/Code/shop' },
        ...level,
      });
      await done(seen);
      return events(seen);
    };
    const dryRun = await play({ level: 'dryRun' });
    expect(dryRun).toEqual(await play({ rollback: true }));
    expect(dryRun).toContainEqual({ type: 'status', code: 'rolledBack' });
    const write = await play({ level: 'write' });
    expect(write).toEqual(await play({ rollback: false }));
    expect(write).not.toContainEqual({ type: 'status', code: 'rolledBack' });
    close();
  });
});

describe('cannedRun', () => {
  const ctx = {
    laravel: false,
    level: 'write' as const,
    rollbackOptional: false,
    failure: null,
    name: 'x',
    facts: { connection: 'sqlite', driver: 'sqlite', database: null },
    delay: () => 0,
  };

  it('waits forever on sleep(', () => {
    expect(cannedRun('sleep(5);', ctx).at(-1)).toEqual({ delayMs: 0, wait: 'forever' });
  });

  it('plays only the failure when there is one', () => {
    expect(cannedRun('return 1;', { ...ctx, failure: { code: 'bootFailed' } })).toEqual([
      { delayMs: 0, event: { type: 'status', code: 'bootFailed' } },
    ]);
  });
});
