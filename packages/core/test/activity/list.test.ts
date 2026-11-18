import { PROCESSES_MAX, ServerProcessListSchema } from '@suite/contracts';
import { fakeSql } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { LIST_TEXT_BUDGET_BYTES, shapeList } from '#core/activity/list';
import { LISTED_TTL_MS, listedStart, rememberListed } from '#core/activity/listed';
import { jobApplicationName } from '#core/transfer/tools/secrets';
import { connectionConfig, windowA } from '../runtime/fakes';
import { serverProcess, setupActivity, withMembers, withProcesses } from './support';

// activity.list (WP 5.10 plan §2.3, Task 4.1): the driver's list from the meta session, every session of the
// connection marked as its own, idle sessions left out unless asked, the busy ones first, capped, its query text kept
// under one message's budget, and the returned ids remembered for kill's checks.

const ids = (items: { id: string }[], only: ReadonlySet<string>): string[] =>
  items.filter((item) => only.has(item.id)).map((item) => item.id);

describe('activity.list', () => {
  it("marks every session of the connection as its own, and no other client's", async () => {
    const t = await setupActivity();
    await t.runToEnd('SELECT 1');
    const tab = await t.internals.connections.session('conn-1', 'tab:t1');
    const browse = await t.internals.connections.session('conn-1', 'browse');
    const meta = await t.internals.connections.session('conn-1', 'meta');
    const other = await t.otherClient();
    const { items } = await t.list();
    const own = items.filter((process) => process.own).map((process) => process.id);
    expect(own.sort()).toEqual(
      [tab.driver.backendId, browse.driver.backendId, meta.driver.backendId].map(String).sort(),
    );
    expect(items.find((process) => process.id === other.backendId)?.own).toBe(false);
  });

  it('hides idle sessions unless asked, and sorts the busy ones first', async () => {
    const extra = [
      serverProcess('901', { state: 'idle', durationMs: null }),
      serverProcess('902', { state: 'active', durationMs: 10 }),
      serverProcess('903', { state: 'waiting', durationMs: 5 }),
      serverProcess('904', { state: 'idleInTransaction', durationMs: 100_000 }),
      serverProcess('905', { state: 'other', durationMs: null }),
      serverProcess('906', { state: 'active', durationMs: null }),
    ];
    const t = await setupActivity({ descriptor: withProcesses(() => extra) });
    const mine = new Set(extra.map((process) => process.id));
    expect(ids((await t.list(false)).items, mine)).toEqual(['902', '903', '906', '904', '905']);
    expect(ids((await t.list(true)).items, mine)).toEqual(['902', '903', '906', '904', '901', '905']);
  });

  it('caps the list and says so', async () => {
    const many = Array.from({ length: PROCESSES_MAX + 1 }, (_, i) => serverProcess(String(10_000 + i)));
    const t = await setupActivity({ descriptor: withProcesses(() => many) });
    const { items, truncated } = await t.list();
    expect(items).toHaveLength(PROCESSES_MAX);
    expect(truncated).toBe(true);
  });

  it("keeps the whole list's query text under one message's budget, marking what it cut", async () => {
    // One string shared by every session: 5,000 × 16 KiB would be 80 MB in one response.
    const long = 'é'.repeat(8192);
    const many = Array.from({ length: PROCESSES_MAX }, (_, i) =>
      serverProcess(String(10_000 + i), { query: long }),
    );
    const t = await setupActivity({ descriptor: withProcesses(() => many) });
    const list = await t.list();
    const encoder = new TextEncoder();
    const total = list.items.reduce((sum, process) => sum + encoder.encode(process.query ?? '').length, 0);
    expect(total).toBeLessThanOrEqual(LIST_TEXT_BUDGET_BYTES);
    const cut = list.items.filter((process) => process.query !== null && process.query !== long);
    expect(cut.length).toBeGreaterThan(0);
    expect(cut.every((process) => process.queryTruncated)).toBe(true);
    expect(ServerProcessListSchema.safeParse(list).success).toBe(true);
  });

  it('leaves a list under the budget as it is', () => {
    const list = shapeList([serverProcess('1', { query: 'x'.repeat(16_000) })], true);
    expect(list.items[0]).toMatchObject({ query: 'x'.repeat(16_000), queryTruncated: false });
  });

  it("reports the driver's statements to the console log as app reads", async () => {
    const t = await setupActivity();
    await t.list();
    expect(
      t.consoleEntries('app').some((entry) => entry.sql.includes("fake_introspect('processList')")),
    ).toBe(true);
  });

  it('answers UNSUPPORTED for a driver without the features', async () => {
    const t = await setupActivity({
      descriptor: withMembers((fake) => ({
        capabilitiesFor: (server) => ({ ...fake.descriptor.capabilitiesFor(server), features: [] }),
      })),
    });
    await expect(t.list()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('remembers the ids it listed for ten minutes, with their start', async () => {
    const t = await setupActivity();
    const runtime = t.internals.connections.ready('conn-1');
    rememberListed(runtime, [serverProcess('77', { backendStartedAt: 'then' })], 0);
    expect(listedStart(runtime, '77', LISTED_TTL_MS - 1)).toEqual({ backendStartedAt: 'then' });
    expect(listedStart(runtime, '77', LISTED_TTL_MS + 1)).toBeNull();
    expect(listedStart(runtime, '78', 0)).toBeNull();
  });

  it('lists a session another client runs a statement in, with its query', async () => {
    const t = await setupActivity();
    const { id, stop } = await t.running(fakeSql.sleep(5));
    const found = (await t.list()).items.find((process) => process.id === id);
    expect(found).toMatchObject({ state: 'active', query: fakeSql.sleep(5), own: false });
    await stop();
  });

  it("marks the app's sessions on another saved connection to the same server as its own (review of #198)", async () => {
    const t = await setupActivity();
    const open = async (id: string, host: string) => {
      t.store.connections.save(connectionConfig({ id, name: id, host, safeMode: 'off' }));
      t.store.secrets.set(id, 'dbPassword', { ciphertext: 'enc:pw', backend: 'keychain' });
      await t.runtime.connections.open(id, windowA);
      return (await t.internals.connections.session(id, 'tab:x')).driver.backendId ?? '';
    };
    const sameServer = await open('conn-2', 'db.internal');
    // Another host is another server, even where the fake happens to share one.
    const otherServer = await open('conn-3', 'replica.internal');
    const { items } = await t.list();
    expect(items.find((process) => process.id === sameServer)?.own).toBe(true);
    expect(items.find((process) => process.id === otherServer)?.own).toBe(false);
  });

  it('marks a session the connection is still opening as its own (review of #198)', async () => {
    const t = await setupActivity();
    const connector = t.internals.connections.ready('conn-1').connector;
    if (!connector) throw new Error('expected an open connection');
    // Opened through the connection, not yet one of its sessions: its startup SQL, say, still runs.
    const opening = await connector.openSession('tab:opening', null, new AbortController().signal);
    const { items } = await t.list();
    expect(items.find((process) => process.id === opening.backendId)?.own).toBe(true);
    await opening.close();
    expect((await t.list()).items.some((process) => process.id === opening.backendId)).toBe(false);
  });

  it("marks a running backup or restore job's tool session as its own (review of #198)", async () => {
    const tool = serverProcess('8001', { applicationName: jobApplicationName('job-7'), user: 'postgres' });
    const t = await setupActivity({ descriptor: withProcesses(() => [tool]) });
    const job = {
      jobId: 'job-7',
      kind: 'backup' as const,
      connectionId: 'conn-1',
      title: 'Back up',
      startedAt: '2026-10-22T10:00:00.000Z',
      status: 'running' as const,
      processed: 0,
      total: null,
      unit: 'bytes' as const,
    };
    t.jobs.push(job);
    expect((await t.list()).items.find((process) => process.id === '8001')?.own).toBe(true);
    t.jobs.splice(0, 1, { ...job, status: 'ok' });
    expect((await t.list()).items.find((process) => process.id === '8001')?.own).toBe(false);
  });
});
