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
/**
 * ROB-89, ROB-99: main grants the core the files the user chose, of one kind (`sql` for sqlFiles.*; `read`, `import`, `write`,
 * `folder` for the transfer and import/export methods; `database`, `key` and `project` for saved paths, ROB-121; `sync` for sync's target, WP 5.20), and the core answers once it recorded them. Equal to
 * `FILE_GRANT_MESSAGE`, `FILE_GRANT_RESULT_MESSAGE`, `FILE_GRANT_ACCESS` and `FILE_GRANT_PATHS_MAX` in `@suite/core` (a
 * test keeps them equal).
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
  // WP 5.20 (2.47.0): a sync target.
  'sync',
  // WP 5.2 (2.48.0): a .suitedriver file to install.
  'plugin',
] as const;
export type FileGrantAccess = (typeof FILE_GRANT_ACCESS)[number];
/** The most paths one grant message carries (the core drops a longer one); main sends more in batches. */
export const FILE_GRANT_PATHS_MAX = 1000;
/** Message the main process sends the core on quit: close connections and exit (WP 1.8 item 2). */
export const SHUTDOWN_MESSAGE = 'shutdown';
/** IPC channel the main process uses to tell every window that the core restarted, so it re-handshakes. */
export const CORE_RESTARTED_CHANNEL = 'suite:core-restarted';
/** Test builds only: main asks the core to round-trip a secret through `main.secrets.*`, and the core answers. */
export const TEST_SECRETS_MESSAGE = 'test-secrets';
export const TEST_SECRETS_RESULT_MESSAGE = 'test-secrets-result';
/** Test builds only: main asks the core for its query timings (PERF-3, WP 3.3), and the core answers. */
export const TEST_QUERY_TIMINGS_MESSAGE = 'test-query-timings';
export const TEST_QUERY_TIMINGS_RESULT_MESSAGE = 'test-query-timings-result';

/** The shell's command that asks a window's page whether it may close (close-guard.ts), with `{ reason, insist }`. */
export const CLOSE_WINDOW_COMMAND = 'app.closeWindow';

/** The preload API's IPC channels (spec 02 §10). `invoke` channels answer; the others are one-way. */
export const IPC = {
  openFile: 'suite:dialogs:open-file',
  saveFile: 'suite:dialogs:save-file',
  openDirectory: 'suite:dialogs:open-directory',
  openExternal: 'suite:shell:open-external',
  showItemInFolder: 'suite:shell:show-item-in-folder',
  setMenuModel: 'suite:menu:set-model',
  menuCommand: 'suite:menu:command',
  setAccent: 'suite:window:set-accent',
  setBackground: 'suite:window:set-background',
  setTitle: 'suite:window:set-title',
  newWindow: 'suite:window:new',
  closeWindow: 'suite:window:close',
  /** The page listens for commands: main asks it before the window closes or the app quits (close-guard.ts). */
  commandsReady: 'suite:menu:commands-ready',
  openRequest: 'suite:window:open-request',
  /** The page subscribed to open requests: the main process delivers the ones it queued. */
  openRequestsReady: 'suite:window:open-requests-ready',
  testCrashCore: 'suite:test:crash-core',
  testMetrics: 'suite:test:metrics',
} as const;

/** Arguments the main process passes to each window's preload (webPreferences.additionalArguments). */
export const PRELOAD_ARG = {
  windowId: '--suite-window-id=',
  testBuild: '--suite-test=',
  appVersion: '--suite-app-version=',
} as const;
