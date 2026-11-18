import type { TimelineEvent, TimelineFilter } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';

import type { CoreClient } from '#app/shell/types';
import { useActivityStore } from '../stores/activity';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import {
  byTestId,
  mountProjects,
  PROJECT_IDS,
  projectsPage,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Home's Project (UI design pass §3, board Home), from the mock's `projects` scenario: shop (Local, Staging and
// Production, four timeline entries), broken (invalid project file) and old-shop (folder gone).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const lines = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="home.event."]')].map(
    (el) => el.dataset['testid']?.slice('home.event.'.length) ?? '',
  );

/** The app on Home with shop active. */
async function withShop(): Promise<TestApp> {
  const current = await mountProjects();
  useProjectsStore().select(PROJECT_IDS.shop);
  await waitFor('home.header');
  return current;
}

describe('Home without a Project', () => {
  it('is the welcome with labs.projects off, and with no Projects at all', async () => {
    app = await mountProjects({ settings: { 'labs.projects': false } });
    await waitFor('home.empty');
    expect(byTestId('home.empty.action.project')).toBeNull();
    app.unmount();

    app = await mountProjects({ scenario: 'default' });
    await waitFor('home.empty.action.project');
    expect(byTestId('home.header')).toBeNull();
    expect(byTestId('home.pick')).toBeNull();
  });

  // The hunt of 2026-11-17: with Projects but none picked, Home lists them, not the first-run welcome.
  it('lists the Projects to pick from while none is picked, and picking one opens its Home', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    await waitFor('home.pick');
    expect(byTestId('home.empty')).toBeNull();
    const shop = byTestId(`home.pick.project.${PROJECT_IDS.shop}`);
    expect(shop?.textContent).toContain('shop');
    expect(byTestId('home.pick.open')).not.toBeNull();
    shop?.click();
    await waitFor('home.header');
    expect(useProjectsStore().active?.project.id).toBe(PROJECT_IDS.shop);
    expect(byTestId('home.pick')).toBeNull();
  });

  it('says "No Project yet" in the switcher before any Project exists, and "No Project" once some do', async () => {
    app = await mountProjects({ scenario: 'default' });
    await until(() => byTestId('projects.switcher.name')?.textContent === 'No Project yet');
    expect(byTestId('projects.switcher.name')?.className).toContain('text-text-3');
    app.unmount();

    app = await mountProjects();
    await until(() => byTestId('projects.switcher.name')?.textContent === 'No Project');
  });
});

describe("Home for the window's Project", () => {
  it('names it, shows its folder and one card per environment, the one you work in marked', async () => {
    app = await withShop();
    expect(byTestId('home.title')?.textContent).toBe('shop');
    expect(byTestId('home.folder')?.textContent).toBe(useProjectsStore().active?.project.rootPath);
    expect(byTestId('home.summary')?.textContent?.trim()).toBe('3 environments');
    expect(byTestId('home.environment.local.current')).not.toBeNull();
    expect(byTestId('home.environment.production')?.textContent).toContain('Production');
  });

  it('opens the Project overview from Project settings', async () => {
    app = await withShop();
    byTestId('home.action.projectSettings')?.click();
    await settle();
    expect(projectsPage(app)).toBe(PROJECT_IDS.shop);
  });

  it('follows the environment', async () => {
    app = await withShop();
    useProjectsStore().selectEnvironment('production');
    await until(() => byTestId('home.environment.production.current') !== null);
    expect(byTestId('home.environment.local.current')).toBeNull();
  });

  it("says when its project file can't be read, and shows the error on the Project overview", async () => {
    app = await withShop();
    expect(byTestId('home.fileError')).toBeNull();
    useProjectsStore().select(PROJECT_IDS.broken);
    const notice = await waitFor('home.fileError');
    expect(notice.textContent).toContain('The project file can’t be read');
    byTestId('home.fileError.open')?.click();
    await settle();
    expect(projectsPage(app)).toBe(PROJECT_IDS.broken);
  });
});

describe('Lately', () => {
  it("lists the Project's three newest events, newest first, with where and when", async () => {
    app = await withShop();
    await until(() => lines().length === 3);
    expect(lines()).toEqual(['tl_seed_12', 'tl_seed_40', 'tl_seed_95']);
    const line = byTestId('home.event.tl_seed_40');
    expect(line?.textContent).toContain('DROP TABLE sessions');
    expect(line?.textContent).toContain('Production');
    expect(line?.querySelector('time')?.getAttribute('datetime')).toBeTruthy();
  });

  it("opens the Project's Timeline from its link", async () => {
    app = await withShop();
    const link = await waitFor('home.link.activity');
    expect(link.textContent?.trim()).toBe('Timeline');
    link.click();
    await waitFor('projects.timeline');
    expect(projectsPage(app)).toBe(PROJECT_IDS.shop);
    expect(useProjectsUiStore().tab).toBe('timeline');
  });

  it('adds an event the core appends at the top', async () => {
    app = await withShop();
    await until(() => lines().length === 3);
    const state = app.mock.state;
    const event: TimelineEvent = {
      id: 'tl_home_new',
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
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
    };
    state.timeline.push({ seq: ++state.timelineSeq, event });
    state.events.broadcast('timeline.appended', { event });
    await until(() => lines()[0] === 'tl_home_new');
    expect(lines()).toHaveLength(3);
  });
});

describe('the activity store', () => {
  const event = (id: string, projectId: string, at: string): TimelineEvent => ({
    id,
    projectId,
    environmentKey: null,
    applet: 'database',
    kind: 'approval',
    outcome: 'approved',
    summary: id,
    targetRef: null,
    actor: { kind: 'user' },
    rung: null,
    rungSource: null,
    at,
    link: null,
    data: {},
  });
  const core = (pages: Record<string, TimelineEvent[]>): CoreClient =>
    ({
      timeline: {
        list: ({ projectId, limit }: { projectId: string; filter: TimelineFilter; limit: number }) =>
          projectId === 'broken'
            ? Promise.reject(new Error('broken'))
            : Promise.resolve({ events: (pages[projectId] ?? []).slice(0, limit), nextCursor: null }),
      },
    }) as unknown as CoreClient;

  it("keeps the Project's three newest events, and only its own appended ones", async () => {
    setActivePinia(createPinia());
    const store = useActivityStore();
    const a = Array.from({ length: 5 }, (_, i) => event(`a${i}`, 'a', `2026-10-0${9 - i}T10:00:00.000Z`));
    await store.load(core({ a }), 'a');
    expect(store.events.map((e) => e.id)).toEqual(['a0', 'a1', 'a2']);
    store.add(event('other', 'b', '2026-10-10T00:00:00.000Z'));
    store.add(event('newest', 'a', '2026-10-10T00:00:00.000Z'));
    expect(store.events.map((e) => e.id)).toEqual(['newest', 'a0', 'a1']);
  });

  it('shows nothing for no Project or a timeline it cannot read', async () => {
    setActivePinia(createPinia());
    const store = useActivityStore();
    await store.load(core({ a: [event('a0', 'a', '2026-10-09T10:00:00.000Z')] }), 'a');
    await store.load(core({}), 'broken');
    expect(store.events).toEqual([]);
    await store.load(core({}), null);
    store.add(event('late', 'a', '2026-10-10T00:00:00.000Z'));
    expect(store.events).toEqual([]);
  });
});
