import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createCodeHistory } from '#core/applets/code/history';
import { createRunRecords, type RunRecord } from '#core/applets/code/records';
import type { CodeRunParams } from '#core/applets/code/targets';
import { silentLogger } from '#core/server/logger';
import type { CoreServices } from '#core/services';
import { createSqliteStore } from '#core/store/sqlite';
import { useCore } from './core';
import { hasPhp, NO_PHP_NOTICE } from './php';

// Query-lens design §6.7 "after relaunching with the same data folder, the history is still there": a run stored by
// one core is listed and fetched by the next one over the same app database.

const start = useCore();
if (!hasPhp()) console.warn(`history-restart.test.ts: ${NO_PHP_NOTICE}, so the real php case is skipped`);

describe('code run history across a restart', () => {
  it('serves the runs one history stored to the next one over the same database', async () => {
    const t = start();
    const file = path.join(t.folder(), 'suite.db');
    const open = () => {
      const store = createSqliteStore(file);
      const records = createRunRecords({ logger: silentLogger });
      const services = { store, logger: silentLogger } as unknown as CoreServices;
      return { store, records, history: createCodeHistory({ services, records }) };
    };

    const first = open();
    const pad = first.store.codeScratchpads.insert({
      name: 'users',
      code: '',
      projectId: null,
      environmentKey: null,
    });
    const ref = { source: 'personal', scratchpadId: pad.id } as const;
    const record = {
      runId: 'run_1',
      params: { code: 'echo 1;', level: 'write' } as CodeRunParams,
      level: 'write',
      applyOf: null,
      scratchpad: ref,
      scratchpadName: 'users',
      context: null,
      protectedEnvironment: false,
      target: { label: 'local /tmp', identity: null },
      approvalId: null,
      lintRules: [],
      startedAt: Date.now(),
      finishedAt: null,
      durationMs: null,
      outcome: null,
      php: null,
      writes: null,
      rolledBack: false,
      protectionLost: false,
      previewHash: null,
      applied: false,
    } satisfies RunRecord;
    first.records.started(record);
    first.records.event(record, { type: 'output', stream: 'stdout', text: '1' });
    first.records.finished({ ...record, finishedAt: Date.now(), durationMs: 3, outcome: 'ok', php: '8.3.0' });
    await first.history.list(ref, undefined, 1);
    first.store.close();

    const second = open();
    expect((await second.history.list(ref, undefined, 10)).runs.map((run) => run.runId)).toEqual(['run_1']);
    expect(await second.history.get('run_1')).toMatchObject({
      code: 'echo 1;',
      outcome: 'ok',
      events: [{ type: 'output', stream: 'stdout', text: '1' }],
    });
    second.store.close();
  });

  it.skipIf(!hasPhp())('lists and fetches a real run after the core restarts', async () => {
    const data = start().folder();
    const file = path.join(data, 'suite.db');
    const first = start({ store: createSqliteStore(file), tempDir: data });
    // The run's folder is one the user chose, never the core's own temp folder, which a code run may not use.
    const folder = first.folder();
    const pad = await first.client.code.scratchpads.create({
      draft: { name: 'hello', code: '', projectId: null, environmentKey: null },
    });
    const ref = { source: 'personal', scratchpadId: pad.id } as const;
    const { runId } = await first.client.code.run({
      code: 'echo "hello";',
      scratchpadId: pad.id,
      target: { kind: 'local', path: folder },
      level: 'write',
    });
    await vi.waitFor(() => expect(first.of('code.run.finished')).toHaveLength(1), { timeout: 20_000 });
    expect((await first.client.code.history.list({ scratchpad: ref })).runs.map((run) => run.runId)).toEqual([
      runId,
    ]);

    // A second core over the same app database reads it from the file, not from the first one's memory.
    const second = start({ store: createSqliteStore(file), tempDir: data });
    expect((await second.client.code.history.list({ scratchpad: ref })).runs.map((run) => run.runId)).toEqual(
      [runId],
    );
    const stored = await second.client.code.history.get({ runId });
    expect(stored).toMatchObject({ code: 'echo "hello";', outcome: 'ok', valuesKept: true });
    expect(stored.events).toContainEqual({ type: 'output', stream: 'stdout', text: 'hello' });
  });
});
