import { CODE_TIMELINE_EXCERPT_BYTES, CodeTimelineDataSchema, type TimelineEvent } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { codeExcerpt } from '#mock-core/applets/code/timeline';
import { setup } from '../helpers';
import { answerPrompts, inShop, runToEnd, SHOP } from './run-helpers';

// The code applet's runs in the Project timeline (query-lens amendment 4; C6b's rules through F4's mock timeline).

const codeEntries = async (core: ReturnType<typeof setup>['core']): Promise<TimelineEvent[]> =>
  (await core.timeline.list({ projectId: SHOP, filter: { applet: 'code', kind: 'codeRun' } })).events;

describe('the code scenario', () => {
  it('seeds three finished production runs: a Read-only run, a Dry run and its Apply', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const entries = await codeEntries(core);
    expect(entries.map((e) => [e.environmentKey, e.outcome, e.summary])).toEqual([
      ['production', 'ok', 'apply · orders'],
      ['production', 'ok', 'dryRun · orders'],
      ['production', 'ok', 'readOnly · orders'],
    ]);
    const [apply, dryRun] = entries.map((e) => CodeTimelineDataSchema.parse(e.data));
    expect(dryRun).toMatchObject({
      level: 'dryRun',
      outcome: 'ok',
      writes: [{ connection: 'pgsql', operation: 'delete', table: 'users', statements: 1, rows: 1 }],
    });
    expect(apply).toMatchObject({ level: 'apply', applyOf: dryRun!.runId });
    close();
  });

  it('seeds them once, as a reload keeps the timeline', () => {
    const storage = new Map<string, string>();
    const store = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    };
    const first = setup({ scenario: 'code', storage: store });
    first.mock.state.persist('timeline');
    first.close();
    const second = setup({ scenario: 'code', storage: store });
    expect(second.mock.state.timeline.filter((r) => r.event.applet === 'code')).toHaveLength(3);
    second.close();
  });
});

describe('which runs are recorded', () => {
  it('records protected runs and every Dry run of a Project environment, at the start and the finish', async () => {
    const { core, close } = setup({ scenario: 'code' });
    answerPrompts(core);
    const seeded = (await codeEntries(core)).length;
    await runToEnd(core, inShop('local', 'return 1;'));
    await runToEnd(core, {
      code: 'return 1;',
      level: 'dryRun',
      target: { kind: 'local', path: '/Users/dev/Code/shop' },
    });
    expect(await codeEntries(core)).toHaveLength(seeded);

    const dryRun = await runToEnd(core, inShop('local', 'return 1;', { level: 'dryRun' }));
    const readOnly = await runToEnd(core, inShop('production', 'return 1;', { level: 'readOnly' }));
    const entries = (await codeEntries(core)).slice(0, 4);
    expect(entries.map((e) => [e.targetRef, e.environmentKey, e.outcome])).toEqual([
      [readOnly.runId, 'production', 'ok'],
      [readOnly.runId, 'production', null],
      [dryRun.runId, 'local', 'ok'],
      [dryRun.runId, 'local', null],
    ]);
    const [finished, started] = entries.map((e) => CodeTimelineDataSchema.parse(e.data));
    expect(started).toMatchObject({ outcome: null, durationMs: null, queries: null });
    expect(finished).toMatchObject({
      level: 'readOnly',
      outcome: 'ok',
      scratchpad: 'scratchpad',
      target: 'shop · Production (server shop-prod:/var/www/shop/current)',
      php: '8.3.12',
      codeExcerpt: 'return 1;',
    });
    expect(finished?.approvalId).toMatch(/^apr_/);
    expect(finished?.codeSha256).toMatch(/^[0-9a-f]{64}$/);
    close();
  });

  it('notes the lint rules found, and fails a run the database refused', async () => {
    const { core, close } = setup({ scenario: 'code' });
    answerPrompts(core);
    await runToEnd(core, inShop('production', 'User::truncate();', { level: 'readOnly' }));
    const [entry] = await codeEntries(core);
    expect(entry?.outcome).toBe('failed');
    expect(CodeTimelineDataSchema.parse(entry?.data)).toMatchObject({
      outcome: 'exception',
      lintRules: ['truncate'],
    });
    close();
  });
});

describe('codeExcerpt', () => {
  it('cuts on a character boundary', () => {
    expect(codeExcerpt('€'.repeat(683))).toBe('€'.repeat(682));
    expect(new TextEncoder().encode(codeExcerpt('a'.repeat(5000))).length).toBe(CODE_TIMELINE_EXCERPT_BYTES);
  });
});
