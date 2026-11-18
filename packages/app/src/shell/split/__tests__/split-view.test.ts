import { FileText } from '@lucide/vue';
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, onBeforeUnmount, onMounted } from 'vue';

import { fixtureCatalog, fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import { panes } from '../model';

// WP 5.14 (plan §2.4, §2.10, §2.11): the active connection's panes on screen, each with its strip and front tab.

/** A tab that attaches itself on mount and detaches before unmount, as the query tab does with its editor. */
const probe = { instances: 0, mounted: 0, most: 0, attached: null as number | null };
const Probe = defineComponent({
  props: { tab: { type: Object, required: true } },
  setup() {
    const me = ++probe.instances;
    onMounted(() => {
      probe.mounted++;
      probe.most = Math.max(probe.most, probe.mounted);
      probe.attached = me;
    });
    onBeforeUnmount(() => {
      probe.mounted--;
      probe.attached = null;
    });
    return () => h('p', { 'data-testid': 'probe.body' }, 'probe');
  },
});
const probeFeature = defineFeature({
  id: 'probe',
  tabTypes: [
    { type: 'probe', component: () => Promise.resolve(Probe), icon: FileText, title: () => 'Probe' },
  ],
});

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  Object.assign(probe, { instances: 0, mounted: 0, most: 0, attached: null });
});

async function mount(): Promise<TestApp> {
  app = await mountTestApp({ features: [fixtureFeature, probeFeature], catalogs: [fixtureCatalog] });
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
const paneIds = (a: TestApp): string[] =>
  panes(a.shell.workspace.current().groups.root).map((pane) => pane.id);
const all = (testId: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];

describe('panes on screen', () => {
  it("one pane renders today's strip and content in shell.pane.1, with no separator or label", async () => {
    const mounted = await mount();
    note(mounted, 'a');
    await settle();
    const pane = byTestId('shell.pane.1');
    expect(pane?.querySelector('[data-testid="shell.tabs"]')).not.toBeNull();
    expect(pane?.querySelector('[data-testid="shell.tabContent"]')).not.toBeNull();
    expect(pane?.getAttribute('role')).toBeNull();
    expect(byTestId('shell.split')?.querySelector('[role="separator"]')).toBeNull();
    expect(pane?.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('Open tabs');
  });

  it('two panes render two strips and contents, a handle, labels and the underline in the active pane only', async () => {
    const mounted = await mount();
    note(mounted, 'a');
    const b = note(mounted, 'b');
    mounted.shell.tabs.split('right', b);
    await settle();
    expect(all('shell.tabs')).toHaveLength(2);
    expect(all('shell.tabContent')).toHaveLength(2);
    expect(byTestId('shell.split.handle.2')?.getAttribute('aria-label')).toBe('Resize panes');
    const [first, second] = [byTestId('shell.pane.1'), byTestId('shell.pane.2')];
    expect(first?.getAttribute('role')).toBe('group');
    expect(first?.getAttribute('aria-label')).toBe('Pane 1 of 2');
    // v2 (board ShellSplit): each pane is its own card; the handle is the gap between them.
    expect(first?.className).toContain('rounded-[12px]');
    expect(byTestId('shell.split.handle.2')?.className).toContain('bg-transparent');
    expect(second?.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('Tabs in pane 2');
    expect(second?.dataset.active).toBe('true');
    expect(first?.dataset.active).toBe('false');
    expect(all('shell.tab.underline')).toHaveLength(1);
    expect(second?.querySelector('[data-testid="shell.tab.underline"]')).not.toBeNull();
    // Both front tabs stay selected in their own tablists.
    expect(first?.querySelector('[role="tab"][aria-selected="true"]')).not.toBeNull();
  });

  // Pins the order the query tab's attachEditor and the diagram's attachView rely on: LazyFeatureComponent mounts a
  // moved tab's new component only after the render that unmounted the old one.
  it('a tab moved to an earlier pane mounts once its old component has unmounted (Review Focus 1)', async () => {
    const mounted = await mount();
    note(mounted, 'a');
    const p = mounted.shell.tabs.open({
      type: 'probe',
      title: 'Probe',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: null,
    });
    mounted.shell.tabs.split('right', p);
    await settle();
    expect(probe.attached).toBe(probe.instances);
    mounted.shell.tabs.moveToPane(p, paneIds(mounted)[0] as string);
    await settle();
    expect(all('probe.body')).toHaveLength(1);
    expect(probe.mounted).toBe(1);
    expect(probe.most).toBe(1);
    expect(probe.attached).toBe(probe.instances);
  });

  it('a pointer going down in a pane makes it the active one, and the tab context key follows', async () => {
    const mounted = await mount();
    const a = note(mounted, 'a');
    const b = note(mounted, 'b');
    mounted.shell.tabs.split('right', b);
    await settle();
    expect(mounted.shell.context.get('tab.id')).toBe(b);
    byTestId('shell.pane.1')
      ?.querySelector('[data-testid="shell.tabContent"]')
      ?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await settle();
    expect(mounted.shell.workspace.activePane?.id).toBe(paneIds(mounted)[0]);
    expect(mounted.shell.context.get('tab.id')).toBe(a);
  });

  it('the arrow keys on a handle resize the panes, 5 % a step, and the layout keeps the sizes', async () => {
    const mounted = await mount();
    note(mounted, 'a');
    const b = note(mounted, 'b');
    mounted.shell.tabs.split('right', b);
    await settle();
    const handle = byTestId('shell.split.handle.2') as HTMLElement;
    handle.focus();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await settle();
    const root = mounted.shell.workspace.current().groups.root as { sizes: number[] };
    expect(root.sizes).toEqual([0.55, 0.45]);
    const saved = mounted.shell.workspace.snapshot().database.connections[0]?.groups?.root as {
      sizes: number[];
    };
    expect(saved.sizes).toEqual([0.55, 0.45]);
  });

  it('an empty pane says so and offers to close it', async () => {
    const mounted = await mount();
    const a = note(mounted, 'a');
    mounted.shell.tabs.split('right', a);
    await settle();
    expect(byTestId('shell.pane.2.empty')?.textContent).toContain('Nothing open in this pane.');
    byTestId('shell.pane.2.close')?.click();
    await settle();
    expect(paneIds(mounted)).toHaveLength(1);
    expect(byTestId('shell.pane.2')).toBeNull();
  });

  // UI clarity, pass 2: a pane command that's off says why in its menu item, and the reason goes once it's on.
  it("the strip's menu says Split needs a tab while the active pane has none", async () => {
    const mounted = await mount();
    const a = note(mounted, 'a');
    mounted.shell.tabs.split('right', a);
    mounted.shell.tabs.focusPane(paneIds(mounted)[1]!);
    await settle();
    const trigger = document.querySelector<HTMLElement>(
      '[data-testid="shell.pane.2"] [data-testid="shell.tabs.overflow"]',
    );
    // A Reka dropdown opens on pointerdown, not click.
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    trigger?.click();
    await settle(10);
    expect(byTestId('shell.tabs.overflow.splitRight.blocked')?.textContent?.trim()).toBe('Open a tab first');

    mounted.shell.tabs.activate(a);
    await settle();
    expect(byTestId('shell.tabs.overflow.splitRight.blocked')).toBeNull();
  });
});
