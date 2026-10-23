import { suiteError, type ServerChangeRequest, type ServerServiceId } from '@suite/contracts';

import type { AreaModule } from '../area';
import { unsafeValue } from '../templates';

// Services on a Server (deploy Phase 2 plan §3.4, Q3): MySQL, MariaDB, PostgreSQL and Redis from the system's own
// archive, with their distribution's defaults (bound to localhost, root through socket auth, no password made by
// {brand}), and started, stopped or restarted through systemd. A revert never uninstalls (`packagesStay`), and removing
// one keeps its data (`dataStays`).

type ServiceRequest = Extract<ServerChangeRequest, { area: 'service' }>;

/** Each service's package and systemd unit; MySQL isn't in Debian 12's archive. */
const SERVICES: Readonly<Record<ServerServiceId, { pkg: string; unit: string; debian: boolean }>> = {
  mysql: { pkg: 'mysql-server', unit: 'mysql', debian: false },
  mariadb: { pkg: 'mariadb-server', unit: 'mariadb', debian: true },
  postgresql: { pkg: 'postgresql', unit: 'postgresql', debian: true },
  redis: { pkg: 'redis-server', unit: 'redis-server', debian: true },
};

function serviceOf(id: string): (typeof SERVICES)[ServerServiceId] {
  if (!Object.hasOwn(SERVICES, id)) throw unsafeValue('service');
  return SERVICES[id as ServerServiceId];
}

export const services: AreaModule<ServiceRequest> = {
  reads(request) {
    serviceOf(request.service);
    return { paths: [], appUser: false };
  },

  plan({ request, probe }) {
    const { pkg, unit, debian } = serviceOf(request.service);
    const ubuntu = probe.os?.id === 'ubuntu';
    switch (request.action) {
      case 'install':
        if (!ubuntu && !debian)
          throw suiteError(
            'UNSUPPORTED',
            `${request.service} isn’t in ${probe.os?.pretty ?? 'this system'}’s archive`,
            { hint: 'Install MariaDB instead.' },
          );
        return {
          riskClass: 'provision',
          operations: [
            { kind: 'packages', install: [pkg], remove: [], sources: [] },
            { kind: 'command', argv: ['systemctl', 'enable', '--now', unit], why: 'enable' },
          ],
          warnings: ['packagesStay'],
          serverReaches: [ubuntu ? 'archive.ubuntu.com' : 'deb.debian.org'],
        };
      case 'remove':
        return {
          riskClass: 'destructive',
          operations: [{ kind: 'packages', install: [], remove: [pkg], sources: [] }],
          warnings: ['dataStays'],
        };
      default:
        return {
          riskClass: 'execute',
          operations: [{ kind: 'command', argv: ['systemctl', request.action, unit], why: request.action }],
        };
    }
  },
};
