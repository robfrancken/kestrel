import { createMainServer, type RpcTransport } from '@suite/rpc';

import type { CommandConfirmer } from './confirm-command';
import type { PluginConfirmer } from './confirm-plugin';
import type { ProgramConfirmer } from './confirm-program';
import type { SecretCopier } from './copy-secret';
import type { MainEgress } from './egress';
import type { ReviewWindows } from './review-window';
import type { SecretService } from './secrets';

// The `main.*` API (spec 02 §5.21) the core calls over its parent port. Only the core reaches it: renderers talk to
// the main process through the preload's IPC channels, which have no route to these handlers.

/**
 * Serves `main.*` over `transport`; returns a function that stops serving. Without `confirmCommand`,
 * `main.confirmCommand` answers UNSUPPORTED, so the core approves no pre-connect command; without `confirmProgram`,
 * `main.confirmProgram` does, so no configured program runs; without `reviewWindows`, `main.reviewWindow.*` does;
 * without `copySecret`, `main.copySecret` does, so a key the core made goes nowhere; without `confirmPlugin`,
 * `main.confirmPlugin` does, so no driver installs.
 */
export function serveMainRpc(
  transport: RpcTransport,
  secrets: SecretService,
  egress: Pick<MainEgress, 'ledger'>,
  confirmCommand?: CommandConfirmer,
  confirmProgram?: ProgramConfirmer,
  reviewWindows?: ReviewWindows,
  copySecret?: SecretCopier,
  confirmPlugin?: PluginConfirmer,
): () => void {
  const server = createMainServer({
    handlers: {
      'main.secrets.encrypt': (params) => secrets.encrypt(params),
      'main.secrets.decrypt': (params) => secrets.decrypt(params),
      'main.secrets.status': () => secrets.status(),
      // Suite principles §3.4: the core merges these rows into egress.ledger.
      'main.egress.ledger': () => egress.ledger(),
      // Database 1.x amendment 2: the signal aborts when the core cancels the call or its transport closes (the
      // process exits), closing the dialog.
      ...(confirmCommand && {
        'main.confirmCommand': (params, { signal }) => confirmCommand(params, signal),
      }),
      // ROB-121: the same for a configured program's "Run a program?" box.
      ...(confirmProgram && {
        'main.confirmProgram': (params, { signal }) => confirmProgram(params, signal),
      }),
      // Deploy Phase 4 plan §3.6: push-to-deploy's private key, onto the clipboard and never into a window. Its params
      // name the field `secret`, which the redactors scrub, and nothing here logs it.
      ...(copySecret && { 'main.copySecret': (params) => copySecret(params) }),
      // WP 5.2 plan §3.6: the trust prompt before a driver installs, closed when the core cancels the question.
      ...(confirmPlugin && {
        'main.confirmPlugin': (params, { signal }) => confirmPlugin(params, signal),
      }),
      // Review Phase 3 plan §3.1: the review window. The server logs nothing, and nothing here logs either: open's
      // params carry the proxy password.
      ...(reviewWindows && {
        'main.reviewWindow.open': async (params) => (await reviewWindows.open(params), null),
        'main.reviewWindow.navigate': async (params) => (await reviewWindows.navigate(params), null),
        'main.reviewWindow.allow': (params) => (reviewWindows.allow(params), null),
        'main.reviewWindow.capture': (params) => reviewWindows.capture(params),
        'main.reviewWindow.overlay': async (params) => (await reviewWindows.overlay(params), null),
        'main.reviewWindow.sync': async (params) => (await reviewWindows.sync(params), null),
        'main.reviewWindow.close': (params) => (reviewWindows.close(params), null),
      }),
    },
  });
  const origin = server.connect(transport);
  // What happens in a review window goes to this core, the one that opened it.
  const unlisten = reviewWindows?.listen((change) => server.broadcast('main.reviewWindow.changed', change));
  return () => {
    unlisten?.();
    server.disconnect(origin);
  };
}

/**
 * The core utility process as an RPC transport: its `postMessage` and `message` events (not window ports), and its
 * `exit` as the other side going away.
 */
export interface UtilityProcessLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: () => void): unknown;
  off(event: 'message', listener: (message: unknown) => void): unknown;
  off(event: 'exit', listener: () => void): unknown;
}

export function utilityProcessTransport(child: UtilityProcessLike): RpcTransport {
  return {
    send: (message) => child.postMessage(message),
    onMessage(listener) {
      const handler = (message: unknown): void => listener(message);
      child.on('message', handler);
      return () => child.off('message', handler);
    },
    // The server then aborts the exited core's requests (an open confirmation box closes).
    onClose(listener) {
      const handler = (): void => listener();
      child.on('exit', handler);
      return () => child.off('exit', handler);
    },
    // Restarting the process is the supervisor's business; it serves the next core on a new transport.
    close: () => undefined,
  };
}
