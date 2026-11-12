import type { Site } from '@suite/contracts';

import { childEnv, withRuntimePath, type SiteTargetResolver, type SiteUrlResolver } from '#core/runtimes';
import type { AppStore, SiteRecord } from '#core/store/types';
import type { SiteContext } from './view';

// Local sites design §6.3: how `code` runs in a site's folder with the site's PHP without importing this applet. The
// sites service registers this resolver in the shared registry (runtimes/site-targets.ts); `code` asks it by site id
// or by the Project environment a site is linked to. Review Phase 3 plan §3.1.1: `review`'s window asks there, by site
// id, where a branch site serves.

export function siteTargetResolver(deps: {
  store: Pick<AppStore, 'sites' | 'projectLinks'>;
  context(record: SiteRecord): Promise<SiteContext>;
  platform: NodeJS.Platform;
}): SiteTargetResolver {
  const recordOf = (query: Parameters<SiteTargetResolver>[0]): SiteRecord | null => {
    if ('siteId' in query) return deps.store.sites.get(query.siteId);
    const link = deps.store.projectLinks
      .forProject(query.projectId, query.environmentKey)
      .find((candidate) => candidate.applet === 'sites' && candidate.kind === 'site');
    return link ? deps.store.sites.get(link.targetId) : null;
  };

  return async (query) => {
    const record = recordOf(query);
    if (record === null) return null;
    const php = (await deps.context(record)).php.runtime;
    if (php === null || !php.usable) return null;
    const env = withRuntimePath(childEnv(), [php.binary], deps.platform);
    return {
      php: { binary: php.binary, version: php.version },
      cwd: record.rootPath,
      env: Object.fromEntries(
        Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
    };
  };
}

/** A site's URL while it serves, as its view shows it (the router's, else the direct one); null otherwise. */
export function siteUrlResolver(deps: {
  store: { sites: Pick<AppStore['sites'], 'get'> };
  view(record: SiteRecord): Promise<Pick<Site, 'url'>>;
}): SiteUrlResolver {
  return async (siteId) => {
    const record = deps.store.sites.get(siteId);
    return record === null ? null : (await deps.view(record)).url;
  };
}
