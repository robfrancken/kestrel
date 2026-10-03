import type { ElectronPortLike, RpcTransport } from '@freetable/rpc';

/** What the main process sends with each window's port (spec 01 §2.4). Must match apps/desktop's hand-over. */
export const WINDOW_PORT_MESSAGE = 'window-port';

/** The core's `process.parentPort`, typed structurally so the core needs no electron import. */
export interface ParentPortLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { data: unknown; ports: ElectronPortLike[] }) => void): unknown;
  off(event: 'message', listener: (event: { data: unknown; ports: ElectronPortLike[] }) => void): unknown;
}

/** The window id the main process sent with a port, or null when the message is not a window-port hand-over. */
export function windowPortMessage(data: unknown): { windowId: string | null } | null {
  if (typeof data !== 'object' || data === null) return null;
  const message = data as { type?: unknown; windowId?: unknown };
  if (message.type !== WINDOW_PORT_MESSAGE) return null;
  return { windowId: typeof message.windowId === 'string' ? message.windowId : null };
}

/** The `main.*` channel over the parent port. Window-port hand-overs share the port; the RPC client ignores them. */
export function parentPortTransport(port: ParentPortLike): RpcTransport {
  return {
    send: (message) => port.postMessage(message),
    onMessage(listener) {
      const handler = (event: { data: unknown }): void => listener(event.data);
      port.on('message', handler);
      return () => port.off('message', handler);
    },
    // The parent port lives as long as the process; the main process ends it by killing the core.
    close: () => undefined,
  };
}
