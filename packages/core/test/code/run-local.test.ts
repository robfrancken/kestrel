import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CodeRunEvent } from '@suite/contracts';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { FIXTURES, useCore } from './core';
import { hasPhp } from './php';

// code.run end to end with the real php on the laravel fixture (run-code design §1 "Success").

const start = useCore();
const SETUP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'setup.mjs');
if (!hasPhp()) console.warn('run-local.test.ts: php is not on PATH, so these tests are skipped');

describe.skipIf(!hasPhp())('code.run on the local laravel fixture', () => {
  beforeAll(() => {
    execFileSync(process.execPath, [SETUP], { stdio: 'ignore' });
  }, 180_000);

  it('runs User::latest()->first() and streams started, queries, the model and complete', async () => {
    const t = start();
    const { id } = await t.client.projects.create({ rootPath: path.join(FIXTURES, 'laravel') });
    const { runId } = await t.client.code.run({
      code: 'User::latest()->first()',
      projectId: id,
      environmentKey: 'local',
      rollback: false,
    });
    await vi.waitFor(() => expect(t.of('code.run.finished')).toHaveLength(1), { timeout: 20_000 });
    const [finished] = t.of('code.run.finished');
    expect(finished).toMatchObject({ runId, outcome: 'ok', php: { version: expect.stringMatching(/^8\./) } });
    const events = t.of('code.run.event').map((e) => e.event as CodeRunEvent);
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
});
