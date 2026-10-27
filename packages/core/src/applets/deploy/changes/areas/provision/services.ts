import type { ServerServiceId } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import type { ModuleInput, ProvisionModule } from './module';

// The database and Redis (deploy Phase 3 plan §3.4, Q3): Phase 2's own `service install`, from Ubuntu's archive with its
// defaults (bound to localhost, root through socket auth, no password made by {brand}). Done once the probe finds it.

/** MySQL and MariaDB ship the same files: apt removes one to install the other (review of #343). */
const RIVALS: Partial<Record<ServerServiceId, ServerServiceId>> = { mysql: 'mariadb', mariadb: 'mysql' };
const NAMES: Partial<Record<ServerServiceId, string>> = { mysql: 'MySQL', mariadb: 'MariaDB' };

function serviceModule(wanted: (input: ModuleInput) => ServerServiceId | null): ProvisionModule {
  return {
    check(input) {
      const service = wanted(input);
      if (service === null) return null;
      const has = (id: ServerServiceId | undefined) =>
        input.probe.services.some((s) => s.id === id && s.installed);
      const installed = has(service);
      const rival = RIVALS[service];
      if (!installed && rival !== undefined && has(rival))
        throw refusal(
          'INVALID_INPUT',
          'notManaged',
          `${NAMES[rival]} is installed on ${input.server.name}: installing ${NAMES[service]} beside it would remove it`,
          `Keep ${NAMES[rival]} (choose it in the profile), or remove it from the Server page first.`,
        );
      return {
        found: installed ? `${service} installed` : `No ${service}`,
        done: installed,
        requests: [{ area: 'service', service, action: 'install' }],
      };
    },
  };
}

export const database = serviceModule(({ profile }) =>
  profile.database === 'none' ? null : profile.database,
);
export const redis = serviceModule(({ profile }) => (profile.redis ? 'redis' : null));
