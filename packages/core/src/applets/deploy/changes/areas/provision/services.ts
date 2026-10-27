import type { ServerServiceId } from '@suite/contracts';

import type { ModuleInput, ProvisionModule } from './module';

// The database and Redis (deploy Phase 3 plan §3.4, Q3): Phase 2's own `service install`, from Ubuntu's archive with its
// defaults (bound to localhost, root through socket auth, no password made by {brand}). Done once the probe finds it.

function serviceModule(wanted: (input: ModuleInput) => ServerServiceId | null): ProvisionModule {
  return {
    check(input) {
      const service = wanted(input);
      if (service === null) return null;
      const installed = input.probe.services.some((s) => s.id === service && s.installed);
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
