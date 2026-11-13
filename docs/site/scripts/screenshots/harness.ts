import type { Locator, Page } from 'playwright';

// What every screenshot scene shares: the Scene shape and the steps several scenes take. A section's scenes live in
// their own file beside this one (suite.ts, connect.ts, data.ts, data-tools.ts, code.ts, sites.ts, deploy.ts,
// deploy-servers.ts, review.ts); ../screenshots.ts runs them.

export interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Scene {
  /** The files written: public/screenshots/<name>-light.png and <name>-dark.png. */
  name: string;
  /** The mock core's fixture set (`?scenario=`, packages/mock-core/src/fixtures/scenarios.ts); `default` if unset. */
  scenario?: string;
  /** Settings to start with, over the defaults (the mock keeps them in localStorage). */
  settings?: Record<string, unknown>;
  /** Start on Home, where the app opens; otherwise the scene starts in the database applet. */
  home?: boolean;
  /**
   * Let Date run on from the start time instead of staying there, for a scene that needs the clock to move: the object
   * tree's menu doesn't open while Date stands still, and code.ts steps a paused clock through each run. Keep times
   * out of the frame, or pin them as code.ts does.
   */
  liveClock?: boolean;
  /**
   * Take the light picture only: a secondary shot, to keep the site small. Its page marks the DocsScreenshot
   * `light-only`, so dark readers see the light one (__tests__/screenshots.test.ts checks the two agree).
   */
  lightOnly?: boolean;
  /** Keep only this part of the 1280 × 800 window. */
  clip?: Clip;
  /**
   * Keep only the box round these elements, `pad` px wider on each side and inside the window, instead of `clip`: for a
   * dialog or panel as tall as its content, measured once the scene is set up and its animations have ended.
   */
  frame?: { testIds: string[]; pad: number };
  /** Sets up the screen from the app as it opens. */
  run(page: Page): Promise<void>;
}

// Fixture ids (packages/mock-core/src/fixtures): the prod-eu and local.sqlite connections, the shop Project (the
// projects and code scenarios) and its users.php scratchpad (the code scenario).
export const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
export const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';
export const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';
export const USERS_SCRATCHPAD = '0191f0a0-0000-7000-8000-00000000d001';

export type DocsWindow = Window & {
  __docs: {
    shell: {
      services: { get(id: 'executionConfirm'): { confirm(request: unknown): Promise<boolean> } };
      commands: { execute(id: string, args?: unknown): Promise<unknown> };
    };
  };
};

/** The scene, its picture framed to the elements `testIds` name (Scene.frame). */
export function framed(testIds: string[], scene: Scene, pad = 16): Scene {
  return { ...scene, frame: { testIds, pad } };
}

/** Measures a Scene.frame's clip. */
export async function frameClip(page: Page, { testIds, pad }: NonNullable<Scene['frame']>): Promise<Clip> {
  const boxes = [];
  for (const id of testIds) {
    const element = page.getByTestId(id).first();
    // Opening animations only: a spinner's never ends.
    await element.evaluate((node) =>
      Promise.all(
        node
          .getAnimations({ subtree: true })
          .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
          .map((animation) => animation.finished),
      ),
    );
    const box = await element.boundingBox();
    if (!box) throw new Error(`${id} isn't on screen`);
    boxes.push(box);
  }
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  const left = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.x)) - pad));
  const top = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.y)) - pad));
  const right = Math.min(size.width, Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) + pad));
  const bottom = Math.min(size.height, Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) + pad));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Leaves Home for the database applet (⌥⌘1 / Ctrl+Alt+1). */
export async function leaveHome(page: Page): Promise<void> {
  await page.getByTestId('shell.home').waitFor();
  await page.keyboard.press('ControlOrMeta+Alt+1');
  await page.getByTestId('shell.home').waitFor({ state: 'detached' });
}

export async function press(page: Page, testId: string, key = 'Enter'): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press(key);
}

export async function typeInto(page: Page, testId: string, text: string): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}

/**
 * Moves a still Date on 1 ms, before an event that an inner and an outer handler both take (a click on a grid cell, the
 * focus coming into the grid). Vue ignores an event an inner handler has already timed when Date hasn't moved since the
 * outer handler was attached, which is always while Date stands still. Not for a liveClock scene, whose Date this would
 * stop.
 */
export async function nudgeClock(page: Page): Promise<void> {
  await page.clock.setFixedTime(await page.evaluate(() => Date.now() + 1));
}

/** Clicks a grid cell or row number, in a scene whose Date stands still (see nudgeClock). */
export async function clickInGrid(target: Locator, options?: Parameters<Locator['click']>[0]): Promise<void> {
  await nudgeClock(target.page());
  await target.click(options);
}

/**
 * Moves a paused clock on 20 ms at a time until `target` shows (10 s of the page's time at most), so the core's
 * answers and the app's frames arrive while the clock stays paused for the picture.
 */
export async function stepUntil(target: Locator): Promise<void> {
  const page = target.page();
  for (let step = 0; step < 500 && !(await target.isVisible()); step++) await page.clock.runFor(20);
  await target.waitFor({ timeout: 1_000 });
}

/** Waits for the toast that just appeared to time out, so it doesn't cover the screen. */
export async function waitOutToast(page: Page): Promise<void> {
  const toast = page.locator('[data-sonner-toast]').first();
  await toast.waitFor();
  await toast.waitFor({ state: 'detached', timeout: 30_000 });
}

/** Nothing hovered, nothing focused: the last step before the picture. */
export async function settle(page: Page): Promise<void> {
  await blur(page);
  await rest(page);
}

/** Moves the pointer to the window's corner, so nothing in the frame shows a hover state. */
export async function rest(page: Page): Promise<void> {
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.mouse.move(size.width - 1, size.height - 1);
}

/** Drops the focus, so no focus ring shows where the scene last typed or clicked. */
export async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** Makes shop the window's Project (projects and code scenarios), on its first environment or the one given. */
export async function chooseShop(
  page: Page,
  environment?: 'local' | 'staging' | 'production',
): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
  await page.getByTestId('projects.environment.trigger').waitFor();
  if (!environment) return;
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId(`projects.environment.${environment}`).click();
  await page.getByTestId('projects.environment.menu').waitFor({ state: 'detached' });
}

/** Makes No project the window's Project: a Project is a workspace (UI-19), so what is in none shows only then. */
export async function chooseNoProject(page: Page): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.none').click();
  await page.getByTestId('projects.picker.menu').waitFor({ state: 'detached' });
}

/** Runs a command by typing its title into the command palette. */
export async function runCommand(page: Page, title: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+K');
  await page.getByTestId('shell.palette.input').fill(title);
  await page.keyboard.press('Enter');
}

/** Opens Open Anything. It loads with the first Mod+P, and keys typed before its input appears are lost. */
export async function showOpenAnything(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await page.getByTestId('openAnything.input').waitFor();
}

/** Opens a table's data from Open Anything, on the active connection. */
export async function openTable(page: Page, schema: string, name: string): Promise<void> {
  await showOpenAnything(page);
  await page.keyboard.type(name);
  await page.getByTestId(`openAnything.item.object.${schema}.${name}`).click();
  await page.getByTestId('tableBrowser.status.range').getByText('Rows 1–').waitFor();
}

/**
 * Starts an app command without waiting for it: a command that opens a dialog or a tab resolves only once that closes.
 */
export function startCommand(page: Page, id: string, args?: unknown): void {
  void page.evaluate(
    ([command, value]) => (window as unknown as DocsWindow).__docs.shell.commands.execute(command, value),
    [id, args] as const,
  );
}

/** Opens a query tab with this SQL (the command Open in new query tab runs) and waits for its editor. */
export async function newQuery(page: Page, sql: string): Promise<void> {
  startCommand(page, 'query.newTab', { sql });
  await page.locator('[data-testid="query.editor"] .cm-content').waitFor();
}

export async function focusEditorAt(page: Page, position: 'start' | 'end'): Promise<void> {
  await page.locator('[data-testid="query.editor"] .cm-content').click();
  await page.keyboard.press(position === 'end' ? 'ControlOrMeta+End' : 'ControlOrMeta+Home');
}

/** Hides the object tree (⌘B / Ctrl+B), so the tab has the window's width. */
export async function hideSidebar(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+B');
  await page.getByTestId('explorer.header.name').waitFor({ state: 'hidden' });
}

/** Opens local.sqlite from Open Anything (no prompts: it's a local file). */
export async function openLocal(page: Page): Promise<void> {
  await showOpenAnything(page);
  await page.keyboard.type('local.sqlite');
  await page.getByTestId(`openAnything.item.connection.${LOCAL_SQLITE}`).click();
  await page.getByTestId('explorer.header.name').waitFor();
}

/** Opens prod-eu from Open Anything, accepting its SSH host key and typing the password it asks for. */
export async function openProdEu(page: Page): Promise<void> {
  await showOpenAnything(page);
  await page.keyboard.type('prod-eu');
  // Click: Enter runs whichever row is highlighted, which needn't be this one.
  await page.getByTestId(`openAnything.item.connection.${PROD_EU}`).click();
  const header = page.getByTestId('explorer.header.name');
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  const secret = page.getByTestId('connections.prompt.secret.input');
  for (let answered = 0; answered < 5; answered++) {
    await hostKey.or(secret).or(header).first().waitFor({ timeout: 30_000 });
    if (await hostKey.isVisible()) await press(page, 'connections.prompt.hostKey.acceptOnce');
    else if (await secret.isVisible()) {
      await secret.fill('password');
      await page.keyboard.press('Enter');
    } else break;
  }
  await header.waitFor();
}
