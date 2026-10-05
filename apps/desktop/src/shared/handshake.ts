/** IPC channel the preload uses to ask the main process for a core port. */
export const CONNECT_CORE_CHANNEL = 'suite:connect-core';
/** IPC channel the main process uses to hand the preload its end of the port. */
export const CORE_PORT_CHANNEL = 'suite:core-port';
/** window.postMessage type the preload uses to pass the port into the page. */
export const CORE_PORT_MESSAGE = 'suite:core-port';
/**
 * Message type the main process sends to the core with a window's port. Equal to `WINDOW_PORT_MESSAGE` in
 * `@suite/core`; it's repeated here so the main bundle doesn't pull in the core (a test keeps them equal).
 */
export const WINDOW_PORT_MESSAGE = 'window-port';
/** Message the main process sends the core on quit: close connections and exit (WP 1.8 item 2). */
export const SHUTDOWN_MESSAGE = 'shutdown';
/** IPC channel the main process uses to tell every window that the core restarted, so it re-handshakes. */
export const CORE_RESTARTED_CHANNEL = 'suite:core-restarted';
/** Test builds only: main asks the core to round-trip a secret through `main.secrets.*`, and the core answers. */
export const TEST_SECRETS_MESSAGE = 'test-secrets';
export const TEST_SECRETS_RESULT_MESSAGE = 'test-secrets-result';
