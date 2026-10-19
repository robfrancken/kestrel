// @suite/core: the core process (spec 01 §2.2). apps/desktop's core-entry calls startCore().
export { startCore } from './start';
export type { CoreHandle, StartCoreOptions } from './start';
export {
  SQL_FILE_GRANT_MESSAGE,
  SQL_FILE_GRANT_PATHS_MAX,
  SQL_FILE_GRANT_RESULT_MESSAGE,
  WINDOW_PORT_MESSAGE,
} from './server/ports';
export { enableQueryTimings, queryTimings } from './runtime/query/test-timings';
export type { QueryTiming } from './runtime/query/test-timings';
export type { ParentPortLike } from './server/ports';
export { defineHandlers, pendingHandlers } from './server/handlers';
export type { CoreHandler, CoreHandlerMap, HandlerContext } from './server/handlers';
export { createFileLogger, silentLogger } from './server/logger';
export type { LogLevel } from './server/logger';
export { createMemoryStore } from './store/memory';
export type { MemoryStoreOptions } from './store/memory';
export type { AppStore } from './store/types';
export { notImplemented } from './services';
export type * from './services';
