import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { openSqlite } from './helpers';

// WP 3.6 platform polish (03 §4), design language D3: on macOS the window has no native title bar (hiddenInset); the
// app's 44 px title bar is the one strip to drag the window by, on the welcome view and in a workspace, and no control
// sits under the traffic lights. Windows and Linux are manual checks (e2e/manual-checks.yaml).

/** Drag regions, controls in the traffic-light corner, and the title bar's height. */
const chrome = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const drags = [...document.querySelectorAll<HTMLElement>('div')]
      .filter((el) => (el.getAttribute('style') ?? '').includes('app-region: drag'))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    const corner = [...document.querySelectorAll<HTMLElement>('button, input, a[href], [role="tab"]')]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.left < 80 && r.top < 28);
    const titlebar =
      document.querySelector('[data-testid="shell.titlebar"]')?.getBoundingClientRect().height ?? 0;
    return { drags: drags.length, corner: corner.length, titlebar };
  });

test(
  'macOS: drag regions on the welcome view and in a workspace, nothing under the traffic lights',
  { tag: ['@APP-1'] },
  async ({ page, core, dataDir }) => {
    test.skip(process.platform !== 'darwin', 'macOS window chrome');
    await pagesFor(page).welcome.root.waitFor();
    expect(await chrome(page)).toEqual({ drags: 1, corner: 0, titlebar: 44 });
    await openSqlite(page, core, dataDir);
    expect(await chrome(page)).toEqual({ drags: 1, corner: 0, titlebar: 44 });
  },
);
