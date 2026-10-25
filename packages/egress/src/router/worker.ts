import { parentPort, workerData } from 'node:worker_threads';

import type { LoopbackListener } from '../loopback';
import type { FromRouterWorker, RouterWorkerData, ToRouterWorker } from './client';
import { listenLoopbackHttp, listenLoopbackHttps, secureContexts, type RouterRoute } from './proxy.ts';

// The router's worker thread (sites Phase 2 plan §3.2), so proxied traffic never blocks the core's RPC. Node runs
// this file directly in tests (type stripping), and electron-vite builds it as the `router-worker` entry for the app,
// so it imports only Node built-ins and local files by their `.ts` name. It imports no @suite/*. Phase 3 (plan §3.2.3):
// with an HTTPS port it also serves TLS, with the leaves the core sends; their keys live only in this thread's
// memory, never in a file or a message back.

const port = parentPort;
if (!port) throw new Error('The router must run in a worker thread');
const options = workerData as RouterWorkerData;

const post = (message: FromRouterWorker): void => port.postMessage(message);

let routes = new Map<string, RouterRoute>();
let contexts = secureContexts([]);
const listeners: LoopbackListener[] = [];

port.on('message', (message: ToRouterWorker) => {
  if (message.type === 'routes')
    routes = new Map(message.routes.map((route) => [route.host.toLowerCase(), route]));
  else if (message.type === 'certs') contexts = secureContexts(message.certs);
  // Closing frees the ports and ends every connection; then the thread ends.
  else void Promise.all(listeners.map((listener) => listener.close())).then(() => process.exit(0));
});

const route = (host: string) => routes.get(host);

/** HTTPS beside HTTP: a port it can't take leaves plain HTTP serving, and says why. */
async function listenHttps(): Promise<Extract<FromRouterWorker, { type: 'listening' }>['https']> {
  if (options.httpsPort === null) return null;
  try {
    const opened = await listenLoopbackHttps(options.httpsPort, route, options.pages, (name) =>
      contexts.get(name),
    );
    listeners.push(opened);
    return { port: opened.port };
  } catch (error) {
    return { error: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN' };
  }
}

listenLoopbackHttp(options.port, route, options.pages).then(
  async (opened) => {
    listeners.push(opened);
    post({ type: 'listening', port: opened.port, https: await listenHttps() });
  },
  // The core ends the thread once it has the code.
  (error: NodeJS.ErrnoException) => post({ type: 'error', code: error.code ?? 'UNKNOWN' }),
);
