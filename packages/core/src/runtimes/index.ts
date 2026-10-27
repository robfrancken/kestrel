// Runtimes shared by `code` and `sites` (local sites design §6): PHP and Node discovery, wrappers, constraint
// matching, a child's environment and the site-target registry. Shared core code: it imports no applet.

export { discoverRuntimes, type DiscoveredRuntimes } from './cache';
export { useManagedRuntimes, versionOutput } from './candidates';
export {
  nodeSatisfies,
  phpSatisfies,
  pickNode,
  pickPhp,
  type RuntimePick,
  type RuntimeProblem,
} from './constraints';
export { childEnv, withRuntimePath } from './env';
export { nodeRuntimes, nodeVersion, packageManagerOf } from './node';
export {
  findPhp,
  phpCandidates,
  phpRuntimes,
  phpVersion,
  phpVersionId,
  type PhpBinary,
  type PhpSearch,
} from './php';
export {
  registerSiteTargets,
  resolveSiteTarget,
  type SiteTarget,
  type SiteTargetQuery,
  type SiteTargetResolver,
} from './site-targets';
