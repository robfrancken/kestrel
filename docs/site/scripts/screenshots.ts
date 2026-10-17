import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { chromium, type Page } from 'playwright';
import { createServer } from 'vite';

// The docs site's screenshots (WP 3.5): the app in a browser against the mock core (`pnpm dev:web`'s setup, the
// `default` scenario), each scene in the light and the dark theme, written to public/screenshots/<name>-<theme>.png.
// Run with `pnpm docs:screenshots` and commit the result. Window titles and text come from the app, so the product
// name in them is always the current one.

const appRoot = fileURLToPath(new URL('../../../packages/app', import.meta.url));
const styles = fileURLToPath(new URL('../../../packages/ui-kit/src/styles.css', import.meta.url));
const outDir = fileURLToPath(new URL('../public/screenshots', import.meta.url));
const only = process.argv.slice(2);

const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';

type DocsWindow = Window & {
  __docs: {
    shell: { services: { get(id: 'executionConfirm'): { confirm(request: unknown): Promise<boolean> } } };
  };
};

async function openApp(page: Page, url: string): Promise<void> {
  // Mount the app the way main.ts does, keeping a handle on it so a scene can show the safety dialog that the
  // (not yet merged) query workspace would trigger.
  await page.route(
    (target) => target.pathname === '/' || target.pathname === '/index.html',
    async (route) => {
      const response = await route.fetch();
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
  // On a cold cache the first load waits for Vite to pre-bundle the app's dependencies, which can take minutes.
  await page.goto(`${url}?scenario=default`, { timeout: 300_000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByTestId('shell.root').waitFor();
  await page.waitForFunction(() => '__docs' in window);
  // The app opens on Home; the scenes start from the database applet behind it.
  await page.getByTestId('shell.home').waitFor();
  await page.keyboard.press('ControlOrMeta+Alt+1');
  await page.getByTestId('shell.home').waitFor({ state: 'detached' });
}

async function press(page: Page, testId: string, key = 'Enter'): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press(key);
}

async function typeInto(page: Page, testId: string, text: string): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}

/** Opens Open Anything. It loads with the first Mod+P, and keys typed before its input appears are lost. */
async function showOpenAnything(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await page.getByTestId('openAnything.input').waitFor();
}

/** Opens prod-eu from Open Anything, accepting its SSH host key and typing the password it asks for. */
async function openProdEu(page: Page): Promise<void> {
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

async function newConnectionForm(page: Page): Promise<void> {
  await press(page, 'connections.welcome.new');
  await page.getByTestId('connections.form.body').waitFor();
  await typeInto(page, 'connections.form.name', 'shop-eu');
  await press(page, 'connections.form.color.#7c3aed');
  await page.getByTestId('connections.form.environment').selectOption('production');
  await typeInto(page, 'connections.form.field.host', 'db-eu-private.internal');
  await typeInto(page, 'connections.form.field.database', 'shop');
  await typeInto(page, 'connections.form.field.user', 'shop_rw');
  await typeInto(page, 'connections.form.secret.dbPassword', 'example-password');
}

async function withSsh(page: Page): Promise<void> {
  await newConnectionForm(page);
  await press(page, 'connections.form.ssh.enabled', 'Space');
  await typeInto(page, 'connections.form.ssh.0.host', 'bastion-a.example.com');
  await typeInto(page, 'connections.form.ssh.0.user', 'deploy');
  await press(page, 'connections.form.ssh.add');
  await typeInto(page, 'connections.form.ssh.1.alias', 'bastion-eu');
  await page.getByTestId('connections.form.ssh.summary').scrollIntoViewIfNeeded();
}

const SCENES: Record<string, (page: Page) => Promise<void>> = {
  async welcome(page) {
    await page.getByTestId('connections.welcome').waitFor();
  },
  'connection-form': newConnectionForm,
  'connection-ssh': withSsh,
  async 'test-connection'(page) {
    await withSsh(page);
    await press(page, 'connections.form.test');
    await page.getByTestId('connections.test.result').getByText('Ready').waitFor();
    await page.getByTestId('connections.test.result').scrollIntoViewIfNeeded();
  },
  async explorer(page) {
    await openProdEu(page);
    await page.getByTestId('explorer.tree').waitFor();
  },
  async 'open-anything'(page) {
    await openProdEu(page);
    await showOpenAnything(page);
    await page.keyboard.type('ord');
  },
  async 'safety-confirm'(page) {
    await openProdEu(page);
    void page.evaluate(() => {
      const statement = (index: number, sql: string, kind: string, reasons: string[]) => ({
        index,
        sql,
        start: 0,
        end: sql.length,
        classification: { kind, destructive: reasons.length > 0, reasons, returnsRows: kind === 'read' },
      });
      void (window as unknown as DocsWindow).__docs.shell.services.get('executionConfirm').confirm({
        status: 'needsConfirmation',
        token: 'docs',
        level: 'confirmWrites',
        environment: 'production',
        connectionName: 'prod-eu',
        requireTypedName: true,
        origin: 'editor',
        statements: [
          statement(0, "UPDATE orders SET status = 'shipped' WHERE id = 1042", 'write', []),
          statement(1, 'DELETE FROM sessions', 'write', ['missingWhere', 'deleteAll']),
        ],
      });
    });
    await page.getByTestId('safety.confirm.dialog').waitFor();
  },
  async settings(page) {
    await page.keyboard.press('ControlOrMeta+Comma');
    await page.getByTestId('settings.view').waitFor();
  },
  async history(page) {
    await openProdEu(page);
    await page.keyboard.press('ControlOrMeta+Shift+H');
    await page.getByTestId('history.panel').waitFor();
  },
  async 'import-connections'(page) {
    await page.keyboard.press('ControlOrMeta+K');
    await page.getByTestId('shell.palette.input').fill('import connections from other apps');
    await page.keyboard.press('Enter');
    await page.getByTestId('import-connections.wizard').waitFor();
    await press(page, 'import-connections.source.tableplus');
    await page.getByTestId('import-connections.candidate.tp-2.check').waitFor();
  },
};

async function main(): Promise<void> {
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
  try {
    for (const [name, scene] of Object.entries(SCENES)) {
      if (only.length > 0 && !only.includes(name)) continue;
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
      page.setDefaultTimeout(60_000);
      await openApp(page, url);
      try {
        await scene(page);
      } catch (error) {
        await page.screenshot({ path: `${outDir}/../${name}-failed.png` });
        throw error;
      }
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.evaluate(
          (dark) => document.documentElement.classList.toggle('dark', dark),
          theme === 'dark',
        );
        await page.waitForTimeout(300); // let transitions settle
        await page.screenshot({ path: `${outDir}/${name}-${theme}.png` });
      }
      console.log(`✓ ${name}`);
      await page.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
