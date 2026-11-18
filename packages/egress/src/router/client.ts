import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { suiteError } from '@suite/contracts';

import type { CaptureBatch, CaptureSite } from './capture';
import type { RouterCert, RouterPages, RouterRoute } from './proxy';

// The core's end of the router's worker thread (sites Phase 2 plan §3.2): starts it, hands it the routes, and says
// when it ended without being asked, so the core can restart it. Phase 3: an optional HTTPS port and the leaves the
// core issues for it (plan §3.2.3), and share listeners (plan §3.4), each forwarding to one site's port. #886's
// follow-up: local web UI listeners (Mailpit's, RustFS's console), each in front of a port only the core knows.

export interface RouterWorkerData {
  port: number;
  /** null: no HTTPS. */
  httpsPort: number | null;
  pages: RouterPages;
  /** How often the hosts served are reported (default 30 s; tests make it short). */
  activityMs?: number;
}

/** One share's listener (plan §3.4): it forwards to one site's port on 127.0.0.1, and nowhere else. */
export interface ShareRoute {
  id: string;
  /** 127.0.0.1 for a tunnel's end, or the private IPv4 address a LAN share picked; anything else is refused. */
  bind: string;
  /** The site's port on 127.0.0.1. */
  target: number;
  /** The share key (32 lowercase hex), or null when the user turned it off. */
  shareSecret: string | null;
  /** What the visitor's browser speaks: https behind a tunnel, http on the LAN. */
  proto: 'http' | 'https';
  /** Epoch ms. The listener closes then by the wall clock, whatever the core does. */
  expiresAt: number;
  /** Record visitors (capture and snapshot design §5.4): the site its visitors' requests are recorded for. */
  capture?: { siteId: string } | null;
}

/**
 * A share's listener opened (its port), couldn't (`error`: `notPrivate`, `invalid`, `expired` or Node's code, such as
 * EADDRNOTAVAIL when the address is gone), or closed at its expiry (`expired`).
 */
export type ShareEvent = { id: string; port: number } | { id: string; error: string };

/**
 * A local web UI's listener (#886's follow-up): the router serves the UI's advertised `port` on 127.0.0.1 and forwards
 * to `target`, the loopback port the UI listens on, which only the core knows. Only a Host of 127.0.0.1:<port> or
 * localhost:<port> passes, so a page that rebinds its DNS to 127.0.0.1 can't read the UI.
 */
export interface LocalUiRoute {
  id: string;
  port: number;
  target: number;
}

/** A local UI's listener opened (its port), or couldn't (`error`: `invalid`, or Node's code, such as EADDRINUSE). */
export type LocalUiEvent = { id: string; port: number } | { id: string; error: string };

/** Core → worker. */
export type ToRouterWorker =
  | { type: 'routes'; routes: RouterRoute[] }
  | { type: 'certs'; certs: RouterCert[] }
  | { type: 'shares'; shares: ShareRoute[] }
  | { type: 'localUis'; routes: LocalUiRoute[] }
  /** Capture (capture and snapshot design §4.2): each site's mode, and how much of a body is kept. */
  | { type: 'capture'; sites: CaptureSite[]; bodyBytes: number }
  /** The core took batch `seq`: the next may go. */
  | { type: 'capturedAck'; seq: number }
  | { type: 'close' };
/**
 * Worker → core. `code` is Node's error code (EADDRINUSE, EACCES…) when listening failed. `https` is null without an
 * HTTPS port, else its port or why it couldn't listen (HTTP serves either way). `share` and `shareError` are a share
 * listener's ShareEvent.
 */
export type FromRouterWorker =
  | { type: 'listening'; port: number; https: { port: number } | { error: string } | null }
  | { type: 'error'; code: string }
  | { type: 'share'; id: string; port: number }
  | { type: 'shareError'; id: string; code: string }
  | { type: 'localUi'; id: string; port: number }
  | { type: 'localUiError'; id: string; code: string }
  /** Phase 3 (plan §3.6): the hosts served since the last report, and a request waiting for a suspended site. */
  | { type: 'activity'; hosts: string[] }
  | { type: 'wake'; host: string }
  /** The records finished since the last batch, and the whole records shed, by site. */
  | ({ type: 'captured' } & CaptureBatch);

export interface LoopbackRouter {
  readonly port: number;
  /** The HTTPS port, or null without HTTPS or when it couldn't listen (`httpsError` says why). */
  readonly httpsPort: number | null;
  readonly httpsError: string | null;
  /** Replaces every route. It takes effect in the worker shortly after. */
  setRoutes(routes: readonly RouterRoute[]): void;
  /** Replaces every leaf HTTPS serves. A leaf that doesn't parse is left out. */
  setCerts(certs: readonly RouterCert[]): void;
  /**
   * Replaces every share listener: a new id opens one, and an id that is gone or changed closes its listener, ending
   * its connections (a changed one then opens again, on a new port). Each outcome comes to onShare.
   */
  setShares(shares: readonly ShareRoute[]): void;
  /** Called as each share's listener opens, fails to open, or closes at its expiry. */
  onShare(listener: (event: ShareEvent) => void): void;
  /** Replaces every local UI listener: a new id opens one, and an id that is gone or changed closes its listener. */
  setLocalUis(routes: readonly LocalUiRoute[]): void;
  /** Called as each local UI's listener opens or fails to open. */
  onLocalUi(listener: (event: LocalUiEvent) => void): void;
  /** Every 30 s, the hosts the router forwarded requests to since the last time (none: not called). */
  onActivity(listener: (hosts: string[]) => void): void;
  /** A request is waiting for the suspended site at `host`: start it, and give its route a port. */
  onWake(listener: (host: string) => void): void;
  /** Replaces every site's capture mode; `bodyBytes` is how much of each body is kept (`capture.bodyKiB`). */
  setCapture(sites: readonly CaptureSite[], bodyBytes: number): void;
  /**
   * Each batch of records, raw: the core redacts them before anything is stored. The batch counts as taken once the
   * listeners return; until then the worker sends no other, and sheds past its budget.
   */
  onCaptured(listener: (batch: Omit<CaptureBatch, 'seq'>) => void): void;
  /** Called once when the worker ends without close(): with the error that ended it, if any. */
  onExit(listener: (error: Error | null) => void): void;
  /** Frees the port, ends every connection and the thread. Safe to call again. */
  close(): Promise<void>;
}

/** The file the app's build makes from worker.ts (electron-vite entry `router-worker`). */
const BUILT_WORKER = 'router-worker.js';
/** How long close() waits for the worker to end by itself. */
const CLOSE_GRACE_MS = 2_000;

/**
 * Where the worker's code is. In the app this module is bundled into `out/main` (possibly a chunk folder below it)
 * next to `router-worker.js`; in tests it is the TypeScript source, which Node runs directly.
 */
function workerFile(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const folder of [here, dirname(here)]) {
    const built = join(folder, BUILT_WORKER);
    if (existsSync(built)) return built;
  }
  return join(here, 'worker.ts');
}

function failedToListen(port: number, code: string) {
  const inUse = code === 'EADDRINUSE' || code === 'EACCES';
  return suiteError('IO_ERROR', `The router could not listen on port ${port} (${code})`, {
    data: inUse ? { reason: 'routerPortInUse', port, code } : { port, code },
  });
}

/**
 * Starts the router on a worker thread, on 127.0.0.1 (and [::1]) at `port`, with no routes yet. Rejects with
 * `IO_ERROR` (`routerPortInUse` when the port is taken or needs admin rights), or `INTERNAL` when the thread fails.
 */
export function startLoopbackRouter(options: {
  port: number;
  /** Also serve HTTPS here (0 picks a free port). */
  httpsPort?: number;
  pages: RouterPages;
  workerFile?: string;
  /** How often the hosts served are reported (default 30 s). */
  activityMs?: number;
}): Promise<LoopbackRouter> {
  const data: RouterWorkerData = {
    port: options.port,
    httpsPort: options.httpsPort ?? null,
    pages: options.pages,
    ...(options.activityMs === undefined ? {} : { activityMs: options.activityMs }),
  };
  const worker = new Worker(options.workerFile ?? workerFile(), { workerData: data });
  const send = (message: ToRouterWorker): void => worker.postMessage(message);

  let failure: Error | null = null;
  let closing = false;
  const listeners: ((error: Error | null) => void)[] = [];
  const shareListeners: ((event: ShareEvent) => void)[] = [];
  const localUiListeners: ((event: LocalUiEvent) => void)[] = [];
  const activityListeners: ((hosts: string[]) => void)[] = [];
  const wakeListeners: ((host: string) => void)[] = [];
  const captureListeners: ((batch: Omit<CaptureBatch, 'seq'>) => void)[] = [];
  worker.on('error', (error: Error) => {
    failure = error;
  });
  worker.on('message', (message: FromRouterWorker) => {
    let event: ShareEvent | null = null;
    if (message.type === 'share') event = { id: message.id, port: message.port };
    else if (message.type === 'shareError') event = { id: message.id, error: message.code };
    if (event !== null) for (const listener of shareListeners) listener(event);
    let ui: LocalUiEvent | null = null;
    if (message.type === 'localUi') ui = { id: message.id, port: message.port };
    else if (message.type === 'localUiError') ui = { id: message.id, error: message.code };
    if (ui !== null) for (const listener of localUiListeners) listener(ui);
    if (message.type === 'activity') for (const listener of activityListeners) listener([...message.hosts]);
    if (message.type === 'wake') for (const listener of wakeListeners) listener(message.host);
    if (message.type === 'captured') {
      const { records, dropped } = message;
      try {
        for (const listener of captureListeners)
          try {
            listener({ records, dropped });
          } catch {
            // One listener's failure stops neither the others nor the batch being taken.
          }
      } finally {
        // Without it the worker sends no other batch, and sheds every record until a restart.
        send({ type: 'capturedAck', seq: message.seq });
      }
    }
  });
  const exited = new Promise<void>((resolve) =>
    worker.once('exit', () => {
      if (!closing) for (const listener of listeners) listener(failure);
      resolve();
    }),
  );

  const router = (port: number, https: { port: number } | { error: string } | null): LoopbackRouter => ({
    port,
    httpsPort: https !== null && 'port' in https ? https.port : null,
    httpsError: https !== null && 'error' in https ? https.error : null,
    setRoutes: (routes) => send({ type: 'routes', routes: [...routes] }),
    setCerts: (certs) =>
      send({ type: 'certs', certs: certs.map(({ names, cert, key }) => ({ names: [...names], cert, key })) }),
    setShares: (shares) =>
      send({
        type: 'shares',
        shares: shares.map(({ id, bind, target, shareSecret, proto, expiresAt, capture }) => ({
          id,
          bind,
          target,
          shareSecret,
          proto,
          expiresAt,
          capture: capture ? { siteId: capture.siteId } : null,
        })),
      }),
    setCapture: (sites, bodyBytes) =>
      send({
        type: 'capture',
        sites: sites.map(({ siteId, hosts, mode }) => ({ siteId, hosts: [...hosts], mode })),
        bodyBytes,
      }),
    onCaptured: (listener) => void captureListeners.push(listener),
    onShare: (listener) => void shareListeners.push(listener),
    setLocalUis: (routes) =>
      send({ type: 'localUis', routes: routes.map(({ id, port, target }) => ({ id, port, target })) }),
    onLocalUi: (listener) => void localUiListeners.push(listener),
    onActivity: (listener) => void activityListeners.push(listener),
    onWake: (listener) => void wakeListeners.push(listener),
    onExit: (listener) => void listeners.push(listener),
    async close() {
      closing = true;
      send({ type: 'close' });
      const timer = setTimeout(() => void worker.terminate(), CLOSE_GRACE_MS);
      await exited;
      clearTimeout(timer);
    },
  });

  return new Promise<LoopbackRouter>((resolve, reject) => {
    // Once the router is handed out, this rejection changes nothing.
    void exited.then(() =>
      reject(
        suiteError(
          'INTERNAL',
          `The router's worker ended before listening${failure ? `: ${failure.message}` : ''}`,
        ),
      ),
    );
    worker.once('message', (message: FromRouterWorker) => {
      if (message.type === 'listening') return resolve(router(message.port, message.https ?? null));
      closing = true;
      void worker.terminate();
      reject(failedToListen(options.port, message.type === 'error' ? message.code : 'UNKNOWN'));
    });
  });
}
