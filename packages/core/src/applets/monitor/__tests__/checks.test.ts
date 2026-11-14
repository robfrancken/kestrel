import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { defaultSettings, type Settings } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LogPipeline, ParsedEntry } from '#core/logs';
import { defaultMonitorPrefs } from '#core/store/monitor-prefs';
import { runChecks, type CheckDeps, type ServerRuntime } from '../checks';
import { openMonitorStore } from '../store';
import { discovery, fakeRemote, fakeSession, type FakeRemote } from './fakes';

// Monitor applet design §4.4–§4.5: what one Server's checks write and report. Access lines feed the request metrics
// whatever is stored (D5); logins from a new address are found once a baseline exists, never for the core's own.

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const SERVER_ID = '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e6f';

/** One entry per line: `<status> <seconds>` is an access line, `login <user> <address>` an accepted login. */
const pipeline: LogPipeline = {
  parse: (_kind, text) => ({
    entries: text
      .split('\n')
      .filter((line) => line !== '')
      .map((line): ParsedEntry => {
        const [first = '', second = '', third = ''] = line.split(' ');
        const base = {
          at: new Date(T0).toISOString(),
          approx: false,
          detail: null,
          unit: null,
          message: line,
        };
        if (first === 'login')
          return {
            ...base,
            level: 1,
            ssh: { outcome: 'accepted', user: second, address: third, method: 'publickey' },
          };
        const status = Number(first);
        const access = {
          address: '203.0.113.9',
          method: 'GET',
          path: '/',
          status,
          bytes: null,
          referer: null,
          agent: null,
        };
        return { ...base, level: status >= 500 ? 4 : 1, access: { ...access, seconds: Number(second) } };
      }),
    carry: null,
  }),
  redact: (entry) => entry,
  fingerprint: (entry) => ({ key: 'f'.repeat(32), title: entry.message, culprit: null, release: null }),
};

describe('monitor checks', () => {
  let dataDir: string;
  let rt: ServerRuntime;
  let remote: FakeRemote;
  let deps: CheckDeps;
  let settings: Settings;
  let now: number;

  beforeEach(() => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'suite-monitor-checks-'));
    remote = fakeRemote();
    remote.next.discovery = discovery({
      sources: [
        {
          id: 'nginx-access',
          kind: 'nginxAccess',
          origin: 'file',
          label: 'nginx access',
          locator: '/var/log/nginx/access.log',
          root: false,
          available: true,
          reason: null,
          maskedBy: 'shape',
          appRoot: null,
        },
      ],
    });
    now = T0;
    settings = defaultSettings();
    rt = {
      serverId: SERVER_ID,
      name: 'web-1',
      store: openMonitorStore(dataDir, SERVER_ID),
      access: null,
      counters: null,
      carries: new Map(),
      appRoots: new Map(),
      knownUnits: new Set(),
      memoryLow: 0,
      sessionOpens: [],
    };
    deps = {
      remote,
      pipeline,
      readEol: () => Promise.resolve({ os: null, installed: [] }),
      readHardening: () => Promise.reject(new Error('not read in these checks')),
      hardeningContext: () => Promise.resolve({ environment: 'production', expectedPorts: [] }),
      logger: { warn: () => undefined },
      now: () => now,
      yieldTo: () => Promise.resolve(),
      apps: () => Promise.resolve([]),
      siteChecks: () => Promise.resolve([]),
    };
  });
  afterEach(() => {
    rt.store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const run = (kinds: ('access' | 'discovery' | 'cycle')[]) =>
    runChecks(
      rt,
      {
        kinds,
        session: fakeSession(),
        prefs: defaultMonitorPrefs(),
        settings,
        shown: false,
        signal: new AbortController().signal,
      },
      deps,
    );
  const chunk = (text: string) => {
    remote.next.cycle.chunks = [
      { sourceId: 'nginx-access', text, cursor: { offset: text.length }, skippedBytes: 0, backfill: false },
    ];
  };

  it('stores only 5xx access lines by default, and every line counts in the request metrics', async () => {
    await run(['access', 'discovery']);
    chunk('200 0.1\n404 0.2\n500 0.3\n503 0.9\n');
    const facts = await run(['cycle']);
    expect(facts.entries.map((e) => e.message)).toEqual(['500 0.3', '503 0.9']);
    const series = rt.store.series(
      {
        metrics: ['http.requests', 'http.4xx', 'http.5xx', 'http.p95'],
        from: T0 / 1000 - 60,
        to: T0 / 1000 + 60,
        maxPoints: 10,
      },
      T0 / 1000,
    );
    expect(Object.fromEntries(series.series.map((s) => [s.metric, s.points[0]?.avg]))).toEqual({
      'http.requests': 4,
      'http.4xx': 1,
      'http.5xx': 2,
      'http.p95': 0.9,
    });
    // Both 5xx lines are one group.
    expect(rt.store.errorGroups({ sort: 'count', limit: 10 }, now).groups[0]?.count).toBe(2);
  });

  it('asks the cycle to read the Server’s pinned units in detail', async () => {
    const cycle = vi.spyOn(remote, 'cycle');
    await run(['access', 'discovery']);
    await runChecks(
      rt,
      {
        kinds: ['cycle'],
        session: fakeSession(),
        prefs: { ...defaultMonitorPrefs(), pinnedUnits: ['docker.socket'] },
        settings,
        shown: false,
        signal: new AbortController().signal,
      },
      deps,
    );
    expect(cycle.mock.calls.at(-1)?.[0].pinned).toEqual(['docker.socket']);
  });

  it('stops reading a source the cycle couldn’t read, its cursor kept, until discovery lists it again', async () => {
    await run(['access', 'discovery']);
    chunk('500 0.1\n');
    await run(['cycle']);
    remote.next.cycle.unavailable = [{ sourceId: 'nginx-access', reason: 'unsafeLogPath' }];
    await run(['cycle']);
    expect(rt.store.sources().find((s) => s.id === 'nginx-access')).toMatchObject({
      available: false,
      reason: 'unsafeLogPath',
      cursor: { offset: 8 },
    });
    remote.next.cycle.unavailable = [];
    await run(['discovery']);
    expect(rt.store.sources().find((s) => s.id === 'nginx-access')).toMatchObject({
      available: true,
      reason: null,
    });
  });

  it('stores every access line with accessLines all', async () => {
    settings = { ...settings, 'monitor.logs.accessLines': 'all' };
    await run(['access', 'discovery']);
    chunk('200 0.1\n404 0.2\n');
    expect((await run(['cycle'])).entries).toHaveLength(2);
  });

  it('finds logins from a new address once a baseline exists, never the core’s own', async () => {
    await run(['access', 'discovery']);
    chunk('login deploy 203.0.113.1\n');
    expect((await run(['cycle'])).newLogins).toEqual([]);
    chunk('login deploy 203.0.113.1\nlogin deploy 198.51.100.7\n');
    expect((await run(['cycle'])).newLogins).toEqual([{ user: 'deploy', address: '198.51.100.7' }]);
    // The core opened a session just then: its own login, from a new address, doesn't count.
    rt.sessionOpens = [T0 + 2000];
    chunk('login deploy 192.0.2.44\n');
    expect((await run(['cycle'])).newLogins).toEqual([]);
  });

  it('keeps each source’s cursor and the health facts', async () => {
    await run(['access', 'discovery']);
    chunk('200 0.1\n');
    const facts = await run(['cycle']);
    expect(rt.store.sources()[0]?.cursor).toEqual({ offset: 8 });
    expect(facts.sample?.map((v) => v.metric)).toContain('mem.used');
    expect(rt.store.fact('health')?.value).toMatchObject({ kernel: '6.8.0-48-generic', facts: { cores: 2 } });
  });
});
