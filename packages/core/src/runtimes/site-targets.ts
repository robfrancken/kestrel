import type { PhpBinary } from './php';

// Local sites design §6.3: how `code` runs in a site's folder with the site's PHP without importing `sites` (applets
// never import each other). `sites` registers a resolver at start-up, as applets register lifecycle hooks
// (onLifecycle), and `code` asks here; with no resolver the answer is null, and `code`'s target is invalid. Review
// Phase 3 plan §3.1.1: `review`'s window asks here, the same way, where a branch site serves.

export interface SiteTarget {
  php: PhpBinary;
  cwd: string;
  env: Record<string, string>;
}

/** A site by its id (a branch site too), or the site linked to a Project environment. */
export type SiteTargetQuery = { siteId: string } | { projectId: string; environmentKey: string };

/** Null when it knows no such site. */
export type SiteTargetResolver = (query: SiteTargetQuery) => Promise<SiteTarget | null>;

/** A site's URL while it serves, by its id: the one sites shows. Null when it knows no such site, or it doesn't serve. */
export type SiteUrlResolver = (siteId: string) => Promise<string | null>;

/** Resolvers, each registered until the function it returns is called, asked in turn until one answers. */
function resolvers<Q, A>() {
  const entries = new Set<{ resolve: (query: Q) => Promise<A | null> }>();
  return {
    register(resolve: (query: Q) => Promise<A | null>): () => void {
      const entry = { resolve };
      entries.add(entry);
      return () => {
        entries.delete(entry);
      };
    },
    async resolve(query: Q): Promise<A | null> {
      for (const { resolve } of [...entries]) {
        const answer = await resolve(query);
        if (answer !== null) return answer;
      }
      return null;
    },
  };
}

const targets = resolvers<SiteTargetQuery, SiteTarget>();
const urls = resolvers<string, string>();

/** Registers a resolver; returns the function that unregisters it. */
export const registerSiteTargets = (resolver: SiteTargetResolver): (() => void) => targets.register(resolver);

/** The first answer of the registered resolvers, asked in turn; null when none knows the site, or none is registered. */
export const resolveSiteTarget = (query: SiteTargetQuery): Promise<SiteTarget | null> =>
  targets.resolve(query);

/** Registers a resolver of serving URLs; returns the function that unregisters it. */
export const registerSiteUrls = (resolver: SiteUrlResolver): (() => void) => urls.register(resolver);

/** The site's URL while it serves; null when it doesn't, no resolver knows it, or none is registered. */
export const servingSiteUrl = (siteId: string): Promise<string | null> => urls.resolve(siteId);
