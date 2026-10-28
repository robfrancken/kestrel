import type { ServerInfo } from '@suite/driver-api';

import { cockroachdbProfile } from './cockroachdb';
import { DETECTABLE } from './detect';
import { postgresProfile } from './postgres';
import type { PostgresProfile, ProfileId } from './types';

// The registered profiles (WP 5.6 plan §2.1). PR 5 adds Redshift's.

export const PROFILES: readonly PostgresProfile[] = [postgresProfile, cockroachdbProfile];

/** The registered profiles detection can pick for a session of `engine` (review of #428). */
export const profilesFor = (engine: ProfileId): PostgresProfile[] =>
  PROFILES.filter((profile) => DETECTABLE[engine].includes(profile.id));

/** The registered profile `id` names, else `fallback`'s. */
export function profileNamed(
  id: string | null | undefined,
  fallback: ProfileId,
  profiles: readonly PostgresProfile[] = PROFILES,
): PostgresProfile {
  const named =
    profiles.find((profile) => profile.id === id) ?? profiles.find((profile) => profile.id === fallback);
  // Never Postgres's in another engine's place: its SQL rules can be looser than that engine's.
  if (!named) throw new Error(`No ${fallback} profile is registered.`);
  return named;
}

/** A session's profile: the one its server's flavor names, else `fallback`'s (MySQL's flavorOf). */
export function profileOf(
  server: ServerInfo | null,
  fallback: ProfileId,
  profiles: readonly PostgresProfile[] = PROFILES,
): PostgresProfile {
  return profileNamed(server?.flavor, fallback, profiles);
}
