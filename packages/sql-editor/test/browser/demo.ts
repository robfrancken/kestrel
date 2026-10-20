/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// The demo harness for the browser specs: a dev server for the spec file that calls demoHarness().

export interface DemoHarness {
  /** Opens the demo with `query` ('?diff=1'); returns the console errors and uncaught exceptions it reports. */
  open(page: Page, query?: string): Promise<string[]>;
}

/** Serves the demo while the calling spec file runs. Call it at the top level of the spec file. */
export function demoHarness(): DemoHarness {
  let server: ViteDevServer | undefined;
  let baseUrl = '';

  test.beforeAll(async () => {
    // Port 0: the OS picks a free port, so parallel worktrees never collide (spec 04 §2.4).
    server = await createServer({
      configFile: fileURLToPath(new URL('../../vite.config.ts', import.meta.url)),
      server: { port: 0 },
      logLevel: 'error',
    });
    await server.listen();
    const url = server.resolvedUrls?.local[0];
    if (!url) throw new Error('The demo dev server did not report a URL.');
    baseUrl = url;
  });

  test.afterAll(async () => {
    await server?.close();
  });

  return {
    async open(page, query = '') {
      const errors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${baseUrl}${query}`);
      return errors;
    },
  };
}
