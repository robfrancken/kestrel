import { createMainServer, type RpcTransport } from '@suite/rpc';

import type { CommandConfirmer } from './confirm-command';
import type { MainEgress } from './egress';
import type { SecretService } from './secrets';

// The `main.*` API (spec 02 §5.21) the core calls over its parent port. Only the core reaches it: renderers talk to
// the main process through the preload's IPC channels, which have no route to these handlers.

/**
 * Serves `main.*` over `transport`; returns a function that stops serving. Without `confirmCommand`,
 * `main.confirmCommand` answers UNSUPPORTED, so the core approves no pre-connect command.
 */
export function serveMainRpc(
  transport: RpcTransport,
  secrets: SecretService,
  egress: Pick<MainEgress, 'ledger'>,
  confirmCommand?: CommandConfirmer,
): () => void {
  const server = createMainServer({
    handlers: {
      'main.secrets.encrypt': (params) => secrets.encrypt(params),
      'main.secrets.decrypt': (params) => secrets.decrypt(params),
      'main.secrets.status': () => secrets.status(),
      // Suite principles §3.4: the core merges these rows into egress.ledger.
      'main.egress.ledger': () => egress.ledger(),
      // Database 1.x amendment 2: the signal aborts when the core cancels the call or goes away, closing the dialog.
      ...(confirmCommand && {
        'main.confirmCommand': (params, { signal }) => confirmCommand(params, signal),
      }),
    },
  });
  const origin = server.connect(transport);
  return () => server.disconnect(origin);
}

/** The core utility process as an RPC transport: its `postMessage` and `message` events (not window ports). */
export interface UtilityProcessLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  off(event: 'message', listener: (message: unknown) => void): unknown;
}

export function utilityProcessTransport(child: UtilityProcessLike): RpcTransport {
  return {
    send: (message) => child.postMessage(message),
    onMessage(listener) {
      const handler = (message: unknown): void => listener(message);
      child.on('message', handler);
      return () => child.off('message', handler);
    },
    // The process exiting is the supervisor's business; it serves the next core on a new transport.
    close: () => undefined,
  };
}
