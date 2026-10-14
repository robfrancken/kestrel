/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { createServer } from 'vite';

// The gallery dev server for the browser tests. Port 0: the OS picks a free port, so parallel worktrees never collide
// (spec 04 §2.4).

export interface Gallery {
  url: string;
  close(): Promise<void>;
}

export async function startGallery(): Promise<Gallery> {
  const server = await createServer({
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('The gallery dev server did not report a URL.');
  return { url, close: () => server.close() };
}
