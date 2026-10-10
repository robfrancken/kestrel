import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { makeColumns, makeSource, render, useGridHarness } from './helpers';

// WP 1.9 item 7 and acceptance criterion 6: Mod+C emits `copy` for the owner to format and write; Mod+V reads
// the clipboard text, parses it and emits `paste` at the active cell. The grid never reads the clipboard
// otherwise.

useGridHarness();

async function setup() {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const readText = vi.fn<() => Promise<string>>();
  vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ readText } as unknown as Clipboard);
  const columns = makeColumns(6, 1);
  columns[2] = { ...columns[2]!, hidden: true };
  const { source, load } = makeSource(1_000, columns);
  load(0, 100);
  const wrapper = await render(source);
  const viewport = wrapper.get('[data-testid="grid.viewport"]').element;
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    viewport.dispatchEvent(event);
    await nextTick();
    return event;
  };
  const click = (row: number, column: string, init: PointerEventInit = {}) =>
    wrapper
      .get(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`)
      .trigger('pointerdown', { button: 0, ...init });
  return { wrapper, press, click, readText };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('<DataGrid> copy', () => {
  it('Mod+C emits copy with the selected source ranges, TSV and no headers', async () => {
    const { wrapper, press, click } = await setup();
    await click(1, 'c1');
    await click(3, 'c3', { shiftKey: true });
    const event = await press('c', { ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    // Display columns c1, c3 (c2 is hidden) are source columns 1 and 3.
    expect(wrapper.emitted('copy')).toEqual([
      [
        {
          ranges: [
            { rowStart: 1, rowEnd: 4, colStart: 1, colEnd: 2 },
            { rowStart: 1, rowEnd: 4, colStart: 3, colEnd: 4 },
          ],
          format: 'tsv',
          includeHeaders: false,
        },
      ],
    ]);
  });

  it('Mod+C with nothing selected does nothing and leaves the key alone', async () => {
    const { wrapper, press, readText } = await setup();
    expect((await press('c', { ctrlKey: true })).defaultPrevented).toBe(false);
    expect(wrapper.emitted('copy')).toBeUndefined();
    expect(readText).not.toHaveBeenCalled();
  });
});

describe('<DataGrid> paste', () => {
  it('Mod+V reads the clipboard, parses it and emits paste at the active cell', async () => {
    const { wrapper, press, click, readText } = await setup();
    readText.mockResolvedValue('a\t"b\nc"\r\n1\t2\r\n');
    await click(4, 'c3');
    expect((await press('v', { ctrlKey: true })).defaultPrevented).toBe(true);
    await flush();
    expect(readText).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted('paste')).toEqual([
      [
        {
          anchor: { row: 4, column: 'c3' },
          matrix: [
            ['a', 'b\nc'],
            ['1', '2'],
          ],
        },
      ],
    ]);
  });

  it('parses CSV clipboard text', async () => {
    const { wrapper, press, click, readText } = await setup();
    readText.mockResolvedValue('x,"y,z"\n1,2\n');
    await click(0, 'c0');
    await press('v', { ctrlKey: true });
    await flush();
    expect(wrapper.emitted('paste')?.[0]?.[0]).toMatchObject({
      matrix: [
        ['x', 'y,z'],
        ['1', '2'],
      ],
    });
  });

  it('emits nothing for empty clipboard text, a refused read or no active cell', async () => {
    const { wrapper, press, click, readText } = await setup();
    await press('v', { ctrlKey: true });
    expect(readText).not.toHaveBeenCalled();
    await click(0, 'c0');
    readText.mockResolvedValueOnce('');
    await press('v', { ctrlKey: true });
    readText.mockRejectedValueOnce(new Error('denied'));
    await press('v', { ctrlKey: true });
    await flush();
    expect(wrapper.emitted('paste')).toBeUndefined();
  });

  it('never reads the clipboard on its own', async () => {
    const { press, click, readText } = await setup();
    await click(0, 'c0');
    await press('ArrowDown');
    await press('c', { ctrlKey: true });
    await press('a', { ctrlKey: true });
    expect(readText).not.toHaveBeenCalled();
  });
});
