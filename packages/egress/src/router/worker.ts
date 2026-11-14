import { parentPort, workerData } from 'node:worker_threads';

import type { LoopbackListener } from '../loopback';
import { listenShare } from '../share/listener.ts';
import { createCapture } from './capture.ts';
import type { FromRouterWorker, LocalUiRoute, RouterWorkerData, ShareRoute, ToRouterWorker } from './client';
import { listenLocalUi } from './local-ui.ts';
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
// as each opens, fails or reaches its expiry; share keys likewise never go back. #886's follow-up: the local web UI
// listeners too (local-ui.ts), each in front of a port only the core knows. Capture (capture and snapshot design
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

/** A route's listener by id, once open. */
interface Open<R> {
  route: R;
  listener: LoopbackListener | null;
}

/**
 * Listeners by id, one per route (plan §3.4's shares; #886's follow-up's local UIs): `set` opens a new id's, and closes
 * one whose route is gone or changed (a changed one then opens again). Each listener that opens or fails is posted;
 * `listen`'s `gone` drops a listener that closed by itself (a share at its expiry), with the code to post.
 */
function keyedListeners<R extends { id: string }>(options: {
  same(a: R, b: R): boolean;
  listen(route: R, gone: (code: string) => void): Promise<LoopbackListener>;
  opened(id: string, port: number): void;
  failed(id: string, code: string): void;
}) {
  const open = new Map<string, Open<R>>();

  function close(id: string): void {
    const found = open.get(id);
    open.delete(id);
    void found?.listener?.close();
  }

  function start(route: R): void {
    const entry: Open<R> = { route, listener: null };
    open.set(route.id, entry);
    // A route closed or replaced while its listener was opening says nothing more.
    const current = () => open.get(route.id) === entry;
    const gone = (code: string) => {
      if (!current()) return;
      open.delete(route.id);
      options.failed(route.id, code);
    };
    options.listen(route, gone).then(
      (listener) => {
        if (!current()) return void listener.close();
        entry.listener = listener;
        options.opened(route.id, listener.port);
      },
      (error: NodeJS.ErrnoException) => gone(error.code ?? 'UNKNOWN'),
    );
  }

  return {
    set(next: readonly R[]): void {
      const wanted = new Map(next.map((route) => [route.id, route]));
      for (const [id, found] of open) {
        const route = wanted.get(id);
        if (route === undefined || !options.same(route, found.route)) close(id);
      }
      for (const route of wanted.values()) if (!open.has(route.id)) start(route);
    },
    listeners: (): LoopbackListener[] => [...open.values()].flatMap((found) => found.listener ?? []),
  };
}

const shares = keyedListeners<ShareRoute>({
  same: (a, b) =>
    a.bind === b.bind &&
    a.target === b.target &&
    a.shareSecret === b.shareSecret &&
    a.proto === b.proto &&
    a.expiresAt === b.expiresAt &&
    a.capture?.siteId === b.capture?.siteId,
  listen: (route, gone) => listenShare(route, options.pages, () => gone('expired'), capture),
  opened: (id, listenerPort) => post({ type: 'share', id, port: listenerPort }),
  failed: (id, code) => post({ type: 'shareError', id, code }),
});

const localUis = keyedListeners<LocalUiRoute>({
  same: (a, b) => a.port === b.port && a.target === b.target,
  listen: (route) => listenLocalUi(route, options.pages),
  opened: (id, listenerPort) => post({ type: 'localUi', id, port: listenerPort }),
  failed: (id, code) => post({ type: 'localUiError', id, code }),
});

port.on('message', (message: ToRouterWorker) => {
  if (message.type === 'routes') {
    routes = new Map(message.routes.map((route) => [route.host.toLowerCase(), route]));
    // Requests waiting for a site go on once it has a port, or get the stopped page.
    for (const listener of listeners) listener.routesChanged();
  } else if (message.type === 'certs') contexts = secureContexts(message.certs);
  else if (message.type === 'shares') shares.set(message.shares);
  else if (message.type === 'localUis') localUis.set(message.routes);
  else if (message.type === 'capture') capture.setSites(message.sites, message.bodyBytes);
  else if (message.type === 'capturedAck') capture.acked(message.seq);
  // Closing frees the ports and ends every connection; then the thread ends.
  else {
    capture.close();
    const open = [...listeners, ...shares.listeners(), ...localUis.listeners()];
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
