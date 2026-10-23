import { parentPort, workerData } from 'node:worker_threads';

import type { LoopbackListener } from '../loopback';
import type { FromRouterWorker, RouterWorkerData, ToRouterWorker } from './client';
import { listenLoopbackHttp, type RouterRoute } from './proxy.ts';

// The router's worker thread (sites Phase 2 plan §3.2), so proxied traffic never blocks the core's RPC. Node runs
// this file directly in tests (type stripping), and electron-vite builds it as the `router-worker` entry for the app,
// so it imports only Node built-ins and local files by their `.ts` name. It holds no secret and imports no @suite/*.

const port = parentPort;
if (!port) throw new Error('The router must run in a worker thread');
const options = workerData as RouterWorkerData;

const post = (message: FromRouterWorker): void => port.postMessage(message);

let routes = new Map<string, RouterRoute>();
let listener: LoopbackListener | null = null;

port.on('message', (message: ToRouterWorker) => {
  if (message.type === 'routes')
    routes = new Map(message.routes.map((route) => [route.host.toLowerCase(), route]));
  // Closing frees the port and ends every connection; then the thread ends.
  else void listener?.close().then(() => process.exit(0));
});

listenLoopbackHttp(options.port, (host) => routes.get(host), options.pages).then(
  (opened) => {
    listener = opened;
    post({ type: 'listening', port: opened.port });
  },
  // The core ends the thread once it has the code.
  (error: NodeJS.ErrnoException) => post({ type: 'error', code: error.code ?? 'UNKNOWN' }),
);
