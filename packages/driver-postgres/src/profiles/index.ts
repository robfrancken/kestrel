import type { ServerInfo } from '@suite/driver-api';

import { cockroachdbProfile } from './cockroachdb';
import { DETECTABLE } from './detect';
import { postgresProfile } from './postgres';
import { redshiftProfile } from './redshift';
import type { PostgresProfile, ProfileId } from './types';

// The registered profiles (WP 5.6 plan §2.1).

export const PROFILES: readonly PostgresProfile[] = [postgresProfile, cockroachdbProfile, redshiftProfile];

/** The registered profiles detection can pick for a session of `engine` (review of #428). */
export const profilesFor = (engine: ProfileId): PostgresProfile[] =>
  PROFILES.filter((profile) => DETECTABLE[engine].includes(profile.id));

/**
 * The profile `id` names, or `fallback`'s without an id. One outside `profiles` throws rather than falling back: never
 * Postgres's in another engine's place, whose SQL rules can be looser (review of #445).
 */
export function profileNamed(
  id: string | null | undefined,
  fallback: ProfileId,
  profiles: readonly PostgresProfile[] = PROFILES,
): PostgresProfile {
  const wanted = id ?? fallback;
  const named = profiles.find((profile) => profile.id === wanted);
  if (!named) throw new Error(`No ${wanted} profile is registered.`);
  return named;
}

/** A session's profile: the one its server's flavor names, or `fallback`'s without a flavor (MySQL's flavorOf). */
export function profileOf(
  server: ServerInfo | null,
  fallback: ProfileId,
  profiles: readonly PostgresProfile[] = PROFILES,
): PostgresProfile {
  return profileNamed(server?.flavor, fallback, profiles);
}
