import { afterEach, describe, expect, it } from 'vitest';

import {
  eventually,
  mountTable,
  openTable,
  sqliteRef,
  useLayoutStub,
  waitFor,
  type TestApp,
} from './helpers';

// C2 gap 11 (G3 handoff, DATA-5): the table browser turns on the grid's Pin column and keeps the pin in the layout.

useLayoutStub();
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('pinning from the column menu', () => {
  it('offers Pin column, localized, and saves the pin into the layout', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    const menu = await waitFor('grid.header.menu');
    menu.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    menu.click();
    const pin = await waitFor('grid.columnMenu.pin');
    expect(pin.textContent?.trim()).toBe('Pin column');
    pin.click();
    await eventually(() => expect(c.columns.layout.value.pinned).toHaveLength(1));
  });
});
