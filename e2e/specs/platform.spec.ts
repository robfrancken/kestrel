import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { openSqlite } from './helpers';

// WP 3.6 platform polish (03 §4): on macOS the window has no title bar (hiddenInset), so the welcome view and the
// workspace each keep a strip to drag the window by, clear of controls under the traffic lights, and the accent
// strip is 4 px. Windows and Linux are manual checks (e2e/manual-checks.yaml).

/** Drag regions, controls in the traffic-light corner, and the accent strip's height. */
const chrome = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const drags = [...document.querySelectorAll<HTMLElement>('div')]
      .filter((el) => (el.getAttribute('style') ?? '').includes('app-region: drag'))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    const corner = [...document.querySelectorAll<HTMLElement>('button, input, a[href], [role="tab"]')]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.left < 80 && r.top < 28);
    const strip = document.querySelector('[data-testid="shell.accent"]')?.getBoundingClientRect().height ?? 0;
    return { drags: drags.length, corner: corner.length, strip };
  });

test(
  'macOS: drag regions on the welcome view and in a workspace, nothing under the traffic lights',
  { tag: ['@APP-1'] },
  async ({ page, core, dataDir }) => {
    test.skip(process.platform !== 'darwin', 'macOS window chrome');
    await pagesFor(page).welcome.root.waitFor();
    expect(await chrome(page)).toEqual({ drags: 1, corner: 0, strip: 4 });
    await openSqlite(page, core, dataDir);
    const workspace = await chrome(page);
    expect(workspace.drags).toBeGreaterThanOrEqual(1);
    expect(workspace.corner).toBe(0);
    expect(workspace.strip).toBe(4);
  },
);
