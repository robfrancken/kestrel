import { CodeRunRecordSchema, type CodeScratchpadRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RunRecord } from '#mock-core/applets/code/apply';
import { CODE_SCRATCHPAD_IDS } from '#mock-core/applets/code/fixtures';
import { storedRecord } from '#mock-core/applets/code/history';
import { setup } from '../helpers';
import { answerPrompts, finishedOf, inShop, runToEnd, SHOP, watch } from './run-helpers';

// Run history in the mock (query-lens design §6.1, §6.3; C7 Review Focus 4).

const USERS: CodeScratchpadRef = { source: 'personal', scratchpadId: CODE_SCRATCHPAD_IDS.users };
const ORDERS: CodeScratchpadRef = { source: 'personal', scratchpadId: CODE_SCRATCHPAD_IDS.orders };
const SHOP_FOLDER = { kind: 'local', path: '/Users/dev/Code/shop' } as const;

afterEach(() => vi.useRealTimers());

describe('the code scenario', () => {
  it('seeds the users scratchpad with two runs whose results differ in one value', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const { runs, next } = await core.code.history.list({ scratchpad: USERS });
    expect(next).toBeNull();
    expect(runs).toHaveLength(2);
    expect(runs.map((r) => [r.level, r.outcome, r.environment?.key, r.valuesKept])).toEqual([
      ['write', 'ok', 'local', true],
      ['write', 'ok', 'local', true],
    ]);
    expect(Date.parse(runs[0]!.startedAt) - Date.parse(runs[1]!.startedAt)).toBe(5 * 60_000);
    const results = await Promise.all(
      runs.map(async (r) =>
        (await core.code.history.get({ runId: r.runId })).events.find((e) => e.type === 'result'),
      ),
    );
    expect(results).toEqual([
      { type: 'result', node: { type: 'int', value: '2' } },
      { type: 'result', node: { type: 'int', value: '3' } },
    ]);
    close();
  });
});

describe('recording', () => {
  // 2.83.0 (hunt 7, call 3): the exit status, on the finished event and in the stored run.
  it('ends with the exit status the code gave, and keeps it with the run', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const scratchpadId = CODE_SCRATCHPAD_IDS.users;
    const exited = await runToEnd(core, inShop('local', "echo 'bye';\nexit(3);", { scratchpadId }));
    expect(exited.finished).toMatchObject({ outcome: 'ok', exitCode: 3 });
    expect(await core.code.history.get({ runId: exited.runId })).toMatchObject({ exitCode: 3 });
    const normal = await runToEnd(core, inShop('local', 'return 1;', { scratchpadId }));
    expect(normal.finished).toMatchObject({ outcome: 'ok', exitCode: 0 });
    close();
  });

  it('keeps no values of a production run with the default keepOutput, though the window got them', async () => {
    const { core, close } = setup({ scenario: 'code' });
    answerPrompts(core);
    const live = await runToEnd(
      core,
      inShop('production', 'User::first();', { level: 'readOnly', scratchpadId: CODE_SCRATCHPAD_IDS.orders }),
    );
    expect(live.events.some((e) => e.type === 'result')).toBe(true);
    const stored = await core.code.history.get({ runId: live.runId });
    expect(CodeRunRecordSchema.parse(stored)).toEqual(stored);
    expect(stored).toMatchObject({
      level: 'readOnly',
      valuesKept: false,
      environment: { key: 'production', tag: 'production' },
      target: 'shop · Production (server shop-prod:/var/www/shop/current)',
      queries: { count: 3, truncated: false },
      code: 'User::first();',
    });
    expect(stored.events.filter((e) => ['result', 'dump', 'output'].includes(e.type))).toEqual([]);
    for (const event of stored.events) if (event.type === 'query') expect(event.bindings).toEqual([]);
    expect((await core.code.history.list({ scratchpad: ORDERS })).runs.map((r) => r.runId)).toEqual([
      live.runId,
    ]);
    close();
  });

  it('keeps values per keepOutput and redacts what Laravel hides', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const { runId } = await runToEnd(
      core,
      inShop('local', 'User::first();', { scratchpadId: CODE_SCRATCHPAD_IDS.users }),
    );
    const result = (await core.code.history.get({ runId })).events.find((e) => e.type === 'result');
    if (result?.type !== 'result' || result.node.type !== 'model') throw new Error('expected a model');
    expect(result.node.attributes.find((a) => a.key === 'password')?.value).toEqual({
      type: 'redacted',
      reason: 'hidden',
    });
    await core.settings.set({ key: 'code.history.keepOutput', value: 'none' });
    const none = await runToEnd(
      core,
      inShop('local', 'return 1;', { scratchpadId: CODE_SCRATCHPAD_IDS.users }),
    );
    expect((await core.code.history.get({ runId: none.runId })).valuesKept).toBe(false);
    close();
  });

  it('keeps nothing without a scratchpad, or with maxRuns 0', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const { runId } = await runToEnd(core, { code: 'return 1;', level: 'write', target: SHOP_FOLDER });
    await expect(core.code.history.get({ runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await core.settings.set({ key: 'code.history.maxRuns', value: 0 });
    await runToEnd(core, inShop('local', 'return 1;', { scratchpadId: CODE_SCRATCHPAD_IDS.users }));
    expect((await core.code.history.list({ scratchpad: USERS })).runs).toHaveLength(2);
    close();
  });

  it('keeps the newest 50 runs of a scratchpad', async () => {
    vi.useFakeTimers();
    const { core, close } = setup();
    const pad = await core.code.scratchpads.create({
      draft: { name: 'loop', code: '', projectId: null, environmentKey: null },
    });
    const ids: string[] = [];
    for (let i = 0; i < 51; i++) {
      const seen = watch(core);
      const { runId } = await core.code.run({ code: `return ${i};`, level: 'write', scratchpadId: pad.id });
      await vi.advanceTimersByTimeAsync(500);
      expect(finishedOf(seen)).toBeDefined();
      ids.push(runId);
    }
    const scratchpad = { source: 'personal', scratchpadId: pad.id } as const;
    const first = await core.code.history.list({ scratchpad, limit: 30 });
    expect(first.next).not.toBeNull();
    const second = await core.code.history.list({ scratchpad, limit: 30, before: first.next! });
    expect(second.next).toBeNull();
    expect([...first.runs, ...second.runs].map((r) => r.runId)).toEqual(ids.slice(1).reverse());
    close();
  });

  it('keeps a shared scratchpad’s runs until its Project goes', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const shared = { source: 'shared', projectId: SHOP, fileName: 'top-customers.php' } as const;
    const { events } = await runToEnd(
      core,
      inShop('local', 'return 5;', { sharedFileName: 'top-customers.php' }),
    );
    expect(events).toContainEqual({ type: 'result', node: { type: 'int', value: '5' } });
    expect((await core.code.history.list({ scratchpad: shared })).runs).toHaveLength(1);
    await core.projects.remove({ projectId: SHOP });
    expect((await core.code.history.list({ scratchpad: shared })).runs).toEqual([]);
    close();
  });
});

describe('removing', () => {
  it('removes one run, clears a scratchpad, and goes with the scratchpad', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const [newest, oldest] = (await core.code.history.list({ scratchpad: USERS })).runs;
    await core.code.history.remove({ runId: newest!.runId });
    await expect(core.code.history.get({ runId: newest!.runId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.code.history.remove({ runId: newest!.runId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await core.code.history.list({ scratchpad: USERS })).runs.map((r) => r.runId)).toEqual([
      oldest!.runId,
    ]);
    await core.code.history.clear({ scratchpad: USERS });
    expect((await core.code.history.list({ scratchpad: USERS })).runs).toEqual([]);

    await runToEnd(core, inShop('local', 'return 1;', { scratchpadId: CODE_SCRATCHPAD_IDS.users }));
    await core.code.scratchpads.remove({ id: CODE_SCRATCHPAD_IDS.users });
    expect((await core.code.history.list({ scratchpad: USERS })).runs).toEqual([]);
    close();
  });

  it('rejects a malformed cursor', async () => {
    const { core, close } = setup({ scenario: 'code' });
    await expect(core.code.history.list({ scratchpad: USERS, before: 'abc' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    close();
  });
});

describe('redaction', () => {
  it('redacts secret keys and PEM private keys, and never the live events', () => {
    const { mock, close } = setup();
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----';
    const events: RunRecord['events'] = [
      { type: 'output', stream: 'stdout', text: `key: ${pem}\n` },
      {
        type: 'dump',
        node: {
          type: 'array',
          count: 3,
          list: false,
          truncated: false,
          items: [
            { key: 'api_key', value: { type: 'string', value: 'k', length: 1, truncated: false } },
            { key: 'cert', value: { type: 'string', value: pem, length: pem.length, truncated: false } },
            { key: 'name', value: { type: 'string', value: 'Ada', length: 3, truncated: false } },
          ],
        },
      },
    ];
    const live = structuredClone(events);
    const run = {
      events,
      protectedEnvironment: false,
      params: { code: 'x' },
      target: { label: 'local' },
      startedAt: 0,
    };
    const stored = storedRecord(mock.state, run as unknown as RunRecord);
    expect(stored.events[0]).toEqual({ type: 'output', stream: 'stdout', text: 'key: [redacted]\n' });
    const dump = stored.events[1];
    if (dump?.type !== 'dump' || dump.node.type !== 'array') throw new Error('expected an array');
    expect(dump.node.items.map((i) => i.value)).toEqual([
      { type: 'redacted', reason: 'key' },
      { type: 'redacted', reason: 'pattern' },
      { type: 'string', value: 'Ada', length: 3, truncated: false },
    ]);
    expect(events).toEqual(live);
    close();
  });
});

describe('code.exportMarkdown', () => {
  it('writes into the pretend file system, keeping the newest ten', async () => {
    const { mock, core, close } = setup();
    await core.code.exportMarkdown({ path: '/tmp/run.md', markdown: '# Run\n' });
    expect(mock.state.files.get('/tmp/run.md')).toBe('# Run\n');
    for (let i = 0; i < 10; i++)
      await core.code.exportMarkdown({ path: `/tmp/run-${i}.md`, markdown: `${i}` });
    expect(mock.state.files.has('/tmp/run.md')).toBe(false);
    expect(mock.state.files.get('/tmp/run-9.md')).toBe('9');
    close();
  });

  it('refuses a relative path, another extension and a missing folder', async () => {
    const { core, close } = setup();
    for (const path of ['run.md', '/tmp/run.txt'])
      await expect(core.code.exportMarkdown({ path, markdown: 'x' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    await expect(
      core.code.exportMarkdown({ path: '/tmp/missing/x.md', markdown: 'x' }),
    ).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
    close();
  });
});
