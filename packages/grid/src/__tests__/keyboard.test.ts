import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import { gridKeyAction, type KeyInput, type Platform } from '../selection/keyboard';
import { gridMetrics } from '../metrics';
import { scrollIntoView } from '../selection/scroll-into-view';
import { makeColumns, makeSource, render, rowCanvasTop, useGridHarness } from './helpers';

// WP 1.9 item 5 and acceptance criterion 4: the grid keys of 03 §7.2, with Mod = ⌘ on macOS and Ctrl elsewhere.

useGridHarness();

const HEADER_HEIGHT = gridMetrics(12, 'compact').headerHeight;
const ROW_HEIGHT = gridMetrics(12, 'compact').rowHeight;

const key = (k: string, mods: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput => ({
  key: k,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...mods,
});

describe('gridKeyAction', () => {
  const platforms: [Platform, Partial<KeyInput>, Partial<KeyInput>][] = [
    ['mac', { metaKey: true }, { ctrlKey: true }],
    ['other', { ctrlKey: true }, { metaKey: true }],
  ];

  for (const [platform, mod, foreign] of platforms) {
    describe(platform, () => {
      it('arrows step, Shift extends, Mod jumps to the edge', () => {
        expect(gridKeyAction(key('ArrowDown'), platform)).toEqual({
          type: 'move',
          motion: { kind: 'step', rows: 1, cols: 0 },
          extend: false,
        });
        expect(gridKeyAction(key('ArrowLeft', { shiftKey: true }), platform)).toEqual({
          type: 'move',
          motion: { kind: 'step', rows: 0, cols: -1 },
          extend: true,
        });
        expect(gridKeyAction(key('ArrowUp', mod), platform)).toEqual({
          type: 'move',
          motion: { kind: 'edge', rows: -1, cols: 0 },
          extend: false,
        });
        expect(gridKeyAction(key('ArrowRight', { ...mod, shiftKey: true }), platform)).toEqual({
          type: 'move',
          motion: { kind: 'edge', rows: 0, cols: 1 },
          extend: true,
        });
      });

      it('Page Up/Down, Home/End and Mod+Home/End', () => {
        expect(gridKeyAction(key('PageDown'), platform)).toMatchObject({
          motion: { kind: 'page', pages: 1 },
        });
        expect(gridKeyAction(key('PageUp', { shiftKey: true }), platform)).toMatchObject({
          motion: { kind: 'page', pages: -1 },
          extend: true,
        });
        expect(gridKeyAction(key('Home'), platform)).toMatchObject({ motion: { kind: 'home' } });
        expect(gridKeyAction(key('End'), platform)).toMatchObject({ motion: { kind: 'end' } });
        expect(gridKeyAction(key('Home', mod), platform)).toMatchObject({ motion: { kind: 'first' } });
        expect(gridKeyAction(key('End', mod), platform)).toMatchObject({ motion: { kind: 'last' } });
      });

      it('Tab and Shift+Tab move along the row; Mod+Tab is left to the app', () => {
        expect(gridKeyAction(key('Tab'), platform)).toEqual({
          type: 'move',
          motion: { kind: 'tab', forward: true },
          extend: false,
        });
        expect(gridKeyAction(key('Tab', { shiftKey: true }), platform)).toMatchObject({
          motion: { kind: 'tab', forward: false },
        });
        expect(gridKeyAction(key('Tab', { ctrlKey: true }), platform)).toBeNull();
      });

      it('Mod+A, Mod+C and Mod+V', () => {
        expect(gridKeyAction(key('a', mod), platform)).toEqual({ type: 'select-all' });
        expect(gridKeyAction(key('c', mod), platform)).toEqual({ type: 'copy' });
        expect(gridKeyAction(key('V', mod), platform)).toEqual({ type: 'paste' });
        expect(gridKeyAction(key('a', foreign), platform)).toBeNull();
        expect(gridKeyAction(key('a'), platform)).toEqual({ type: 'type', text: 'a' });
      });

      it('Enter and F2 edit; Mod+Enter is left to the app (query.run)', () => {
        expect(gridKeyAction(key('Enter'), platform)).toEqual({ type: 'edit' });
        expect(gridKeyAction(key('F2'), platform)).toEqual({ type: 'edit' });
        expect(gridKeyAction(key('Enter', mod), platform)).toBeNull();
      });

      it('Escape, Delete, Backspace, Space and the context-menu keys', () => {
        expect(gridKeyAction(key('Escape'), platform)).toEqual({ type: 'escape' });
        expect(gridKeyAction(key('Delete'), platform)).toEqual({ type: 'delete' });
        expect(gridKeyAction(key('Backspace'), platform)).toEqual({ type: 'delete' });
        expect(gridKeyAction(key(' '), platform)).toEqual({ type: 'open-cell' });
        expect(gridKeyAction(key('F10', { shiftKey: true }), platform)).toEqual({ type: 'context-menu' });
        // The context-menu key fires a native contextmenu event at the focused grid; the menu handles that.
        expect(gridKeyAction(key('ContextMenu'), platform)).toBeNull();
      });

      it('keys with Alt or the other platform modifier are not grid keys', () => {
        expect(gridKeyAction(key('ArrowDown', { altKey: true }), platform)).toBeNull();
        expect(gridKeyAction(key('ArrowDown', foreign), platform)).toBeNull();
        expect(gridKeyAction(key('x'), platform)).toEqual({ type: 'type', text: 'x' });
        expect(gridKeyAction(key('X', { shiftKey: true }), platform)).toEqual({ type: 'type', text: 'X' });
        expect(gridKeyAction(key('x', { altKey: true }), platform)).toBeNull();
        expect(gridKeyAction(key('Shift', { shiftKey: true }), platform)).toBeNull();
      });
    });
  }
});

describe('scrollIntoView', () => {
  const viewport = { scrollTop: 1000, scrollLeft: 500, height: 300, width: 600 };
  const insets = { top: 30, left: 100 };

  it('leaves a visible cell alone', () => {
    expect(scrollIntoView(viewport, { top: 1100, bottom: 1124, left: 700, right: 800 }, insets)).toEqual({
      top: 1000,
      left: 500,
    });
  });

  it('scrolls so a cell above or left of the window sits just below the header and right of the frozen pane', () => {
    expect(scrollIntoView(viewport, { top: 900, bottom: 924, left: 450, right: 550 }, insets)).toEqual({
      top: 870,
      left: 350,
    });
  });

  it('scrolls so a cell below or right of the window sits at the bottom or right edge', () => {
    expect(scrollIntoView(viewport, { top: 1400, bottom: 1424, left: 1200, right: 1300 }, insets)).toEqual({
      top: 1124,
      left: 700,
    });
  });

  it('never scrolls sideways for a pinned cell', () => {
    expect(scrollIntoView(viewport, { top: 1100, bottom: 1124, left: null, right: null }, insets)).toEqual({
      top: 1000,
      left: 500,
    });
  });
});

describe('<DataGrid> keyboard', () => {
  async function setup(props: Record<string, unknown> = {}) {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const columns = makeColumns(5, 1);
    const { source, load } = makeSource(10_000, columns);
    load(0, 200);
    const wrapper = await render(source, props);
    const viewport = wrapper.get('[data-testid="grid.viewport"]');
    const press = async (k: string, mods: Partial<KeyInput> = {}) => {
      const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });
      viewport.element.dispatchEvent(event);
      await wrapper.vm.$nextTick();
      return event;
    };
    return { wrapper, viewport, press };
  }

  const changes = (wrapper: VueWrapper) =>
    (wrapper.emitted('selection-change') ?? []).map((args) => args[0]) as {
      ranges: unknown[];
      active: { row: number; column: string } | null;
    }[];

  it('the first arrow selects the first cell; arrows move the active cell and emit selection-change once each', async () => {
    const { wrapper, press } = await setup();
    await press('ArrowDown');
    expect(changes(wrapper)).toEqual([
      { ranges: [{ rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 1 }], active: { row: 0, column: 'c0' } },
    ]);
    await press('ArrowRight');
    await press('ArrowDown');
    expect(changes(wrapper).at(-1)).toEqual({
      ranges: [{ rowStart: 1, rowEnd: 2, colStart: 1, colEnd: 2 }],
      active: { row: 1, column: 'c1' },
    });
    expect(changes(wrapper)).toHaveLength(3);
    // At the top edge nothing changes and nothing is emitted.
    await press('ArrowUp');
    await press('ArrowUp');
    expect(changes(wrapper)).toHaveLength(4);
  });

  it('handled keys prevent the browser default; the grid keeps focus', async () => {
    const { press } = await setup();
    expect((await press('ArrowDown')).defaultPrevented).toBe(true);
    expect((await press('PageDown')).defaultPrevented).toBe(true);
    expect((await press('F5')).defaultPrevented).toBe(false);
  });

  it('Tab at the last cell lets focus leave the grid', async () => {
    const { press } = await setup();
    await press('ArrowDown');
    await press('End', { ctrlKey: true });
    expect((await press('Tab')).defaultPrevented).toBe(false);
    expect((await press('Tab', { shiftKey: true })).defaultPrevented).toBe(true);
  });

  // WP 3.6, A11Y-11: Tab walks every cell, so a big grid had no practical way out by keyboard. Escape, then Tab
  // (or Shift+Tab), leaves it from any cell, as Escape then Tab leaves the SQL editor.
  it('Escape then Tab leaves the grid from any cell; another key in between moves again', async () => {
    const { press } = await setup();
    await press('ArrowDown');
    await press('ArrowRight');
    await press('Escape');
    expect((await press('Tab')).defaultPrevented).toBe(false);
    await press('Escape');
    // A real Shift+Tab sends Shift's own keydown first; it mustn't cancel the way out.
    await press('Shift', { shiftKey: true });
    expect((await press('Tab', { shiftKey: true })).defaultPrevented).toBe(false);
    await press('Escape');
    await press('ArrowRight');
    expect((await press('Tab')).defaultPrevented).toBe(true);
  });

  it('Mod+arrow jumps to the last row and scrolls it into view', async () => {
    const { wrapper, viewport, press } = await setup();
    await press('ArrowDown');
    await press('ArrowDown', { ctrlKey: true });
    expect(changes(wrapper).at(-1)?.active).toEqual({ row: 9_999, column: 'c0' });
    const element = viewport.element as HTMLElement;
    // The header + 10,000 rows × the row height − a 240 px viewport.
    expect(element.scrollTop).toBe(HEADER_HEIGHT + 10_000 * ROW_HEIGHT - 240);
  });

  it('Mod+A selects everything', async () => {
    const { wrapper, press } = await setup();
    await press('a', { ctrlKey: true });
    expect(changes(wrapper).at(-1)?.ranges).toEqual([
      { rowStart: 0, rowEnd: 10_000, colStart: 0, colEnd: 5 },
    ]);
  });

  it('Escape collapses the selection; a second Escape is left to the owner', async () => {
    const { wrapper, press } = await setup();
    await press('ArrowDown');
    await press('ArrowDown', { shiftKey: true });
    expect((await press('Escape')).defaultPrevented).toBe(true);
    expect(changes(wrapper).at(-1)?.ranges).toEqual([{ rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 1 }]);
    expect((await press('Escape')).defaultPrevented).toBe(false);
  });

  it('Space emits open-cell for the active cell', async () => {
    const { wrapper, press } = await setup();
    await press('ArrowDown');
    await press('ArrowRight');
    await press(' ');
    expect(wrapper.emitted('open-cell')).toEqual([[{ row: 0, column: 'c1' }]]);
  });

  it('Delete and Backspace emit delete-rows only for whole selected rows', async () => {
    const { wrapper, press } = await setup({ rowNumbers: true });
    await press('ArrowDown');
    await press('Delete');
    expect(wrapper.emitted('delete-rows')).toBeUndefined();
    await wrapper
      .get('[data-pane="pinned"] [data-row="2"] [data-gutter]')
      .trigger('pointerdown', { button: 0 });
    await wrapper.get('[data-pane="pinned"] [data-row="4"] [data-gutter]').trigger('pointerdown', {
      button: 0,
      shiftKey: true,
    });
    await press('Backspace');
    expect(wrapper.emitted('delete-rows')).toEqual([[{ rows: [2, 3, 4] }]]);
  });

  it('after the rows shrink, Delete emits only rows that still exist', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source, load } = makeSource(1_000, makeColumns(3));
    load(0, 100);
    const wrapper = await render(source);
    const viewport = wrapper.get('[data-testid="grid.viewport"]').element;
    const key = (k: string, init: KeyboardEventInit = {}) =>
      viewport.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
      );
    key('ArrowDown');
    key('a', { ctrlKey: true });
    (source.rowCount as { value: number }).value = 3;
    await wrapper.vm.$nextTick();
    key('Delete');
    expect(wrapper.emitted('delete-rows')).toEqual([[{ rows: [0, 1, 2] }]]);
  });

  it('Enter and F2 do nothing yet (editing is 1.9c)', async () => {
    const { wrapper, press } = await setup();
    await press('ArrowDown');
    await press('Enter');
    await press('F2');
    expect(Object.keys(wrapper.emitted())).not.toContain('edit');
  });

  it('ignores keys aimed at controls inside the grid, such as the header buttons', async () => {
    const { wrapper } = await setup();
    const button = wrapper.get('[data-testid="grid.header.filter"]').element;
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(wrapper.emitted('selection-change')).toBeUndefined();
  });

  it('uses ⌘ as Mod on macOS', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const columns = makeColumns(3);
    const { source, load } = makeSource(50, columns);
    load(0, 50);
    const wrapper = await render(source);
    const viewport = wrapper.get('[data-testid="grid.viewport"]').element;
    viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
    expect(wrapper.emitted('selection-change')).toBeUndefined();
    viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true }));
    expect(wrapper.emitted('selection-change')).toHaveLength(1);
  });
});

describe('<DataGrid> keyboard past the browser height cap (C2 fix G4)', () => {
  const HEADER = HEADER_HEIGHT;
  const ROW = ROW_HEIGHT;

  async function setup() {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const { source, load } = makeSource(1_000_000, makeColumns(5, 1));
    load(0, 200);
    load(499_000, 501_000);
    load(999_000, 1_000_000);
    const wrapper = await render(source);
    const viewport = wrapper.get('[data-testid="grid.viewport"]');
    const element = viewport.element as HTMLElement;
    const settle = async () => {
      // A real browser reports a programmatic scroll with a scroll event.
      element.dispatchEvent(new Event('scroll'));
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();
    };
    const press = async (k: string, mods: Partial<KeyInput> = {}) => {
      viewport.element.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }),
      );
      await settle();
    };
    const active = () => {
      const id = viewport.attributes('aria-activedescendant');
      const cell = id ? document.getElementById(id) : null;
      return cell ? Number(cell.closest<HTMLElement>('[data-row]')!.dataset['row']) : null;
    };
    /** The row's top and bottom edges in the viewport's coordinates, as the browser would place them. */
    const edges = (row: number) => {
      const el = wrapper.get(`[data-pane="scroll"] [data-row="${row}"]`).element as HTMLElement;
      const top = HEADER + rowCanvasTop(el) - element.scrollTop;
      return { top, bottom: top + ROW };
    };
    return { wrapper, element, press, settle, active, edges };
  }

  it('Mod+End reaches the last row and shows it whole; Mod+Home goes back to the first', async () => {
    const { element, press, active, edges } = await setup();
    await press('ArrowDown');
    await press('End', { ctrlKey: true });
    expect(active()).toBe(999_999);
    expect(edges(999_999).bottom).toBe(240);
    expect(element.scrollTop).toBeLessThanOrEqual(8_000_000);
    await press('Home', { ctrlKey: true });
    expect(active()).toBe(0);
    expect(element.scrollTop).toBe(0);
    expect(edges(0).top).toBe(HEADER);
  });

  it('moving up from the end keeps the active row exactly below the header', async () => {
    const { press, active, edges } = await setup();
    await press('ArrowDown');
    await press('End', { ctrlKey: true });
    for (let i = 0; i < 12; i++) await press('ArrowUp');
    expect(active()).toBe(999_987);
    expect(edges(999_987).top).toBe(HEADER);
  });

  it('Page Down and Page Up move by a page and keep the active row in view', async () => {
    const { element, press, settle, active, edges } = await setup();
    await press('ArrowDown');
    // Scroll to the middle of the scrollbar, then click into the rows shown there.
    element.scrollTop = Math.round((8_000_000 + HEADER - 240) / 2);
    await settle();
    const rows = [...element.querySelectorAll<HTMLElement>('[data-pane="scroll"] [data-row]')].map((row) =>
      Number(row.dataset['row']),
    );
    const start = rows.find((row) => edges(row).top >= HEADER)!;
    expect(Math.abs(start - 500_000)).toBeLessThan(100);
    const cell = element.querySelector<HTMLElement>(
      `[data-pane="scroll"] [data-row="${start}"] [role="gridcell"]`,
    )!;
    cell.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup'));
    await settle();
    const page = Math.floor((240 - HEADER) / ROW) - 1;
    await press('PageDown');
    expect(active()).toBe(start + page);
    expect(edges(start + page).bottom).toBeLessThanOrEqual(240);
    expect(edges(start + page).top).toBeGreaterThanOrEqual(HEADER);
    await press('PageUp');
    await press('PageUp');
    expect(active()).toBe(start - page);
    expect(edges(start - page).top).toBe(HEADER);
  });

  it('the editor overlay sits on its row at the end of the rows', async () => {
    const { wrapper, press, edges } = await setup();
    await press('ArrowDown');
    await press('End', { ctrlKey: true });
    await press('ArrowLeft', { ctrlKey: true });
    await press('F2');
    const editor = document.body.querySelector<HTMLElement>('[data-testid="grid.editor"]')!;
    expect(editor).not.toBeNull();
    const row = wrapper.get('[data-pane="pinned"] [data-row="999999"]').element as HTMLElement;
    expect(editor.style.top).toBe(`${rowCanvasTop(row)}px`);
    expect(edges(999_999).bottom).toBe(240);
  });
});
