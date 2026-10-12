// Long-running transfer jobs (spec 01 §4.9).
export { createJobManager, jobSessionKey, type JobManagerDeps, type JobManagerOptions } from './manager';
export { killProcessTree, killTreeOnAbort, spawnInGroup } from './process-tree';
