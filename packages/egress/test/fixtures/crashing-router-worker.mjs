import { parentPort } from 'node:worker_threads';

// A router worker that says it listens, then throws on its first message: what a bug in the real one would do.

parentPort.postMessage({ type: 'listening', port: 1 });
parentPort.on('message', () => {
  throw new Error('The router worker crashed');
});
