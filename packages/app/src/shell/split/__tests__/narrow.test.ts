import { afterEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';

import { fixtureCatalog, fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';

// WP 5.14 (plan §2.9): a split view too small for its panes shows the active one alone, with a Panes menu, and leaves
// the saved layout alone. happy-dom lays nothing out, so the view's size is the test's.

const size = vi.hoisted((): { width: unknown; height: unknown } => ({ width: null, height: null }));
vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vueuse/core')>();
  return {
    ...actual,
    useElementSize: () => ({ width: size.width, height: size.height, stop: () => undefined }),
  };
});
const width = shallowRef(0);
const height = shallowRef(0);
size.width = width;
size.height = height;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  width.value = 0;
  height.value = 0;
  vi.restoreAllMocks();
});

async function twoPanes(
  direction: 'right' | 'bottom' = 'right',
): Promise<{ app: TestApp; a: string; b: string }> {
  app = await mountTestApp({ features: [fixtureFeature], catalogs: [fixtureCatalog] });
  await openConnection(app, CONNECTION_IDS.localSqlite);
  const open = (text: string) =>
    (app as TestApp).shell.tabs.open({
      type: 'fixture.note',
      title: text,
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text },
    });
  const a = open('a');
  const b = open('b');
  app.shell.tabs.split(direction, b);
  await settle();
  return { app, a, b };
}
const shown = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-pane-id]')].map((el) => el.dataset.testid ?? '');

describe('narrow windows', () => {
  it('shows the active pane alone below 280 px a pane side by side, with a Panes menu, saying so once', async () => {
    const { app: mounted } = await twoPanes();
    const announce = vi.spyOn(mounted.shell.paneUi, 'announce');
    width.value = 1000;
    height.value = 600;
    await settle();
    expect(shown()).toEqual(['shell.pane.1', 'shell.pane.2']);
    expect(byTestId('shell.split.panes')).toBeNull();
    const before = JSON.stringify(mounted.shell.workspace.snapshot());
    width.value = 500;
    await settle();
    expect(shown()).toEqual(['shell.pane.2']);
    expect(mounted.shell.workspace.narrow).toBe(true);
    expect(byTestId('shell.split.panes')?.textContent?.trim()).toBe('Pane 2 of 2');
    // It says why only one pane shows.
    expect(byTestId('shell.split.panes')?.getAttribute('title')).toContain(
      'too small to show its panes side by side',
    );
    width.value = 450;
    await settle();
    const narrowSaid = announce.mock.calls.filter(([text]) => text.startsWith('Showing one pane'));
    expect(narrowSaid).toHaveLength(1);
    expect(JSON.stringify(mounted.shell.workspace.snapshot())).toBe(before);
    width.value = 1000;
    await settle();
    expect(shown()).toEqual(['shell.pane.1', 'shell.pane.2']);
    expect(mounted.shell.workspace.narrow).toBe(false);
  });

  it('picking a pane in the Panes menu shows and focuses it', async () => {
    const { app: mounted, a } = await twoPanes();
    width.value = 500;
    height.value = 600;
    await settle();
    const menu = await waitFor('shell.split.panes');
    menu.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    menu.click();
    const first = await waitFor('shell.split.panes.1');
    expect(first.textContent?.trim()).toBe('Pane 1: Note a');
    first.click();
    await settle();
    expect(shown()).toEqual(['shell.pane.1']);
    expect(document.activeElement).toBe(byTestId(`shell.tab.${a}`));
    expect(mounted.shell.tabs.visible(a)).toBe(true);
  });

  it('collapses two stacked panes below 160 px each, and leaves one pane alone', async () => {
    await twoPanes('bottom');
    width.value = 1000;
    height.value = 300;
    await settle();
    expect(shown()).toEqual(['shell.pane.2']);
    height.value = 400;
    await settle();
    expect(shown()).toEqual(['shell.pane.1', 'shell.pane.2']);
  });
});
