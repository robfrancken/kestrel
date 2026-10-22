import { handleLayoutMessage, type WorkerReply } from './messages';

// The layout worker (WP 5.8 plan §2.4): a module worker, one per layout, so dagre never blocks the window. It says it is
// ready as soon as it has loaded (runner.ts falls back to the main thread when it doesn't), then answers one request.

const post = (reply: WorkerReply): void => self.postMessage(reply);

self.addEventListener('message', (event: MessageEvent) => post(handleLayoutMessage(event.data)));
post({ type: 'ready' });
