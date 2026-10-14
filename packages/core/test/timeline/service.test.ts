import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { TimelineEvent } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { silentLogger } from '../../src/server/logger';
import { createMemoryStore } from '../../src/store/memory';
import type { AppStore, ProjectRecordData } from '../../src/store/types';
import { createTimelineService, type TimelineService } from '../../src/timeline/service';
import { recordingEvents } from '../runtime/fakes';

// The Project timeline service (suite principles §6): validation, paging by cursor, retention and export.

const data: ProjectRecordData = {
  name: 'shop',
  color: null,
  environments: [{ key: 'production', name: 'Production', tag: 'production' }],
  detected: {
    laravel: false,
    phpConstraint: null,
    nodeEngines: null,
    gitRemote: null,
    defaultBranch: null,
    envDatabase: null,
  },
  lastGoodFile: null,
};

type Input = Parameters<TimelineService['append']>[0];

let store: AppStore;
let events: ReturnType<typeof recordingEvents>;
let clock: { now: Date };
let service: TimelineService;
let dir: string;

beforeEach(() => {
  store = createMemoryStore();
  events = recordingEvents();
  clock = { now: new Date('2026-10-02T10:00:00.000Z') };
  service = createTimelineService({ store, events, logger: silentLogger, now: () => clock.now });
  dir = mkdtempSync(path.join(tmpdir(), 'suite-timeline-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const project = (rootPath = '/shop', name = 'shop') =>
  store.projects.insert({ rootPath, data: { ...data, name } }).id;

const input = (projectId: string, extra: Partial<Input> = {}): Input => ({
  projectId,
  environmentKey: 'production',
  applet: 'database',
  kind: 'structureChange',
  outcome: 'ok',
  summary: 'Changed users (2 statements)',
  targetRef: 'conn-1',
  rung: null,
  rungSource: null,
  link: null,
  data: { statements: 2 },
  ...extra,
});

describe('append', () => {
  it('stores the event with an id, the time and the user as actor, and broadcasts it', () => {
    const shop = project();
    const event = service.append(input(shop));
    expect(event).toMatchObject({ projectId: shop, at: '2026-10-02T10:00:00.000Z', actor: { kind: 'user' } });
    expect(event.id).not.toBe('');
    expect(service.list(shop, {}, null, 10).events).toEqual([event]);
    expect(events.of('timeline.appended').map((e) => e.payload)).toEqual([{ event }]);
  });

  it('keeps a given time and agent actor', () => {
    const shop = project();
    const event = service.append(
      input(shop, { at: '2026-10-01T09:00:00Z', actor: { kind: 'agent', name: 'mcp' } }),
    );
    expect(event).toMatchObject({ at: '2026-10-01T09:00:00.000Z', actor: { kind: 'agent', name: 'mcp' } });
  });

  it('rejects secret-looking data keys with INVALID_INPUT naming the path, and stores nothing', () => {
    const shop = project();
    let caught: unknown;
    try {
      service.append(input(shop, { data: { auth: { Password: 'x' } } }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'INVALID_INPUT' });
    expect((caught as Error).message).toContain('data.auth.Password');
    expect((caught as Error).message).not.toContain("'x'");
    expect(service.list(shop, {}, null, 10).events).toEqual([]);
    expect(events.of('timeline.appended')).toEqual([]);
  });

  it('rejects a multi-line summary and a bad time', () => {
    const shop = project();
    expect(() => service.append(input(shop, { summary: 'a\nb' }))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => service.append(input(shop, { at: 'yesterday' }))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('rejects an unknown Project with NOT_FOUND', () => {
    expect(() => service.append(input('nope'))).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('prunes the Project every 100 appends', () => {
    const shop = project();
    store.settings.set('timeline.retention', { days: 90, maxEntries: 100 });
    service.append(input(shop, { summary: 'old', at: '2026-01-01T00:00:00.000Z' }));
    for (let i = 0; i < 98; i++) service.append(input(shop, { summary: `new${i}` }));
    expect(service.list(shop, {}, null, 500).events).toHaveLength(99);
    service.append(input(shop, { summary: 'hundredth' }));
    const left = service.list(shop, {}, null, 500).events;
    expect(left).toHaveLength(99);
    expect(left.some((e) => e.summary === 'old')).toBe(false);
  });
});

describe('list', () => {
  it('pages newest first through an opaque cursor that stays stable while events append', () => {
    const shop = project();
    for (let i = 0; i < 5; i++) service.append(input(shop, { summary: `e${i}` }));
    const first = service.list(shop, {}, null, 2);
    expect(first.events.map((e) => e.summary)).toEqual(['e4', 'e3']);
    expect(first.nextCursor).toEqual(expect.any(String));
    service.append(input(shop, { summary: 'newer' }));
    const second = service.list(shop, {}, first.nextCursor, 2);
    expect(second.events.map((e) => e.summary)).toEqual(['e2', 'e1']);
    const last = service.list(shop, {}, second.nextCursor, 2);
    expect(last).toEqual({ events: [expect.objectContaining({ summary: 'e0' })], nextCursor: null });
  });

  it('is empty for a new Project, NOT_FOUND for an unknown one, INVALID_INPUT for a malformed cursor', () => {
    const shop = project();
    expect(service.list(shop, {}, null, 10)).toEqual({ events: [], nextCursor: null });
    expect(() => service.list('nope', {}, null, 10)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    for (const cursor of ['%%%', '', 'bm90LWEtbnVtYmVy'])
      expect(() => service.list(shop, {}, cursor, 10)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });
});

describe('pruneAll', () => {
  it('applies timeline.retention to every Project, each on its own', () => {
    const shop = project('/shop', 'shop');
    const blog = project('/blog', 'blog');
    store.settings.set('timeline.retention', { days: 30, maxEntries: 100 });
    service.append(input(shop, { summary: 'shop old', at: '2026-08-01T00:00:00.000Z' }));
    service.append(input(shop, { summary: 'shop new' }));
    for (let i = 0; i < 101; i++) service.append(input(blog, { summary: `blog${i}` }));
    service.pruneAll();
    expect(service.list(shop, {}, null, 500).events.map((e) => e.summary)).toEqual(['shop new']);
    const blogLeft = service.list(blog, {}, null, 500).events;
    expect(blogLeft).toHaveLength(100);
    expect(blogLeft[0]?.summary).toBe('blog100');
  });
});

describe('export', () => {
  const seed = (shop: string): TimelineEvent[] => [
    service.append(input(shop, { summary: 'ok | piped', environmentKey: 'staging' })),
    service.append(
      input(shop, {
        kind: 'approval',
        outcome: 'blocked',
        summary: 'UPDATE orders',
        rung: 'typed',
        rungSource: 'team',
        actor: { kind: 'agent', name: 'mcp' },
        targetRef: 'apr_1',
      }),
    ),
  ];

  it('writes exactly the filtered events as a JSON array', async () => {
    const shop = project();
    const [staging, approval] = seed(shop);
    const file = path.join(dir, 'all.json');
    expect(await service.export(shop, 'json', file, {})).toEqual({ count: 2 });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([approval, staging]);
    const filtered = path.join(dir, 'staging.json');
    expect(await service.export(shop, 'json', filtered, { environmentKey: 'staging' })).toEqual({ count: 1 });
    expect(JSON.parse(readFileSync(filtered, 'utf8'))).toEqual([staging]);
  });

  it('writes [] for an empty timeline', async () => {
    const shop = project();
    const file = path.join(dir, 'empty.json');
    expect(await service.export(shop, 'json', file, {})).toEqual({ count: 0 });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([]);
  });

  it('writes Markdown as one table with escaped cells', async () => {
    const shop = project();
    seed(shop);
    const file = path.join(dir, 'timeline.md');
    expect(await service.export(shop, 'markdown', file, {})).toEqual({ count: 2 });
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('| Time | Environment | Applet | Kind | Outcome | Rung | Actor | Summary |');
    expect(lines[1]).toMatch(/^\|( --- \|)+$/);
    expect(lines[2]).toBe(
      '| 2026-10-02T10:00:00.000Z | production | database | approval | blocked | typed (team) | agent: mcp | UPDATE orders |',
    );
    expect(lines[3]).toBe(
      '| 2026-10-02T10:00:00.000Z | staging | database | structureChange | ok |  | user | ok \\| piped |',
    );
  });

  it('rejects an unknown Project and a relative path', async () => {
    const shop = project();
    await expect(service.export('nope', 'json', path.join(dir, 'x.json'), {})).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(service.export(shop, 'json', 'relative.json', {})).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
