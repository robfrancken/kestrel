import { MONITOR_LOG_MESSAGE_BYTES } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { monitorGroupId, type DiscoveredLogSource, type NewLogEntry } from '../index';
import { SERVER_ID, useMonitorStore } from './fixture';

// Monitor applet design §4.4, §4.12, MON-8 to MON-11: sources with their cursors, stored lines, search and retention.

const T0 = Date.UTC(2026, 10, 14, 10, 0, 0);
const KEY = 'a'.repeat(32);

const source = (id: string, overrides: Partial<DiscoveredLogSource> = {}): DiscoveredLogSource => ({
  id,
  kind: 'nginxError',
  origin: 'file',
  label: 'nginx errors',
  locator: '/var/log/nginx/error.log',
  root: false,
  available: true,
  reason: null,
  maskedBy: 'shape',
  ...overrides,
});

const entry = (minute: number, overrides: Partial<NewLogEntry> = {}): NewLogEntry => ({
  at: T0 + minute * 60_000,
  approx: false,
  sourceId: 'laravel',
  level: 4,
  message: `SQLSTATE[23000] duplicate entry ${minute}`,
  detail: null,
  groupKey: null,
  release: null,
  ...overrides,
});

describe('monitor log store', () => {
  const f = useMonitorStore();

  it('syncs discovery’s sources, keeping each one’s cursor, and the added ones it is told to keep', () => {
    f.store.syncSources([source('nginx-error'), source('laravel', { kind: 'laravel' })], []);
    f.store.putSource(source('added-1', { kind: 'generic', locator: '/srv/app.log' }));
    f.store.setCursor('nginx-error', { inode: 12, offset: 4096 }, T0, 100);
    f.store.setCursor('nginx-error', { inode: 12, offset: 8192 }, T0 + 60_000, 50);
    f.store.syncSources([source('nginx-error', { available: false, reason: 'admGroup' })], ['added-1']);
    const sources = f.store.sources();
    expect(sources.map((s) => s.id)).toEqual(['added-1', 'nginx-error']);
    expect(sources[1]).toMatchObject({
      available: false,
      reason: 'admGroup',
      cursor: { inode: 12, offset: 8192 },
      skippedBytes: 150,
      lastReadAt: new Date(T0 + 60_000).toISOString(),
    });
    f.store.removeSource('added-1');
    expect(f.store.sources().map((s) => s.id)).toEqual(['nginx-error']);
  });

  it('stores lines capped to the contract, and counts their bytes', () => {
    const [stored] = f.store.appendEntries([
      entry(0, { message: 'é'.repeat(MONITOR_LOG_MESSAGE_BYTES), detail: '#0 {main}', groupKey: KEY }),
    ]);
    expect(Buffer.byteLength(stored!.message)).toBeLessThanOrEqual(MONITOR_LOG_MESSAGE_BYTES);
    expect(stored).toMatchObject({
      id: '1',
      at: new Date(T0).toISOString(),
      groupId: monitorGroupId(SERVER_ID, KEY),
    });
    expect(f.store.logBytes()).toBe(Buffer.byteLength(stored!.message) + '#0 {main}'.length);
  });

  it('searches newest first in pages, by text as one literal phrase', () => {
    f.store.appendEntries([0, 1, 2, 3].map((minute) => entry(minute)));
    f.store.appendEntries([entry(4, { message: 'Connection refused "upstream" OR NEAR(x)' })]);
    const first = f.store.search({}, 2);
    expect(first.more).toBe(true);
    expect(first.entries.map((e) => e.message)).toEqual([
      'Connection refused "upstream" OR NEAR(x)',
      'SQLSTATE[23000] duplicate entry 3',
    ]);
    const last = first.entries.at(-1)!;
    const next = f.store.search({}, 10, { at: Date.parse(last.at), id: Number(last.id) });
    expect(next.entries.map((e) => e.message.at(-1))).toEqual(['2', '1', '0']);
    // FTS5 syntax in the text is matched literally, case-insensitively.
    expect(f.store.search({ text: '"upstream" or near' }, 10).entries).toHaveLength(1);
    expect(f.store.search({ text: 'sqlstate[23000]' }, 10).entries).toHaveLength(4);
    // Under three characters: a plain substring scan.
    expect(f.store.search({ text: ' 3' }, 10).entries.map((e) => e.message.at(-1))).toEqual(['3']);
  });

  it('filters by source, level, time and group', () => {
    f.store.appendEntries([
      entry(0, { sourceId: 'nginx-error', level: 3 }),
      entry(1, { level: 5, groupKey: KEY }),
      entry(2, { level: 1 }),
    ]);
    const messages = (filter: Parameters<typeof f.store.search>[0]) =>
      f.store.search(filter, 10).entries.map((e) => e.message.at(-1));
    expect(messages({ sourceIds: ['nginx-error'] })).toEqual(['0']);
    expect(messages({ sourceIds: [] })).toEqual([]);
    expect(messages({ minLevel: 4 })).toEqual(['1']);
    expect(
      messages({ from: new Date(T0 + 60_000).toISOString(), to: new Date(T0 + 120_000).toISOString() }),
    ).toEqual(['1']);
    expect(messages({ groupId: monitorGroupId(SERVER_ID, KEY) })).toEqual(['1']);
    // A group of another Server, or no group id at all, finds nothing.
    expect(messages({ groupId: monitorGroupId('other', KEY) })).toEqual([]);
    expect(() => f.store.search({ from: 'yesterday' }, 10)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'invalidRange' } }),
    );
  });

  it('removes the oldest lines past their age or the size limit, a batch at a time', () => {
    f.store.appendEntries([0, 1, 2, 3, 4].map((minute) => entry(minute, { message: 'x'.repeat(100) })));
    expect(f.store.logBytes()).toBe(500);
    // Older than minute 2: two go, in batches of one.
    expect(f.store.sweepLogs(T0 + 2 * 60_000, 1_000_000, 1)).toBe(true);
    expect(f.store.sweepLogs(T0 + 2 * 60_000, 1_000_000, 1)).toBe(true);
    expect(f.store.sweepLogs(T0 + 2 * 60_000, 1_000_000, 10)).toBe(false);
    expect(f.store.logBytes()).toBe(300);
    // Over 150 bytes: the oldest go until the rest fit.
    expect(f.store.sweepLogs(0, 150, 10)).toBe(false);
    expect(f.store.logBytes()).toBe(100);
    expect(f.store.search({}, 10).entries).toHaveLength(1);
    // The search index forgot them too.
    expect(f.store.search({ text: 'xxx' }, 10).entries).toHaveLength(1);
  });
});
