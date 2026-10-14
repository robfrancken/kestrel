import { describe, expect, it } from 'vitest';

import { appendTimeline } from '../src/runtime/timeline';
import { PROJECT_IDS } from '../src/testing';
import { memoryStorage, record, setup } from './helpers';

// timeline.* in the mock core (suite principles §6): the twin of the core's timeline service.

const BLOG = '/Users/dev/Code/blog';

const input = (projectId: string, extra: Partial<Parameters<typeof appendTimeline>[1]> = {}) => ({
  projectId,
  environmentKey: 'production',
  applet: 'database',
  kind: 'structureChange' as const,
  outcome: 'ok' as const,
  summary: 'Changed users (2 statements)',
  targetRef: null,
  rung: null,
  rungSource: null,
  link: null,
  data: {},
  ...extra,
});

describe('timeline.*', () => {
  it("the projects scenario seeds shop's timeline, newest first", async () => {
    const { core, close } = setup({ scenario: 'projects' });
    const page = await core.timeline.list({ projectId: PROJECT_IDS.shop });
    expect(page.events.length).toBeGreaterThanOrEqual(3);
    const times = page.events.map((e) => e.at);
    expect([...times].sort().reverse()).toEqual(times);
    expect(page.events.some((e) => e.link !== null)).toBe(true);
    expect(page.events.some((e) => e.kind === 'approval')).toBe(true);
    close();
  });

  it('appends, broadcasts, filters and pages through a stable cursor', async () => {
    const { mock, core, close } = setup();
    const project = await core.projects.create({ rootPath: BLOG });
    const seen = record(core, ['timeline.appended']);
    const appended = [0, 1, 2, 3, 4].map((i) =>
      appendTimeline(
        mock.state,
        input(project.id, { summary: `e${i}`, environmentKey: i === 0 ? 'local' : 'production' }),
      ),
    );
    await Promise.resolve();
    expect(seen.map((e) => e.payload.event)).toEqual(appended);
    const first = await core.timeline.list({ projectId: project.id, limit: 2 });
    expect(first.events.map((e) => e.summary)).toEqual(['e4', 'e3']);
    appendTimeline(mock.state, input(project.id, { summary: 'newer' }));
    const second = await core.timeline.list({ projectId: project.id, limit: 2, cursor: first.nextCursor });
    expect(second.events.map((e) => e.summary)).toEqual(['e2', 'e1']);
    const local = await core.timeline.list({ projectId: project.id, filter: { environmentKey: 'local' } });
    expect(local).toEqual({ events: [expect.objectContaining({ summary: 'e0' })], nextCursor: null });
    close();
  });

  it('rejects what the core rejects', async () => {
    const { mock, core, close } = setup();
    const project = await core.projects.create({ rootPath: BLOG });
    expect(() =>
      appendTimeline(mock.state, input(project.id, { data: { auth: { Password: 'x' } } })),
    ).toThrow(/data\.auth\.Password/);
    expect(() =>
      appendTimeline(mock.state, input(project.id, { data: { auth: { Password: 'x' } } })),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => appendTimeline(mock.state, input('nope'))).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    await expect(core.timeline.list({ projectId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.timeline.list({ projectId: project.id, cursor: '%%%' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    close();
  });

  it('applies timeline.retention per Project', async () => {
    const { mock, core, close } = setup({ now: () => new Date('2026-10-02T10:00:00.000Z') });
    const project = await core.projects.create({ rootPath: BLOG });
    await core.settings.set({ key: 'timeline.retention', value: { days: 30, maxEntries: 100 } });
    appendTimeline(mock.state, input(project.id, { summary: 'old', at: '2026-08-01T00:00:00.000Z' }));
    for (let i = 0; i < 100; i++) appendTimeline(mock.state, input(project.id, { summary: `n${i}` }));
    const { events } = await core.timeline.list({ projectId: project.id, limit: 500 });
    expect(events).toHaveLength(100);
    expect(events.some((e) => e.summary === 'old')).toBe(false);
    close();
  });

  it("exports the filtered events as JSON into the mock's files, and drops a removed Project's", async () => {
    const { mock, core, close } = setup();
    const project = await core.projects.create({ rootPath: BLOG });
    appendTimeline(mock.state, input(project.id, { summary: 'a', environmentKey: 'local' }));
    appendTimeline(mock.state, input(project.id, { summary: 'b' }));
    expect(
      await core.timeline.export({
        projectId: project.id,
        format: 'json',
        filePath: '/tmp/t.json',
        filter: { environmentKey: 'local' },
      }),
    ).toEqual({ count: 1 });
    expect(JSON.parse(mock.state.files.get('/tmp/t.json') ?? '')).toMatchObject([{ summary: 'a' }]);
    expect(
      await core.timeline.export({ projectId: project.id, format: 'markdown', filePath: '/tmp/t.md' }),
    ).toEqual({
      count: 2,
    });
    expect(mock.state.files.get('/tmp/t.md')?.split('\n')[0]).toBe(
      '| Time | Environment | Applet | Kind | Outcome | Rung | Actor | Summary |',
    );
    await core.projects.remove({ projectId: project.id });
    const again = await core.projects.create({ rootPath: BLOG });
    expect((await core.timeline.list({ projectId: again.id })).events).toEqual([]);
    await expect(core.timeline.list({ projectId: project.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    close();
  });

  it('keeps the timeline across a reload', async () => {
    const storage = memoryStorage();
    const first = setup({ scenario: 'projects', storage });
    appendTimeline(first.mock.state, input(PROJECT_IDS.shop, { summary: 'kept' }));
    first.close();
    const second = setup({ scenario: 'projects', storage });
    const { events } = await second.core.timeline.list({ projectId: PROJECT_IDS.shop });
    expect(events[0]?.summary).toBe('kept');
    second.close();
  });
});

describe('app.openInEditor', () => {
  it('answers UNSUPPORTED without an editor command, and records the call with one', async () => {
    const { mock, core, close } = setup({ scenario: 'projects' });
    await expect(core.app.openInEditor({ path: '/Users/dev/Code/shop/app/User.php' })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    await core.settings.set({ key: 'shell.editorCommand', value: 'code -g {path}:{line}' });
    await core.app.openInEditor({ path: 'app/User.php', line: 3, projectId: PROJECT_IDS.shop });
    expect(mock.state.editorCalls).toEqual([
      { path: '/Users/dev/Code/shop/app/User.php', line: 3, column: 1 },
    ]);
    await expect(
      core.app.openInEditor({ path: '../../etc/passwd', projectId: PROJECT_IDS.shop }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(core.app.openInEditor({ path: 'app/User.php' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    close();
  });
});
