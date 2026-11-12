// @suite/core: the core process (spec 01 §2.2). apps/desktop's core-entry calls startCore().
export { startCore } from './start';
export { adoptHostPath, coreTempDir, currentSandbox } from './util/host';
export type { CoreHandle, StartCoreOptions } from './start';
export {
  FILE_GRANT_ACCESS,
  FILE_GRANT_MESSAGE,
  FILE_GRANT_PATHS_MAX,
  FILE_GRANT_RESULT_MESSAGE,
  WINDOW_PORT_MESSAGE,
} from './server/ports';
export { useTestGitHub, useTestGitLab } from './accounts/hosts';
export { enableQueryTimings, queryTimings } from './runtime/query/test-timings';
export type { QueryTiming } from './runtime/query/test-timings';
export type { FileGrantAccess, ParentPortLike } from './server/ports';
export { defineHandlers, pendingHandlers } from './server/handlers';
export type { CoreHandler, CoreHandlerMap, HandlerContext } from './server/handlers';
export { createFileLogger, silentLogger } from './server/logger';
export type { LogLevel } from './server/logger';
export { createMemoryStore } from './store/memory';
export type { MemoryStoreOptions } from './store/memory';
export type { AppStore } from './store/types';
export { notImplemented } from './services';
export type * from './services';
// WP 5.2 (review of #509): the trust prompt's text, as the core counts it; main's box is tested against it.
export { trustPromptBox, type TrustPromptPlugin } from './plugins/registry/trust-text';
// WP 5.2 PR 8: core-entry gives a test build's fake registry key its id.
export { keyIdOf } from './plugins/registry/keys';
