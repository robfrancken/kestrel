import { parentPort, workerData } from 'node:worker_threads';

import type { LoopbackListener } from '../loopback';
import { listenShare } from '../share/listener.ts';
import { createCapture } from './capture.ts';
import type { FromRouterWorker, RouterWorkerData, ShareRoute, ToRouterWorker } from './client';
import {
  listenLoopbackHttp,
  listenLoopbackHttps,
  secureContexts,
  type RouterHooks,
  type RouterListener,
  type RouterRoute,
} from './proxy.ts';

// The router's worker thread (sites Phase 2 plan §3.2), so proxied traffic never blocks the core's RPC. Node runs
// this file directly in tests (type stripping), and electron-vite builds it as the `router-worker` entry for the app,
// so it imports only Node built-ins and local files by their `.ts` name. It imports no @suite/*. Phase 3 (plan §3.2.3):
// with an HTTPS port it also serves TLS, with the leaves the core sends; their keys live only in this thread's
// memory, never in a file or a message back. It also runs the share listeners (plan §3.4) the core asks for, and says
// as each opens, fails or reaches its expiry; share keys likewise never go back. Capture (capture and snapshot design
// §4.2): the requests of the sites whose capture is on go to the core in batches (capture.ts), each body's buffer
// transferred, not copied; the next batch waits until the core has taken the last.

const port = parentPort;
if (!port) throw new Error('The router must run in a worker thread');
const options = workerData as RouterWorkerData;

const post = (message: FromRouterWorker): void => port.postMessage(message);

let routes = new Map<string, RouterRoute>();
let contexts = secureContexts([]);
const listeners: RouterListener[] = [];

// Phase 3 (plan §3.6): a request for a suspended site asks the core to wake it; the hosts served are reported every
// 30 s, for the idle watch.
const served = new Set<string>();
const capture = createCapture({
  post: (batch, transfer) =>
    port.postMessage({ type: 'captured', ...batch } satisfies FromRouterWorker, transfer),
});
const hooks: RouterHooks = {
  wake: (host) => post({ type: 'wake', host }),
  served: (host) => void served.add(host),
  capture,
};
setInterval(() => {
  if (served.size === 0) return;
  post({ type: 'activity', hosts: [...served] });
  served.clear();
}, options.activityMs ?? 30_000);

/** A share's route, and its listener once open. */
interface OpenShare {
  route: ShareRoute;
  listener: LoopbackListener | null;
}
const shares = new Map<string, OpenShare>();

const sameShare = (a: ShareRoute, b: ShareRoute): boolean =>
  a.bind === b.bind &&
  a.target === b.target &&
  a.shareSecret === b.shareSecret &&
  a.proto === b.proto &&
  a.expiresAt === b.expiresAt &&
  a.capture?.siteId === b.capture?.siteId;

function closeShare(id: string): void {
  const open = shares.get(id);
  shares.delete(id);
  void open?.listener?.close();
}

function openShare(route: ShareRoute): void {
  const open: OpenShare = { route, listener: null };
  shares.set(route.id, open);
  // A share closed or replaced while its listener was opening says nothing more.
  const current = () => shares.get(route.id) === open;
  const onExpired = () => {
    if (!current()) return;
    shares.delete(route.id);
    post({ type: 'shareError', id: route.id, code: 'expired' });
  };
  listenShare(route, options.pages, onExpired, capture).then(
    (listener) => {
      if (!current()) return void listener.close();
      open.listener = listener;
      post({ type: 'share', id: route.id, port: listener.port });
    },
    (error: NodeJS.ErrnoException) => {
      if (!current()) return;
      shares.delete(route.id);
      post({ type: 'shareError', id: route.id, code: error.code ?? 'UNKNOWN' });
    },
  );
}

function setShares(next: readonly ShareRoute[]): void {
  const wanted = new Map(next.map((route) => [route.id, route]));
  for (const [id, open] of shares) {
    const route = wanted.get(id);
    if (route === undefined || !sameShare(route, open.route)) closeShare(id);
  }
  for (const route of wanted.values()) if (!shares.has(route.id)) openShare(route);
}

port.on('message', (message: ToRouterWorker) => {
  if (message.type === 'routes') {
    routes = new Map(message.routes.map((route) => [route.host.toLowerCase(), route]));
    // Requests waiting for a site go on once it has a port, or get the stopped page.
    for (const listener of listeners) listener.routesChanged();
  } else if (message.type === 'certs') contexts = secureContexts(message.certs);
  else if (message.type === 'shares') setShares(message.shares);
  else if (message.type === 'capture') capture.setSites(message.sites, message.bodyBytes);
  else if (message.type === 'capturedAck') capture.acked(message.seq);
  // Closing frees the ports and ends every connection; then the thread ends.
  else {
    capture.close();
    const open = [...listeners, ...[...shares.values()].flatMap((share) => share.listener ?? [])];
    void Promise.all(open.map((listener) => listener.close())).then(() => process.exit(0));
  }
});

const route = (host: string) => routes.get(host);

/** HTTPS beside HTTP: a port it can't take leaves plain HTTP serving, and says why. */
async function listenHttps(): Promise<Extract<FromRouterWorker, { type: 'listening' }>['https']> {
  if (options.httpsPort === null) return null;
  try {
    const opened = await listenLoopbackHttps(
      options.httpsPort,
      route,
      options.pages,
      (name) => contexts.get(name),
      hooks,
    );
    listeners.push(opened);
    return { port: opened.port };
  } catch (error) {
    return { error: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN' };
  }
}

listenLoopbackHttp(options.port, route, options.pages, hooks).then(
  async (opened) => {
    listeners.push(opened);
    post({ type: 'listening', port: opened.port, https: await listenHttps() });
  },
  // The core ends the thread once it has the code.
  (error: NodeJS.ErrnoException) => post({ type: 'error', code: error.code ?? 'UNKNOWN' }),
);
