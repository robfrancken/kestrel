import type { ServerInfo } from '@suite/driver-api';

import { postgresProfile } from './postgres';
import type { PostgresProfile, ProfileId } from './types';

// The registered profiles (WP 5.6 plan §2.1). PRs 4 and 5 add CockroachDB's and Redshift's.

export const PROFILES: readonly PostgresProfile[] = [postgresProfile];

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
