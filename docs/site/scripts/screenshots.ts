import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'vite';

import { SCENES as CODE } from './screenshots/code.ts';
import { SCENES as CONNECT } from './screenshots/connect.ts';
import { SCENES as DATA_TOOLS } from './screenshots/data-tools.ts';
import { SCENES as DATA } from './screenshots/data.ts';
import { SCENES as DEPLOY_SERVERS } from './screenshots/deploy-servers.ts';
import { SCENES as DEPLOY } from './screenshots/deploy.ts';
import { frameClip, leaveHome, type Clip, type Scene } from './screenshots/harness.ts';
import { SCENES as REVIEW } from './screenshots/review.ts';
import { SCENES as SITES } from './screenshots/sites.ts';
import { SCENES as SUITE } from './screenshots/suite.ts';

// The docs site's screenshots (WP 3.5): the app in a browser against the mock core (`pnpm dev:web`'s setup), each
// scene in the light and the dark theme, written to public/screenshots/<name>-<theme>.png. Run with
// `pnpm docs:screenshots [scene…]` and commit the result; a full run also deletes the screenshots no scene makes, so a
// rerun gives the same set of files. Window titles and text come from the app, so the product name in them is always
// the current one.

const appRoot = fileURLToPath(new URL('../../../packages/app', import.meta.url));
const styles = fileURLToPath(new URL('../../../packages/ui-kit/src/styles.css', import.meta.url));
const outDir = fileURLToPath(new URL('../public/screenshots', import.meta.url));
const only = process.argv.slice(2);

const SCENES: Scene[] = [
  ...SUITE,
  ...CONNECT,
  ...DATA,
  ...DATA_TOOLS,
  ...CODE,
  ...SITES,
  ...DEPLOY,
  ...DEPLOY_SERVERS,
  ...REVIEW,
];
const NOW = new Date('2026-10-14T09:30:00Z');
const THEMES = ['light', 'dark'] as const;
/** How long a scene's own steps may take, after the app has loaded (whose first load can take minutes on its own). */
const SCENE_LIMIT_MS = 180_000;
const themes = (scene: Scene): readonly (typeof THEMES)[number][] => (scene.lightOnly ? ['light'] : THEMES);

async function openApp(page: Page, url: string, scene: Scene): Promise<void> {
  // Mount the app the way main.ts does, keeping a handle on it so a scene can show the safety dialog that a query
  // tab's run would trigger.
  await page.route(
    (target) => target.pathname === '/' || target.pathname === '/index.html',
    async (route) => {
      // On a loaded machine the dev server can miss the fetch's timeout. Abort this load, which fails the scene (it is
      // tried once more), rather than throw here, where nothing catches it and the whole run ends.
      const response = await route.fetch().catch(() => null);
      if (!response) {
        await route.abort();
        return;
      }
      const html = (await response.text()).replace(
        /<script type="module" src="[^"]*main\.ts"><\/script>/,
        `<script type="module">
          import '/@fs${styles}';
          import { mountApp } from '/src/index.ts';
          window.__docs = await mountApp('#app');
        </script>`,
      );
      await route.fulfill({ response, body: html });
    },
  );
  // Timers run as usual, but Date stays at NOW: ages, timeline times and query durations read the same on every run.
  // A scene that needs time to pass opts out (Scene.liveClock).
  await page.clock.install({ time: NOW });
  if (!scene.liveClock) {
    await page.clock.setFixedTime(NOW);
    // The table browser times its pages with performance.now(), which setFixedTime leaves running.
    await page.addInitScript(() => {
      const now = performance.now();
      performance.now = () => now;
    });
  }
  const scenario = scene.scenario ?? 'default';
  // On a cold cache the first load waits for Vite to pre-bundle the app's dependencies, which can take minutes.
  await page.goto(`${url}?scenario=${scenario}`, { timeout: 300_000 });
  await page.evaluate(
    ({ key, settings }) => {
      localStorage.clear();
      if (settings) localStorage.setItem(key, JSON.stringify(settings));
    },
    { key: `suite.mock.v1.${scenario}.settings`, settings: scene.settings ?? null },
  );
  await page.reload();
  await page.getByTestId('shell.root').waitFor();
  await page.waitForFunction(() => '__docs' in window);
  if (!scene.home) await leaveHome(page);
}

/**
 * A scene's steps, failing once they've taken SCENE_LIMIT_MS: a step loop that never ends (a paused clock stepped
 * towards a screen that doesn't come) fails its scene instead of holding up the run. Closing the page then ends the
 * steps.
 */
async function withinLimit<T>(scene: Scene, steps: Promise<T>): Promise<T> {
  steps.catch(() => {}); // after the limit, the closed page's error has no one waiting for it
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${scene.name} took over ${SCENE_LIMIT_MS / 1000} s to set up.`)),
      SCENE_LIMIT_MS,
    );
  });
  try {
    return await Promise.race([steps, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Sets up a scene in a new page and writes its pictures; a failure leaves <name>-failed.png beside the folder. */
async function capture(browser: Browser, url: string, scene: Scene): Promise<void> {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    colorScheme: 'light',
    locale: 'en-GB',
    timezoneId: 'UTC',
  });
  page.setDefaultTimeout(60_000);
  let clip: Clip | undefined;
  try {
    await openApp(page, url, scene);
    clip = await withinLimit(
      scene,
      (async () => {
        await scene.run(page);
        return scene.frame ? await frameClip(page, scene.frame) : scene.clip;
      })(),
    );
  } catch (error) {
    // A page stuck in a step may not take a picture either: the failure is what counts.
    await page.screenshot({ path: `${outDir}/../${scene.name}-failed.png`, timeout: 10_000 }).catch(() => {});
    await page.close();
    throw error;
  }
  for (const theme of themes(scene)) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
    await page.waitForTimeout(300); // let transitions settle
    // Without animations: the editor's caret doesn't blink, and transitions end before the picture.
    await page.screenshot({
      path: `${outDir}/${scene.name}-${theme}.png`,
      clip,
      animations: 'disabled',
    });
  }
  await page.close();
  rmSync(`${outDir}/../${scene.name}-failed.png`, { force: true });
}

async function main(): Promise<void> {
  const unknown = only.filter((name) => !SCENES.some((scene) => scene.name === name));
  if (unknown.length > 0) throw new Error(`No scene is called ${unknown.join(', ')}.`);
  const names = SCENES.map((scene) => scene.name);
  const twice = names.filter((name, index) => names.indexOf(name) !== index);
  if (twice.length > 0) throw new Error(`Two scenes are called ${twice.join(', ')}.`);
  mkdirSync(outDir, { recursive: true });
  const server = await createServer({
    configFile: `${appRoot}/vite.config.ts`,
    root: appRoot,
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('The app dev server did not report a URL.');
  const browser = await chromium.launch();
  // A scene that fails twice is reported and the run goes on, so one run finds every failing scene.
  const failed: string[] = [];
  try {
    for (const scene of SCENES) {
      if (only.length > 0 && !only.includes(scene.name)) continue;
      try {
        await capture(browser, url, scene).catch(async (error: unknown) => {
          // On a busy machine a load can miss its timeout (a slow first load, Vite reloading the page): try once more.
          console.log(`↻ ${scene.name}: ${String(error).split('\n')[0]}`);
          await capture(browser, url, scene);
        });
        console.log(`✓ ${scene.name}`);
      } catch (error) {
        console.log(`✗ ${scene.name}: ${String(error).split('\n')[0]}`);
        failed.push(scene.name);
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
  // Keep the old pictures of a failed scene: a full run deletes only after every scene has made its pictures.
  if (failed.length > 0)
    throw new Error(`These scenes failed (see public/<name>-failed.png): ${failed.join(', ')}.`);
  if (only.length === 0) {
    const made = new Set(
      SCENES.flatMap((scene) => themes(scene).map((theme) => `${scene.name}-${theme}.png`)),
    );
    for (const file of readdirSync(outDir)) {
      if (file.endsWith('.png') && !made.has(file)) rmSync(`${outDir}/${file}`);
    }
  }
}

await main();
