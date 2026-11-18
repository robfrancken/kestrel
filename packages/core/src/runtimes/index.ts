// Runtimes shared by `code` and `sites` (local sites design §6): PHP and Node discovery, wrappers, constraint
// matching, a child's environment, the site-target registry and the claims of runtimes in use. Shared core code: it
// imports no applet.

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
export { claimRuntime, isInsideDir, runtimeClaimed } from './in-use';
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
  personaLogin,
  registerPersonaLogins,
  registerSitePersonas,
  registerSiteTargets,
  registerSiteUrls,
  resolveSiteTarget,
  servingSiteUrl,
  sitePersonas,
  type PersonaLoginQuery,
  type PersonaLoginResolver,
  type SitePersonasResolver,
  type SiteTarget,
  type SiteTargetQuery,
  type SiteTargetResolver,
  type SiteUrlResolver,
} from './site-targets';
