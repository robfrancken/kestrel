import { brand } from '@suite/brand';
import { TIMELINE_KINDS, type TimelineEvent } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '../locales/en.json';

import {
  byTestId,
  click,
  mountProjects,
  openMenu,
  PROJECT_IDS,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Suite principles §6 and F4 task 10: the Timeline tab of the Project overview, opened by shell.openTimeline. Entries
// come newest first from the mock's seeded timeline for shop (four events: a staging structure change, then three
// production approvals), page by cursor, update live and export through the core.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const SEEDED = ['tl_seed_12', 'tl_seed_40', 'tl_seed_95', 'tl_seed_180'];

const entryIds = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="projects.timeline.entry."]')]
    .map((el) => el.dataset['testid'] ?? '')
    .filter((id) => /^projects\.timeline\.entry\.[^.]+$/.test(id))
    .map((id) => id.slice('projects.timeline.entry.'.length));

/** Appends to the mock's timeline the way the core does, broadcast included. */
function append(target: TestApp, fields: Partial<TimelineEvent>): TimelineEvent {
  const state = target.mock.state;
  const event: TimelineEvent = {
    id: `tl_test_${state.timelineSeq + 1}`,
    projectId: PROJECT_IDS.shop,
    environmentKey: 'production',
    applet: 'database',
    kind: 'structureChange',
    outcome: 'ok',
    summary: 'Changed users (1 statement)',
    targetRef: null,
    actor: { kind: 'user' },
    rung: null,
    rungSource: null,
    at: new Date().toISOString(),
    link: null,
    data: {},
    ...fields,
  };
  state.timeline.push({ seq: ++state.timelineSeq, event });
  state.events.broadcast('timeline.appended', { event });
  return event;
}

async function openTimeline(target: TestApp, args?: unknown): Promise<void> {
  await target.shell.commands.execute('shell.openTimeline', args);
  await waitFor('projects.timeline');
  await until(() => byTestId('projects.timeline.loading') === null);
}

// The guide check of 2026-11-19: the Kind filter showed raw keys for two kinds with no label. Every kind the contract
// lists has one.
describe("the timeline's kinds", () => {
  it('each have a label', () => {
    const labels: Record<string, string> = en.projects.timeline.kind;
    expect(TIMELINE_KINDS.filter((kind) => !labels[kind])).toEqual([]);
  });
});

describe('the Timeline tab', () => {
  it("opens on the envelope's Project with its filter, newest first, with rung sources", async () => {
    app = await mountProjects();
    await openTimeline(app, { projectId: PROJECT_IDS.shop, payload: { filter: { kind: 'approval' } } });
    expect(entryIds()).toEqual(['tl_seed_12', 'tl_seed_40', 'tl_seed_95']);
    const blocked = byTestId('projects.timeline.entry.tl_seed_12')?.textContent ?? '';
    expect(blocked).toContain('Deploy main to production');
    expect(blocked).toContain('team');
    expect((byTestId('projects.timeline.filter.kind') as HTMLSelectElement).value).toBe('approval');
  });

  it("filters by the link's environment, and opens the active Project without arguments", async () => {
    app = await mountProjects();
    await openTimeline(app, { projectId: PROJECT_IDS.shop, environmentKey: 'staging', payload: {} });
    expect(entryIds()).toEqual(['tl_seed_180']);
    await app.shell.commands.execute('projects.switch', { projectId: PROJECT_IDS.shop });
    await openTimeline(app);
    await until(() => entryIds().length === 4);
    expect(entryIds()).toEqual(SEEDED);
  });

  // UI design pass v2, board ProjTimeline: the environment filter is a segmented control.
  it('filters by environment from its segments', async () => {
    app = await mountProjects();
    await openTimeline(app, { projectId: PROJECT_IDS.shop, payload: {} });
    await click('projects.timeline.filter.env.staging');
    expect(byTestId('projects.timeline.filter.environment')?.getAttribute('data-value')).toBe('staging');
    await until(() => entryIds().length === 1);
    expect(entryIds()).toEqual(['tl_seed_180']);
  });

  it('tells entries the filters hide apart from none yet, and Clear filters shows them again', async () => {
    app = await mountProjects();
    await openTimeline(app, { projectId: PROJECT_IDS.shop, payload: { filter: { kind: 'rollback' } } });
    expect(byTestId('projects.timeline.noMatch')?.textContent).toContain('No entry matches these filters.');
    expect(byTestId('projects.timeline.empty')).toBeNull();
    byTestId('projects.timeline.clearFilters')?.click();
    await until(() => entryIds().length === SEEDED.length);
    expect(byTestId('projects.timeline.noMatch')).toBeNull();
  });

  it('loads more by cursor, and shows new entries as they arrive', async () => {
    app = await mountProjects();
    for (let i = 0; i < 60; i++) append(app, { summary: `older ${i}`, at: '2026-01-01T00:00:00.000Z' });
    await openTimeline(app, { projectId: PROJECT_IDS.shop, payload: {} });
    expect(entryIds()).toHaveLength(50);
    byTestId('projects.timeline.more')?.click();
    await until(() => entryIds().length === 64);
    expect(byTestId('projects.timeline.more')).toBeNull();
    const fresh = append(app, { summary: 'just now' });
    await until(() => entryIds()[0] === fresh.id);
    // Another Project's entry doesn't show here.
    append(app, { projectId: PROJECT_IDS.broken, summary: 'elsewhere' });
    await settle(20);
    expect(entryIds()[0]).toBe(fresh.id);
  });

  it("opens an entry's link as an in-app link", async () => {
    app = await mountProjects();
    const { links } = app.shell.featureContext;
    const open = vi.spyOn(links, 'open').mockResolvedValue(undefined);
    await openTimeline(app, { projectId: PROJECT_IDS.shop, payload: {} });
    byTestId('projects.timeline.entry.tl_seed_40.open')?.click();
    await settle();
    expect(open).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^${brand.executableName}://shell/openTimeline`)),
      {
        external: false,
      },
    );
    expect(byTestId('projects.timeline.entry.tl_seed_95.open')).toBeNull();
  });

  it('exports what it shows to the file the user picks', async () => {
    app = await mountProjects();
    const asked: unknown[] = [];
    app.shell.platform.saveFile = (opts) => {
      asked.push(opts);
      return Promise.resolve('/tmp/shop-timeline.md');
    };
    await openTimeline(app, { projectId: PROJECT_IDS.shop, payload: { filter: { kind: 'approval' } } });
    byTestId('projects.timeline.export')?.click();
    await until(() => app?.mock.state.files.has('/tmp/shop-timeline.md') === true);
    const text = app.mock.state.files.get('/tmp/shop-timeline.md') ?? '';
    expect(text.trimEnd().split('\n')).toHaveLength(5);
    expect(text).not.toContain('Changed orders');
    expect(asked).toEqual([expect.objectContaining({ grant: true })]);
  });
});

describe("environment hand-offs in the Project page's ··· menu", () => {
  it('offer the timeline and Copy link for the environment', async () => {
    app = await mountProjects();
    await app.shell.commands.execute('projects.switch', { projectId: PROJECT_IDS.shop });
    await app.shell.commands.execute('projects.showOverview');
    const { clipboard } = app.shell.platform;
    const write = vi.spyOn(clipboard, 'writeText').mockResolvedValue(undefined);
    await openMenu('projects.overview.environment.production.more');
    (await waitFor('projects.overview.copyLink.shell.openTimeline.production')).click();
    await until(() => write.mock.calls.length > 0);
    expect(write).toHaveBeenCalledWith(
      `${brand.executableName}://shell/openTimeline?project=shop&env=production`,
    );
    await openMenu('projects.overview.environment.production.more');
    (await waitFor('projects.overview.envHandoff.shell.openTimeline.production')).click();
    await waitFor('projects.timeline');
    await until(() => entryIds().length === 3);
    expect(entryIds()).toEqual(['tl_seed_12', 'tl_seed_40', 'tl_seed_95']);
  });
});
