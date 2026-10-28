import { suiteError } from '@suite/contracts';
import type { DriverDescriptor, DriverSession, ServerInfo } from '@suite/driver-api';

import { connectPostgres } from './connect';
import { profileNamed, profileOf, profilesFor } from './profiles';
import { postgresInfo } from './profiles/postgres';
import { ADMIN, type PostgresProfile, type ProfileId } from './profiles/types';
import { parsePostgresUrl } from './url';

// The Postgres driver descriptor (spec 02 §7.1, WP 1.1 item 1), built from the engine's profile (WP 5.6 plan §2.1).

export { postgresInfo };

type AdminMethod = (session: DriverSession, ...rest: never[]) => Promise<unknown>;

/** `pick` of every profile when they all share it (undefined too); else `dispatch`, which asks the session's profile. */
function shared<F>(
  profiles: readonly PostgresProfile[],
  pick: (profile: PostgresProfile) => F,
  dispatch: NonNullable<F>,
): F {
  const found = new Set(profiles.map(pick));
  return found.size === 1 ? (found.values().next().value as F) : dispatch;
}

/**
 * The descriptor of the engine `id`, over the profiles detection can pick for it (`profilesFor`). A member they all
 * share is that profile's own; one that differs resolves the session's profile from its server's flavor
 * (`profileOf`), so a PostgreSQL session that detection moved to CockroachDB is served by CockroachDB's. An admin
 * method is declared when any of them has it, and refused with UNSUPPORTED for a session whose profile lacks it (its
 * capabilities don't list the feature either).
 */
export function descriptorFor(
  id: ProfileId,
  profiles: readonly PostgresProfile[] = profilesFor(id),
): DriverDescriptor {
  const own = profileNamed(id, id, profiles);
  const of = (server: ServerInfo | null) => profileOf(server, id, profiles);
  const descriptor: DriverDescriptor = {
    info: own.info,
    parseUrl: parsePostgresUrl,
    createDialect: shared(
      profiles,
      (profile) => profile.dialect,
      (server) => of(server).dialect(server),
    ),
    connect: (params, signal) => connectPostgres(params, signal, id),
    cancel: shared(
      profiles,
      (profile) => profile.cancel,
      (target, connectAux) => of(target.server).cancel(target, connectAux),
    ),
    capabilitiesFor: shared(
      profiles,
      (profile) => profile.capabilitiesFor,
      (server) => of(server).capabilitiesFor(server),
    ),
  };
  for (const key of ADMIN) {
    const method = shared<AdminMethod | undefined>(
      profiles,
      (profile) => profile.admin[key],
      (session, ...rest) => {
        const profile = of(session.server);
        const own = profile.admin[key] as AdminMethod | undefined;
        if (!own)
          return Promise.reject(suiteError('UNSUPPORTED', `${profile.info.displayName} has no ${key}.`));
        return own(session, ...rest);
      },
    );
    if (method) Object.assign(descriptor, { [key]: method });
  }
  return descriptor;
}

export const postgresDescriptor: DriverDescriptor = descriptorFor('postgres');

export const cockroachdbDescriptor: DriverDescriptor = descriptorFor('cockroachdb');

/** Amazon Redshift's: a preview, not checked against a live cluster until WP 5.6 PR 7. */
export const redshiftDescriptor: DriverDescriptor = descriptorFor('redshift');
