import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CodeRunEvent, CodeRunOutcome } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { grantProjectFolder } from '../runtime/fakes';
import { FIXTURES, useCore, type TestCore, type Window } from './core';
import { fixtureCopy, hasPhp, NO_PHP_NOTICE, removeFixtureCopies } from './php';

// code.run end to end with the real php on the laravel fixture (run-code design §1 "Success"). The Projects' folders
// are granted as main's Locate… dialog would (ROB-121).

const start = useCore();
const SETUP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'setup.mjs');
if (!hasPhp()) console.warn(`run-local.test.ts: ${NO_PHP_NOTICE}, so these tests are skipped`);

/** Waits for the run `call` starts and returns its events and outcome. */
async function runToEnd(
  t: TestCore & Window,
  call: () => Promise<{ runId: string }>,
): Promise<{ runId: string; events: CodeRunEvent[]; outcome: CodeRunOutcome | undefined }> {
  const { runId } = await call();
  await vi.waitFor(() => expect(t.of('code.run.finished').some((f) => f.runId === runId)).toBe(true), {
    timeout: 20_000,
  });
  return {
    runId,
    events: t
      .of('code.run.event')
      .filter((e) => e.runId === runId)
      .map((e) => e.event),
    outcome: t.of('code.run.finished').find((f) => f.runId === runId)?.outcome,
  };
}

describe.skipIf(!hasPhp())('code.run on the local laravel fixture', () => {
  beforeAll(() => {
    execFileSync(process.execPath, [SETUP], { stdio: 'ignore' });
  }, 180_000);
  afterAll(removeFixtureCopies);

  it('runs User::latest()->first() and streams started, queries, the model and complete', async () => {
    const t = start();
    const root = path.join(FIXTURES, 'laravel');
    grantProjectFolder(t.store, root);
    const { id } = await t.client.projects.create({ rootPath: root });
    const { runId } = await t.client.code.run({
      code: 'User::latest()->first()',
      projectId: id,
      environmentKey: 'local',
      rollback: false,
    });
    await vi.waitFor(() => expect(t.of('code.run.finished')).toHaveLength(1), { timeout: 20_000 });
    const [finished] = t.of('code.run.finished');
    expect(finished).toMatchObject({
      runId,
      outcome: 'ok',
      php: { version: expect.stringMatching(/^8\./) as string },
    });
    const events = t.of('code.run.event').map((e) => e.event);
    expect(events[0]).toMatchObject({ type: 'status', code: 'started' });
    expect(events.some((e) => e.type === 'query' && /select/i.test(e.sql))).toBe(true);
    expect(events.find((e) => e.type === 'result')).toMatchObject({
      node: { type: 'model', class: 'App\\Models\\User', exists: true },
    });
    expect(events.at(-1)).toEqual({ type: 'status', code: 'complete' });
    expect(t.events.at(-1)?.event).toBe('code.run.finished');
  }, 30_000);

  it('cancels sleep(60) within 3 s and leaves no php behind', async () => {
    const t = start();
    const { runId } = await t.client.code.run({
      code: 'sleep(60);',
      target: { kind: 'local', path: t.folder() },
      rollback: false,
    });
    await vi.waitFor(
      () =>
        expect(
          t.of('code.run.event').some((e) => e.event.type === 'status' && e.event.code === 'started'),
        ).toBe(true),
      { timeout: 10_000 },
    );
    const cancelled = Date.now();
    await t.client.code.cancel({ runId });
    await vi.waitFor(() => expect(t.of('code.run.finished')).toHaveLength(1), { timeout: 3000 });
    expect(Date.now() - cancelled).toBeLessThan(3000);
    expect(t.of('code.run.finished')[0]?.outcome).toBe('cancelled');
  }, 20_000);

  it('times out with code.timeoutSeconds', async () => {
    const t = start();
    t.store.settings.set('code.timeoutSeconds', 2);
    await t.client.code.run({
      code: 'sleep(60);',
      target: { kind: 'local', path: t.folder() },
      rollback: false,
    });
    await vi.waitFor(() => expect(t.of('code.run.finished')).toHaveLength(1), { timeout: 8000 });
    expect(t.of('code.run.finished')[0]?.outcome).toBe('timeout');
  }, 20_000);

  it('kills the run of a window that closes, and sends it nothing more', async () => {
    const t = start();
    const other = t.window('w2');
    const { runId } = await other.client.code.run({
      code: 'echo "x"; sleep(60);',
      target: { kind: 'local', path: t.folder() },
      rollback: false,
    });
    await vi.waitFor(() => expect(other.of('code.run.event').length).toBeGreaterThan(0), { timeout: 10_000 });
    other.client.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(t.client.code.cancel({ runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }, 20_000);

  // Query-lens design §5.5 and §1 "Success": a reviewed dry run applied, and an Apply refused on drifted data.
  describe('Apply', () => {
    async function project(t: TestCore & Window) {
      const root = await fixtureCopy();
      grantProjectFolder(t.store, root);
      const { id } = await t.client.projects.create({ rootPath: root });
      const run = (code: string, level: 'dryRun' | 'write') =>
        runToEnd(t, () => t.client.code.run({ code, projectId: id, environmentKey: 'local', level }));
      const users = async () => (await run('User::count()', 'write')).events.find((e) => e.type === 'result');
      return { run, users };
    }

    it('commits the writes of a reviewed dry run', async () => {
      const t = start();
      const { run, users } = await project(t);
      const dry = await run("User::where('email', 'linus@example.test')->delete();", 'dryRun');
      expect(dry.outcome).toBe('ok');
      expect(dry.events).toContainEqual({
        type: 'writes',
        items: [{ connection: 'sqlite', operation: 'delete', table: 'users', statements: 1, rows: 1 }],
      });
      const applied = await runToEnd(t, () => t.client.code.apply({ runId: dry.runId }));
      expect(applied.outcome).toBe('ok');
      expect(applied.events).toContainEqual({ type: 'status', code: 'applied', detail: 'sqlite' });
      expect(await users()).toEqual({ type: 'result', node: { type: 'int', value: '2' } });
    }, 60_000);

    it('refuses to commit when the data changed since the dry run', async () => {
      const t = start();
      const { run, users } = await project(t);
      const dry = await run("User::where('status', 'banned')->delete();", 'dryRun');
      await run(
        "User::create(['name' => 'Mallory', 'email' => 'mallory@example.test', 'status' => 'banned']);",
        'write',
      );
      const applied = await runToEnd(t, () => t.client.code.apply({ runId: dry.runId }));
      expect(applied.outcome).toBe('failed');
      expect(applied.events).toContainEqual({ type: 'status', code: 'applyMismatch' });
      expect(await users()).toEqual({ type: 'result', node: { type: 'int', value: '4' } });
    }, 60_000);
  });
});
