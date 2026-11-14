import type { Persona } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { PhpBinary } from './php';

// Local sites design §6.3: how `code` runs in a site's folder with the site's PHP without importing `sites` (applets
// never import each other). `sites` registers a resolver at start-up, as applets register lifecycle hooks
// (onLifecycle), and `code` asks here; with no resolver the answer is null, and `code`'s target is invalid. Review
// Phase 3 plan §3.1.1: `review`'s window asks here, the same way, where a branch site serves; §3.6: which personas a
// site lists, and a persona's one-time login URL. That URL is a credential: never an RPC result, a log line, a stored
// value or part of an error.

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

/** A site's personas (plan §3.6), ids and labels; null when it knows no such site. */
export type SitePersonasResolver = (siteId: string) => Promise<Persona[] | null>;

/** Who asks for a persona's login: the app window answers the recipe's approval, and cancelling stops the command. */
export interface PersonaLoginQuery {
  siteId: string;
  personaId: string;
  origin: OriginPort;
  signal: AbortSignal;
}

/**
 * The persona's one-time login URL, on the site's serving origin; null when it knows no such site. Rejects INVALID_INPUT
 * (`noPersona`) for a persona the site doesn't list, and TOOL_FAILED (`personaLogin`) when the command gives no URL.
 */
export type PersonaLoginResolver = (query: PersonaLoginQuery) => Promise<string | null>;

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
const personas = resolvers<string, Persona[]>();
const logins = resolvers<PersonaLoginQuery, string>();

/** Registers a resolver; returns the function that unregisters it. */
export const registerSiteTargets = (resolver: SiteTargetResolver): (() => void) => targets.register(resolver);

/** The first answer of the registered resolvers, asked in turn; null when none knows the site, or none is registered. */
export const resolveSiteTarget = (query: SiteTargetQuery): Promise<SiteTarget | null> =>
  targets.resolve(query);

/** Registers a resolver of serving URLs; returns the function that unregisters it. */
export const registerSiteUrls = (resolver: SiteUrlResolver): (() => void) => urls.register(resolver);

/** The site's URL while it serves; null when it doesn't, no resolver knows it, or none is registered. */
export const servingSiteUrl = (siteId: string): Promise<string | null> => urls.resolve(siteId);

/** Registers a resolver of sites' personas; returns the function that unregisters it. */
export const registerSitePersonas = (resolver: SitePersonasResolver): (() => void) =>
  personas.register(resolver);

/** The site's personas; null when no resolver knows it, or none is registered. */
export const sitePersonas = (siteId: string): Promise<Persona[] | null> => personas.resolve(siteId);

/** Registers a resolver of persona logins; returns the function that unregisters it. */
export const registerPersonaLogins = (resolver: PersonaLoginResolver): (() => void) =>
  logins.register(resolver);

/** The persona's login URL; null when no resolver knows the site, or none is registered. */
export const personaLogin = (query: PersonaLoginQuery): Promise<string | null> => logins.resolve(query);
