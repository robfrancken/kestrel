import type { Project, TimelineEvent, TimelineFilter } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CoreClient } from '#app/shell/types';
import { useActivityStore } from '../stores/activity';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import {
  byTestId,
  mountProjects,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Home's Projects, Servers and Recent activity sections (home design §3 items 1, 3, 4), from the mock's `projects`
// scenario: shop (three environments, three linked connections and the shop-prod Server, four timeline entries),
// broken (invalid project file) and old-shop (folder gone).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const SEEDED = ['tl_seed_12', 'tl_seed_40', 'tl_seed_95', 'tl_seed_180'];

const ids = (kind: string): string[] =>
  [...document.querySelectorAll<HTMLElement>(`[data-testid^="home.card.${kind}."]`)]
    .map((el) => el.dataset['testid'] ?? '')
    .filter((id) => id.split('.').length === 4)
    .map((id) => id.slice(`home.card.${kind}.`.length));

describe('with labs.projects off', () => {
  it('shows only the Databases section', async () => {
    app = await mountProjects({ settings: { 'labs.projects': false } });
    await waitFor('home.section.databases');
    expect(byTestId('home.section.projects')).toBeNull();
    expect(byTestId('home.section.servers')).toBeNull();
    expect(byTestId('home.section.activity')).toBeNull();
  });
});

describe('the Projects section', () => {
  it('shows each Project with its folder, environments and how many databases and servers it links', async () => {
    app = await mountProjects();
    const card = await waitFor(`home.card.project.${PROJECT_IDS.shop}`);
    const shop = useProjectsStore().byId(PROJECT_IDS.shop);
    expect(card.textContent).toContain('shop');
    expect(card.textContent).toContain(shop?.rootPath);
    for (const tag of ['local', 'staging', 'production'])
      expect(card.querySelector(`[data-testid="shared.environmentBadge.${tag}"]`)).not.toBeNull();
    const counts = await waitFor(`home.card.project.${PROJECT_IDS.shop}.counts`);
    expect(counts.textContent).toBe('3 databases · 1 server');
    expect(ids('project')).toEqual(expect.arrayContaining([PROJECT_IDS.shop, PROJECT_IDS.oldShop]));
  });

  it('marks the active Project', async () => {
    app = await mountProjects();
    useProjectsStore().select(PROJECT_IDS.shop);
    await settle();
    const card = await waitFor(`home.card.project.${PROJECT_IDS.shop}`);
    expect(card.getAttribute('aria-current')).toBe('true');
    expect(card.textContent).toContain('Active');
    expect(byTestId(`home.card.project.${PROJECT_IDS.oldShop}`)?.getAttribute('aria-current')).toBeNull();
  });

  it('marks a Project whose folder is missing', async () => {
    // Review Focus 4.
    app = await mountProjects();
    expect((await waitFor(`home.card.project.${PROJECT_IDS.oldShop}`)).textContent).toContain(
      'Folder missing',
    );
  });

  it("leaves the counts out when a Project can't be resolved", async () => {
    // Review Focus 4: no counts rather than wrong ones.
    app = await mountProjects();
    await waitFor(`home.card.project.${PROJECT_IDS.shop}.counts`);
    const ctx = app.shell.featureContext;
    const real = ctx.core;
    const failing = new Proxy(real.projects, {
      get: (target, prop): unknown =>
        prop === 'resolve' ? () => Promise.reject(new Error('resolve failed')) : Reflect.get(target, prop),
    });
    ctx.core = new Proxy(real, {
      get: (target, prop): unknown => (prop === 'projects' ? failing : Reflect.get(target, prop)),
    });
    useProjectsStore().revision++;
    await until(() => byTestId(`home.card.project.${PROJECT_IDS.shop}.counts`) === null);
    ctx.core = real;
  });

  it('opens the Project overview from its card', async () => {
    app = await mountProjects();
    (await waitFor(`home.card.project.${PROJECT_IDS.shop}`)).click();
    await waitFor('projects.overview');
    expect(useProjectsUiStore().overview).toBe(PROJECT_IDS.shop);
    expect(app.shell.workspace.home).toBe(true);
  });

  it('runs Open folder as Project from New project', async () => {
    app = await mountProjects();
    const execute = vi.spyOn(app.shell.featureContext.commands, 'execute');
    (await waitFor('home.action.projects')).click();
    await settle();
    expect(execute).toHaveBeenCalledWith('projects.open');
  });

  it('says there are no Projects yet, with its action', async () => {
    app = await mountProjects({ scenario: 'default' });
    expect((await waitFor('home.section.projects.empty')).textContent).toContain('No Projects yet');
    expect(byTestId('home.action.projects')).not.toBeNull();
    expect(byTestId('home.section.activity')).toBeNull();
  });
});

describe('the Servers section', () => {
  it('shows each Server with its address and environment', async () => {
    app = await mountProjects();
    const card = await waitFor(`home.card.server.${SAVED_SERVER_IDS.shopProd}`);
    expect(card.textContent).toContain('shop-prod');
    expect(card.textContent).toMatch(/@?[\w.-]+:\d+/);
    expect(card.querySelector('[data-testid^="shared.environmentBadge."]')).not.toBeNull();
  });

  it('opens Settings → Servers on that Server', async () => {
    app = await mountProjects();
    (await waitFor(`home.card.server.${SAVED_SERVER_IDS.shopProd}`)).click();
    await waitFor('projects.servers');
    expect(useProjectsUiStore().serverForm).toEqual({ serverId: SAVED_SERVER_IDS.shopProd, linkTo: null });
  });

  it('opens an empty Server form from Add server', async () => {
    app = await mountProjects();
    (await waitFor('home.action.servers')).click();
    await settle();
    expect(useProjectsUiStore().serverForm).toEqual({ serverId: null, linkTo: null });
  });
});

describe('the Recent activity section', () => {
  it('lists the newest events across Projects, newest first, with where and when', async () => {
    app = await mountProjects();
    await until(() => ids('event').length === SEEDED.length);
    expect(ids('event')).toEqual(SEEDED);
    const card = byTestId('home.card.event.tl_seed_12');
    expect(card?.textContent).toContain('shop');
    expect(card?.querySelector('[data-testid="shared.environmentBadge.production"]')).not.toBeNull();
    expect(card?.querySelector('time')?.getAttribute('datetime')).toBeTruthy();
  });

  it('adds an event the core appends at the top', async () => {
    app = await mountProjects();
    await until(() => ids('event').length === SEEDED.length);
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
    await until(() => ids('event')[0] === 'tl_home_new');
  });

  it("opens the event's Project on its Timeline tab", async () => {
    app = await mountProjects();
    (await waitFor('home.card.event.tl_seed_40')).click();
    await waitFor('projects.timeline');
    expect(useProjectsUiStore().overview).toBe(PROJECT_IDS.shop);
    expect(useProjectsUiStore().tab).toBe('timeline');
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
  const project = (id: string): Project => ({ id }) as Project;

  it("merges every Project's newest events, keeps ten, and skips a Project whose timeline fails", async () => {
    // Review Focus 4.
    setActivePinia(createPinia());
    const store = useActivityStore();
    const pages: Record<string, TimelineEvent[]> = {
      a: Array.from({ length: 8 }, (_, i) => event(`a${i}`, 'a', `2026-10-0${9 - i}T10:00:00.000Z`)),
      c: [event('c0', 'c', '2026-10-09T12:00:00.000Z'), event('c1', 'c', '2026-09-01T00:00:00.000Z')],
    };
    const core = {
      timeline: {
        list: ({ projectId, limit }: { projectId: string; filter: TimelineFilter; limit: number }) =>
          projectId === 'b'
            ? Promise.reject(new Error('broken'))
            : Promise.resolve({ events: (pages[projectId] ?? []).slice(0, limit), nextCursor: null }),
      },
    } as unknown as CoreClient;
    await store.load(core, [project('a'), project('b'), project('c')]);
    expect(store.events.map((e) => e.id)).toEqual([
      'c0',
      'a0',
      'a1',
      'a2',
      'a3',
      'a4',
      'a5',
      'a6',
      'a7',
      'c1',
    ]);
    store.add(event('newest', 'a', '2026-10-10T00:00:00.000Z'));
    expect(store.events).toHaveLength(10);
    expect(store.events[0]?.id).toBe('newest');
    expect(store.events.map((e) => e.id)).not.toContain('c1');
  });
});
