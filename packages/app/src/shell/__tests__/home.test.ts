import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';

import { createHomeSections, leaveHomeOnActivation } from '../home';
import { useWorkspaceStore } from '../stores/workspace';
import type { HomeSectionDefinition } from '../types';
import { CONNECTION_IDS, mountTestApp, openConnection, settle, type TestApp } from './harness';

// Home (home design §2): the sections features contribute, and the window's start screen.

const section = (id: string, order: number): HomeSectionDefinition => ({
  id,
  order,
  title: `test.${id}`,
  component: () => Promise.resolve({ render: () => null }),
});

describe('the Home contribution point', () => {
  it('lists sections by order, then id', () => {
    const home = createHomeSections();
    home.section(section('servers', 30));
    home.section(section('projects', 10));
    home.section(section('alpha', 30));
    expect(home.list.map((s) => s.id)).toEqual(['projects', 'alpha', 'servers']);
  });

  it('refuses a duplicate id, naming it', () => {
    const home = createHomeSections();
    home.section(section('projects', 10));
    expect(() => home.section(section('projects', 20))).toThrow(/projects/);
  });

  it('refuses an id that cannot be a test id', () => {
    const home = createHomeSections();
    expect(() => home.section(section('Recent activity', 40))).toThrow(/Recent activity/);
  });

  it('removes a section with the function it returns', () => {
    const home = createHomeSections();
    const remove = home.section(section('projects', 10));
    home.section(section('databases', 20));
    remove();
    expect(home.list.map((s) => s.id)).toEqual(['databases']);
    // The id is free again.
    home.section(section('projects', 10));
    expect(home.list.map((s) => s.id)).toEqual(['projects', 'databases']);
  });
});

describe('Home steps aside', () => {
  // Review Focus 1 (unit half): what is brought to the front behind Home is shown; a reopen isn't a bring-to-front.
  const setup = () => {
    setActivePinia(createPinia());
    const workspace = useWorkspaceStore();
    workspace.setActiveConnection('c1');
    workspace.home = true;
    const stop = leaveHomeOnActivation(workspace);
    return { workspace, stop };
  };

  it('when another connection becomes active', async () => {
    const { workspace, stop } = setup();
    workspace.setActiveConnection('c2');
    await settle();
    expect(workspace.home).toBe(false);
    stop();
  });

  it('not when the same connection is set again (a background reopen)', async () => {
    const { workspace, stop } = setup();
    workspace.setActiveConnection('c1');
    await settle();
    expect(workspace.home).toBe(true);
    stop();
  });

  it('not when the connection goes away (a reopen that failed)', async () => {
    const { workspace, stop } = setup();
    workspace.setActiveConnection(null);
    await settle();
    expect(workspace.home).toBe(true);
    stop();
  });

  it('when another tab becomes active', async () => {
    const { workspace, stop } = setup();
    const bucket = workspace.current();
    bucket.tabs.push({
      id: 't1',
      type: 'fixture.note',
      title: 'n',
      connectionId: 'c1',
      pinned: false,
      payload: { text: 'x' },
    });
    bucket.activeTabId = 't1';
    await settle();
    expect(workspace.home).toBe(false);
    stop();
  });
});

describe('the start screen', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  it('starts on Home', async () => {
    app = await mountTestApp();
    expect(app.shell.workspace.home).toBe(true);
  });

  it('starts a window opened for a connection on it, not on Home', async () => {
    app = await mountTestApp({ connectionId: CONNECTION_IDS.localSqlite });
    expect(app.shell.workspace.home).toBe(false);
  });

  it("doesn't save Home with the workspace", async () => {
    app = await mountTestApp();
    expect(Object.keys(app.shell.workspace.snapshot())).not.toContain('home');
  });

  it('leaves Home when an applet is switched to', async () => {
    app = await mountTestApp();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    expect(app.shell.workspace.home).toBe(false);
  });

  it('hides the hidden tab from tab commands while Home shows', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const id = app.shell.tabs.open({
      type: 'fixture.note',
      title: 'n',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'hello' },
    });
    await settle();
    expect(app.shell.context.get('tab.id')).toBe(id);
    app.shell.workspace.home = true;
    await settle();
    expect(app.shell.context.get('tab.id')).toBeNull();
    expect(app.shell.context.get('tab.type')).toBeNull();
    expect(app.shell.commands.enabled('app.closeTab')).toBe(false);
    app.shell.workspace.home = false;
    await settle();
    expect(app.shell.context.get('tab.id')).toBe(id);
  });

  it('gives features a way to add sections', async () => {
    app = await mountTestApp();
    const remove = app.shell.featureContext.home.section(section('projects', 10));
    expect(app.shell.home.list.map((s) => s.id)).toEqual(['projects']);
    remove();
    expect(app.shell.home.list).toEqual([]);
  });
});
