import { afterEach, describe, expect, it } from 'vitest';

import { fixtureCatalog, fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { endDrag } from '../drag';
import { panes } from '../model';

// WP 5.14 (plan §2.6): dragging a tab between panes. A strip takes a tab before one of its tabs or at its end; a pane's
// content shows drop zones while a tab of this window is dragged, its edges splitting the pane and its middle moving
// the tab there. Nothing reacts to any other drag.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  endDrag();
});

const ZONES = ['left', 'right', 'top', 'bottom', 'center'];

async function mount(): Promise<TestApp> {
  app = await mountTestApp({ features: [fixtureFeature], catalogs: [fixtureCatalog] });
  await openConnection(app, CONNECTION_IDS.localSqlite);
  return app;
}
const note = (a: TestApp, text: string): string =>
  a.shell.tabs.open({
    type: 'fixture.note',
    title: text,
    connectionId: CONNECTION_IDS.localSqlite,
    pinned: false,
    payload: { text },
  });
/** Pane 1 holds a and x, pane 2 holds b, which is active. */
async function twoPanes(): Promise<{ app: TestApp; a: string; x: string; b: string }> {
  const mounted = await mount();
  const a = note(mounted, 'a');
  const x = note(mounted, 'x');
  const b = note(mounted, 'b');
  mounted.shell.tabs.split('right', b);
  await settle();
  return { app: mounted, a, x, b };
}
const placement = (a: TestApp): string[][] =>
  panes(a.shell.workspace.current().groups.root).map((pane) =>
    pane.tabIds.map((id) => a.shell.workspace.tabs.find((t) => t.id === id)?.title ?? id),
  );
const zonesOf = (n: number): string[] =>
  ZONES.filter((zone) => byTestId(`shell.pane.${n}.drop.${zone}`) !== null);
const fire = async (element: Element | null | undefined, type: string): Promise<Event> => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  element?.dispatchEvent(event);
  await settle();
  return event;
};
const tab = (id: string) => byTestId(`shell.tab.${id}`);

describe('drop zones', () => {
  it('show only while a tab of this window is dragged, and never over its own pane when it is the only tab', async () => {
    const { b } = await twoPanes();
    expect([zonesOf(1), zonesOf(2)]).toEqual([[], []]);
    await fire(tab(b), 'dragstart');
    expect(zonesOf(1)).toEqual(ZONES);
    expect(zonesOf(2)).toEqual([]);
    await fire(tab(b), 'dragend');
    expect([zonesOf(1), zonesOf(2)]).toEqual([[], []]);
  });

  it("offer a tab's own pane its edges, not its middle", async () => {
    const { x } = await twoPanes();
    await fire(tab(x), 'dragstart');
    expect(zonesOf(1)).toEqual(['left', 'right', 'top', 'bottom']);
  });

  it('leave a drag from outside the window alone: nothing shows, and the browser keeps the drop', async () => {
    const { a } = await twoPanes();
    const overContent = await fire(
      byTestId('shell.pane.1')?.querySelector('[data-testid="shell.tabContent"]'),
      'dragover',
    );
    const overTab = await fire(tab(a), 'dragover');
    const overStrip = await fire(
      byTestId('shell.pane.2')?.querySelector('[data-testid="shell.tabs"]'),
      'dragover',
    );
    expect([overContent.defaultPrevented, overTab.defaultPrevented, overStrip.defaultPrevented]).toEqual([
      false,
      false,
      false,
    ]);
    expect([zonesOf(1), zonesOf(2)]).toEqual([[], []]);
  });

  // v2 (board ShellSplit): the zone under the pointer is tinted, with an icon (no tile) and what dropping there does.
  it('says what a drop does in the zone under the pointer', async () => {
    const { x } = await twoPanes();
    await fire(tab(x), 'dragstart');
    await fire(byTestId('shell.pane.2.drop.center'), 'dragover');
    const fill = byTestId('shell.pane.2.drop.fill');
    expect(fill?.textContent?.trim()).toBe('Drop to open here');
    expect(fill?.querySelector('svg')).not.toBeNull();
    expect(fill?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    await fire(byTestId('shell.pane.2.drop.left'), 'dragover');
    expect(byTestId('shell.pane.2.drop.fill')?.textContent?.trim()).toBe('Drop to split here');
  });

  it("an edge splits that pane with the tab; the middle moves the tab to the end of that pane's tabs", async () => {
    const { app: mounted, a, x } = await twoPanes();
    await fire(tab(x), 'dragstart');
    await fire(byTestId('shell.pane.2.drop.center'), 'dragover');
    await fire(byTestId('shell.pane.2.drop.center'), 'drop');
    expect(placement(mounted)).toEqual([['a'], ['b', 'x']]);
    expect(mounted.shell.tabs.active()?.id).toBe(x);
    await fire(tab(a), 'dragstart');
    await fire(byTestId('shell.pane.2.drop.bottom'), 'drop');
    expect(placement(mounted)).toEqual([['b', 'x'], ['a']]);
    expect((mounted.shell.workspace.current().groups.root as { direction: string }).direction).toBe('column');
    expect([zonesOf(1), zonesOf(2)]).toEqual([[], []]);
  });

  it('show only the middle at four panes and while the window is too small', async () => {
    const { app: mounted, x } = await twoPanes();
    mounted.shell.workspace.narrow = true;
    await fire(tab(x), 'dragstart');
    expect(zonesOf(2)).toEqual(['center']);
    await fire(tab(x), 'dragend');
    mounted.shell.workspace.narrow = false;
    const c = note(mounted, 'c');
    const d = note(mounted, 'd');
    mounted.shell.tabs.split('right', c);
    mounted.shell.tabs.split('right', d);
    await settle();
    expect(panes(mounted.shell.workspace.current().groups.root)).toHaveLength(4);
    await fire(tab(x), 'dragstart');
    expect(zonesOf(2)).toEqual(['center']);
  });
});

describe('tab strips as drop targets', () => {
  it("a drop on another pane's tab goes before it; on the strip's empty end, after its last tab", async () => {
    const { app: mounted, a, x, b } = await twoPanes();
    await fire(tab(x), 'dragstart');
    await fire(tab(b), 'dragover');
    await fire(tab(b), 'drop');
    expect(placement(mounted)).toEqual([['a'], ['x', 'b']]);
    await fire(tab(a), 'dragstart');
    await fire(byTestId('shell.pane.2')?.querySelector('[data-testid="shell.tabs"]'), 'drop');
    expect(placement(mounted)).toEqual([['x', 'b', 'a']]);
  });

  it('reorders within a strip as before', async () => {
    const { app: mounted, a, x } = await twoPanes();
    await fire(tab(a), 'dragstart');
    await fire(tab(x), 'drop');
    expect(placement(mounted)).toEqual([['x', 'a'], ['b']]);
  });
});
