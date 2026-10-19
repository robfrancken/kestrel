import type { ElectronPortLike, RpcTransport } from '@suite/rpc';

/** What the main process sends with each window's port (spec 01 §2.4). Must match apps/desktop's hand-over. */
export const WINDOW_PORT_MESSAGE = 'window-port';

/**
 * ROB-89: main grants the core the SQL files the user chose (its open and save dialogs' results, the .sql files the OS
 * opened with the app), and waits for the answer before the renderer gets the paths. Only the main process can post on
 * the parent port. Must match apps/desktop's shared/handshake.ts.
 */
export const SQL_FILE_GRANT_MESSAGE = 'sql-file-grant';
export const SQL_FILE_GRANT_RESULT_MESSAGE = 'sql-file-grant-result';

/** The most paths one grant message carries; main sends more in batches. A longer one is dropped. */
export const SQL_FILE_GRANT_PATHS_MAX = 1000;

/** A grant message's id and paths, or null when the message is not a valid one. */
export function sqlFileGrantMessage(data: unknown): { id: number; paths: string[] } | null {
  if (typeof data !== 'object' || data === null) return null;
  const message = data as { type?: unknown; id?: unknown; paths?: unknown };
  if (message.type !== SQL_FILE_GRANT_MESSAGE || typeof message.id !== 'number') return null;
  const { paths } = message;
  if (!Array.isArray(paths) || paths.length > SQL_FILE_GRANT_PATHS_MAX) return null;
  if (!paths.every((entry): entry is string => typeof entry === 'string')) return null;
  return { id: message.id, paths };
}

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
