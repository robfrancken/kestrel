import type { ElectronPortLike, RpcTransport } from '@suite/rpc';

/** What the main process sends with each window's port (spec 01 §2.4). Must match apps/desktop's hand-over. */
export const WINDOW_PORT_MESSAGE = 'window-port';

/**
 * ROB-89, ROB-99, ROB-121: main grants the core the files the user chose, and waits for the answer before the renderer
 * gets the paths. `sql`: the SQL file dialogs' .sql results and the .sql files the OS opened with the app, for
 * sqlFiles.*; `read`, `import`, `write`, `folder`: what an open, save or directory dialog with `grant` returned, for
 * the transfer and import/export methods (files/path-grants.ts), and `plugin` for plugins.installFile; `database`, `key`, `project`: what a dialog for that
 * purpose returned, and the database files the OS opened with the app, for the saved paths that use them
 * (files/saved-grants.ts). Only the main process can post on the parent port. Must match apps/desktop's
 * shared/handshake.ts.
 */
export const FILE_GRANT_MESSAGE = 'file-grant';
export const FILE_GRANT_RESULT_MESSAGE = 'file-grant-result';
export const FILE_GRANT_ACCESS = [
  'sql',
  'read',
  'import',
  'write',
  'folder',
  'database',
  'key',
  'project',
  // WP 5.20 (2.47.0): a sync target from the directory dialog. Acknowledged and not recorded until sync's PR 6, which
  // gives it a saved path kind.
  'sync',
  // WP 5.2 (2.48.0): a .suitedriver file to install, a path grant for plugins.installFile alone (files/path-grants.ts).
  'plugin',
] as const;
export type FileGrantAccess = (typeof FILE_GRANT_ACCESS)[number];

/** The most paths one grant message carries; main sends more in batches. A longer one is dropped. */
export const FILE_GRANT_PATHS_MAX = 1000;

/** A grant message's id, access and paths, or null when the message is not a valid one. */
export function fileGrantMessage(
  data: unknown,
): { id: number; access: FileGrantAccess; paths: string[] } | null {
  if (typeof data !== 'object' || data === null) return null;
  const message = data as { type?: unknown; id?: unknown; access?: unknown; paths?: unknown };
  if (message.type !== FILE_GRANT_MESSAGE || typeof message.id !== 'number') return null;
  const access = FILE_GRANT_ACCESS.find((known) => known === message.access);
  if (access === undefined) return null;
  const { paths } = message;
  if (!Array.isArray(paths) || paths.length > FILE_GRANT_PATHS_MAX) return null;
  if (!paths.every((entry): entry is string => typeof entry === 'string')) return null;
  return { id: message.id, access, paths };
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
