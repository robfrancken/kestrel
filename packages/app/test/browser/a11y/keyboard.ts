import { expect, type Page } from '@playwright/test';

// Keyboard-only helpers (WP 3.6 Task 2): every control is reached with Tab or Shift+Tab, never clicked or focused
// from the script, and the focused control must show a visible focus ring.

/**
 * Whether the focus is in an element with this test id, any of them: a virtualized grid re-renders its columns as the
 * focus moves, so which one comes first changes under the walk. Never waits, so a target that leaves the page (a
 * running job's status item when the job ends) fails the walk instead of hanging it.
 */
export const isFocused = (page: Page, testId: string): Promise<boolean> =>
  page.evaluate((id) => !!document.activeElement?.closest(`[data-testid="${CSS.escape(id)}"]`), testId);

/** Whether the focus is in a widget that keeps Tab for itself: the SQL editor (indent) or a grid (next cell). */
const tabIsTaken = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const el = document.activeElement;
    return !!el && (el.classList.contains('cm-content') || el.getAttribute('role') === 'grid');
  });

/**
 * Presses Tab (or Shift+Tab) until `testId` holds the focus; fails if it can't be reached in `max` presses. In the
 * SQL editor or a grid, Tab is theirs: Escape first, then Tab leaves them (their documented way out).
 */
export async function tabTo(page: Page, testId: string, options: { back?: boolean; max?: number } = {}) {
  const target = page.getByTestId(testId).first();
  await expect(target).toBeVisible();
  for (let i = 0; i < (options.max ?? 80); i++) {
    if (await isFocused(page, testId)) return;
    if (await tabIsTaken(page)) await page.keyboard.press('Escape');
    await page.keyboard.press(options.back ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`Could not reach ${testId} with ${options.back ? 'Shift+Tab' : 'Tab'}`);
}

/** Reaches `testId` with Tab and presses `key` on it. */
export async function activate(page: Page, testId: string, key = 'Enter'): Promise<void> {
  await tabTo(page, testId);
  await expectFocusRing(page);
  await page.keyboard.press(key);
}

/** Opens the ··· menu `trigger` with Tab and Enter, moves to `item` with the arrow keys and presses Enter on it. */
export async function activateMenuItem(page: Page, trigger: string, item: string): Promise<void> {
  await activate(page, trigger);
  await expect(page.getByTestId(item)).toBeVisible();
  for (let i = 0; i < 20 && !(await isFocused(page, item)); i++) await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId(item)).toBeFocused();
  await page.keyboard.press('Enter');
}

/** Runs a command from the palette, by keyboard. */
export async function palette(page: Page, query: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+K');
  await expect(page.getByTestId('shell.palette.input')).toBeFocused();
  await page.keyboard.type(query);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('shell.palette')).toBeHidden();
}

/**
 * The focused element shows a focus indicator: an outline, a ring (box-shadow) or a border that differs from its
 * unfocused state, or a frame its parent draws over it. Checked on the computed style (03 §9).
 */
export async function expectFocusRing(page: Page): Promise<void> {
  const visible = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return 'nothing is focused';
    const style = getComputedStyle(el);
    const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
    const ring = style.boxShadow !== 'none' && style.boxShadow !== '';
    // Composite widgets (the grid, the tree) mark the active item instead of the container.
    const active = el.getAttribute('aria-activedescendant');
    const item = active
      ? document.getElementById(active)
      : el.querySelector('[data-focused="true"], [aria-selected="true"]');
    const itemStyle = item ? getComputedStyle(item) : null;
    const itemRing =
      !!itemStyle &&
      ((itemStyle.outlineStyle !== 'none' && parseFloat(itemStyle.outlineWidth) > 0) ||
        itemStyle.boxShadow !== 'none');
    // A scrolling widget whose sticky parts would paint over its own ring has its parent draw a frame over it instead,
    // as an ::after that exists only while it has focus (the data grid, since #931).
    const frame = el.parentElement ? getComputedStyle(el.parentElement, '::after') : null;
    const parentFrame =
      !!frame &&
      frame.content !== 'none' &&
      frame.borderTopStyle !== 'none' &&
      parseFloat(frame.borderTopWidth) > 0;
    return outline || ring || itemRing || parentFrame
      ? null
      : `${el.tagName} ${el.getAttribute('data-testid') ?? ''} has no ring`;
  });
  expect(visible).toBeNull();
}

/** Opens a connection from Open Anything and answers its host-key and password prompts, all by keyboard. */
export async function openByKeyboard(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type(name);
  await expect(page.locator('[data-testid^="openAnything.item.connection."]').first()).toContainText(name);
  await page.keyboard.press('Enter');
  const header = page.getByTestId('explorer.header.name');
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  const secret = page.getByTestId('connections.prompt.secret.input');
  for (let i = 0; i < 10; i++) {
    await expect(header.or(hostKey).or(secret).first()).toBeVisible({ timeout: 20_000 });
    if (await hostKey.isVisible()) {
      await activate(page, 'connections.prompt.hostKey.acceptOnce');
      await expect(hostKey).toBeHidden();
    } else if (await secret.isVisible()) {
      await tabTo(page, 'connections.prompt.secret.input');
      await page.keyboard.type('password');
      await page.keyboard.press('Enter');
      await expect(secret).toBeHidden();
    } else break;
  }
  await expect(header).toHaveText(name);
}

/** Opens a table's data from Open Anything. */
export async function openTableByKeyboard(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type(name);
  await expect(page.locator('[data-testid^="openAnything.item."]').first()).toContainText(name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.tab')).toBeVisible();
  await expect(page.locator('[data-row="0"] [role="gridcell"]').first()).toBeVisible();
}
