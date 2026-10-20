import type { PhpBinary } from './php';

// Local sites design §6.3: how `code` runs in a site's folder with the site's PHP without importing `sites` (applets
// never import each other). `sites` registers a resolver at start-up, as applets register lifecycle hooks
// (onLifecycle), and `code` asks here; with no resolver the answer is null, and `code`'s target is invalid.

export interface SiteTarget {
  php: PhpBinary;
  cwd: string;
  env: Record<string, string>;
}

/** A site by its id (a branch site too), or the site linked to a Project environment. */
export type SiteTargetQuery = { siteId: string } | { projectId: string; environmentKey: string };

/** Null when it knows no such site. */
export type SiteTargetResolver = (query: SiteTargetQuery) => Promise<SiteTarget | null>;

const resolvers = new Set<{ resolve: SiteTargetResolver }>();

/** Registers a resolver; returns the function that unregisters it. */
export function registerSiteTargets(resolver: SiteTargetResolver): () => void {
  const entry = { resolve: resolver };
  resolvers.add(entry);
  return () => {
    resolvers.delete(entry);
  };
}

/** The first answer of the registered resolvers, asked in turn; null when none knows the site, or none is registered. */
export async function resolveSiteTarget(query: SiteTargetQuery): Promise<SiteTarget | null> {
  for (const { resolve } of [...resolvers]) {
    const target = await resolve(query);
    if (target !== null) return target;
  }
  return null;
}
