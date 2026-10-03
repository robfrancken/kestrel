/** IPC channel the preload uses to ask the main process for a core port. */
export const CONNECT_CORE_CHANNEL = 'freetable:connect-core';
/** IPC channel the main process uses to hand the preload its end of the port. */
export const CORE_PORT_CHANNEL = 'freetable:core-port';
/** window.postMessage type the preload uses to pass the port into the page. */
export const CORE_PORT_MESSAGE = 'freetable:core-port';
/**
 * Message type the main process sends to the core with a window's port. Equal to `WINDOW_PORT_MESSAGE` in
 * `@freetable/core`; it's repeated here so the main bundle doesn't pull in the core (a test keeps them equal).
 */
export const WINDOW_PORT_MESSAGE = 'window-port';
