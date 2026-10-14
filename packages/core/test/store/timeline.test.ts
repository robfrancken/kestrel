import type { TimelineEvent } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { ProjectRecordData } from '../../src/store/types';
import { STORES, useStore } from './fixtures';

// Suite principles §6: the Project timeline's rows, in both stores.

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

let ids = 0;
const event = (projectId: string, extra: Partial<TimelineEvent> = {}): TimelineEvent => ({
  id: `ev-${++ids}`,
  projectId,
  environmentKey: 'production',
  applet: 'database',
  kind: 'structureChange',
  outcome: 'ok',
  summary: 'Changed users (2 statements)',
  targetRef: 'conn-1',
  actor: { kind: 'user' },
  rung: null,
  rungSource: null,
  at: '2026-10-02T10:00:00.000Z',
  link: null,
  data: { statements: 2 },
  ...extra,
});

describe.each(STORES)('%s store: timeline', (_name, make) => {
  const f = useStore(make);
  const project = (rootPath = '/shop') => f.store.projects.insert({ rootPath, data }).id;

  it('appends and pages newest first, with the seq to continue from', () => {
    const shop = project();
    const first = event(shop, { summary: 'first' });
    const second = event(shop, { summary: 'second', rung: 'typed', rungSource: 'team', link: 'x://a/b' });
    const third = event(shop, { summary: 'third', actor: { kind: 'agent', name: 'mcp' } });
    for (const e of [first, second, third]) f.store.timeline.append(e);

    const page = f.store.timeline.page(shop, {}, null, 2);
    expect(page.events).toEqual([third, second]);
    expect(page.lastSeq).not.toBeNull();
    const rest = f.store.timeline.page(shop, {}, page.lastSeq, 2);
    expect(rest).toEqual({ events: [first], lastSeq: null });
  });

  it('keeps a page stable while new events append', () => {
    const shop = project();
    for (let i = 0; i < 4; i++) f.store.timeline.append(event(shop, { summary: `e${i}` }));
    const page = f.store.timeline.page(shop, {}, null, 2);
    f.store.timeline.append(event(shop, { summary: 'newer' }));
    const next = f.store.timeline.page(shop, {}, page.lastSeq, 2);
    expect(next.events.map((e) => e.summary)).toEqual(['e1', 'e0']);
  });

  it('filters by environment, applet, actor and kind', () => {
    const shop = project();
    f.store.timeline.append(event(shop, { summary: 'a', environmentKey: 'staging' }));
    f.store.timeline.append(event(shop, { summary: 'b', applet: 'code', kind: 'codeRun' }));
    f.store.timeline.append(event(shop, { summary: 'c', actor: { kind: 'agent', name: 'mcp' } }));
    f.store.timeline.append(event(shop, { summary: 'd', kind: 'approval', outcome: 'approved' }));
    const summaries = (filter: Parameters<typeof f.store.timeline.all>[1]) =>
      f.store.timeline.all(shop, filter).map((e) => e.summary);
    expect(summaries({})).toEqual(['d', 'c', 'b', 'a']);
    expect(summaries({ environmentKey: 'staging' })).toEqual(['a']);
    expect(summaries({ applet: 'code' })).toEqual(['b']);
    expect(summaries({ actor: 'agent' })).toEqual(['c']);
    expect(summaries({ actor: 'user' })).toEqual(['d', 'b', 'a']);
    expect(summaries({ kind: 'approval' })).toEqual(['d']);
    expect(f.store.timeline.page(shop, { kind: 'codeRun' }, null, 10).events.map((e) => e.summary)).toEqual([
      'b',
    ]);
  });

  it("keeps each Project's events apart and lists the Projects that have some", () => {
    const shop = project('/shop');
    const blog = project('/blog');
    project('/empty');
    f.store.timeline.append(event(shop, { summary: 'shop' }));
    f.store.timeline.append(event(blog, { summary: 'blog' }));
    expect(f.store.timeline.all(shop, {}).map((e) => e.summary)).toEqual(['shop']);
    expect(f.store.timeline.projectsWithEvents().sort()).toEqual([shop, blog].sort());
  });

  it('prunes one Project by age and by count, leaving other Projects alone', () => {
    const shop = project('/shop');
    const blog = project('/blog');
    f.store.timeline.append(event(shop, { summary: 'old', at: '2026-06-01T00:00:00.000Z' }));
    for (let i = 0; i < 4; i++)
      f.store.timeline.append(event(shop, { summary: `new${i}`, at: '2026-10-01T00:00:00.000Z' }));
    f.store.timeline.append(event(blog, { summary: 'blog old', at: '2026-01-01T00:00:00.000Z' }));

    const removed = f.store.timeline.prune(
      shop,
      { days: 90, maxEntries: 3 },
      new Date('2026-10-02T00:00:00.000Z'),
    );
    expect(removed).toBe(2);
    expect(f.store.timeline.all(shop, {}).map((e) => e.summary)).toEqual(['new3', 'new2', 'new1']);
    expect(f.store.timeline.all(blog, {}).map((e) => e.summary)).toEqual(['blog old']);
  });

  it('removing a Project removes its events', () => {
    const shop = project();
    f.store.timeline.append(event(shop));
    f.store.projects.remove(shop);
    expect(f.store.timeline.all(shop, {})).toEqual([]);
    expect(f.store.timeline.projectsWithEvents()).toEqual([]);
  });

  it('returns copies', () => {
    const shop = project();
    f.store.timeline.append(event(shop));
    const [stored] = f.store.timeline.all(shop, {});
    if (stored) stored.data['statements'] = 99;
    expect(f.store.timeline.all(shop, {})[0]?.data).toEqual({ statements: 2 });
  });
});
