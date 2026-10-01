/** IPC channel the preload uses to ask the main process for a core port. */
export const CONNECT_CORE_CHANNEL = 'freetable:connect-core';
/** IPC channel the main process uses to hand the preload its end of the port. */
export const CORE_PORT_CHANNEL = 'freetable:core-port';
/** window.postMessage type the preload uses to pass the port into the page. */
export const CORE_PORT_MESSAGE = 'freetable:core-port';
/** Message type the main process sends to the core with a window's port. */
export const WINDOW_PORT_MESSAGE = 'window-port';

export interface Ping {
  type: 'ping';
}

export interface Pong {
  type: 'pong';
  core: string;
  sqlite: string;
}

function hasType(value: unknown, type: string): value is { type: string } {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === type;
}

export function isPing(value: unknown): value is Ping {
  return hasType(value, 'ping');
}

export function isPong(value: unknown): value is Pong {
  if (!hasType(value, 'pong')) return false;
  const candidate = value as { core?: unknown; sqlite?: unknown };
  return typeof candidate.core === 'string' && typeof candidate.sqlite === 'string';
}

export function isWindowPortMessage(value: unknown): boolean {
  return hasType(value, WINDOW_PORT_MESSAGE);
}
