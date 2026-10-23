import { suiteError, type ServerChangeRequest, type ServerServiceId } from '@suite/contracts';

import type { AreaModule } from '../area';
import { unsafeValue } from '../templates';

// Services on a Server (deploy Phase 2 plan §3.4, Q3): MySQL, MariaDB, PostgreSQL and Redis from the system's own
// archive, with their distribution's defaults (bound to localhost, root through socket auth, no password made by
// {brand}), and started, stopped or restarted through systemd. A revert never uninstalls (`packagesStay`), and removing
// one keeps its data (`dataStays`). MySQL's and PostgreSQL's packages are metapackages: removing one alone leaves the
// server running, so remove takes the package that holds the server too (review of #292).

type ServiceRequest = Extract<ServerChangeRequest, { area: 'service' }>;

/** Each service's package and systemd unit; MySQL isn't in Debian 12's archive. */
const SERVICES: Readonly<Record<ServerServiceId, { pkg: string; unit: string; debian: boolean }>> = {
  mysql: { pkg: 'mysql-server', unit: 'mysql', debian: false },
  mariadb: { pkg: 'mariadb-server', unit: 'mariadb', debian: true },
  postgresql: { pkg: 'postgresql', unit: 'postgresql', debian: true },
  redis: { pkg: 'redis-server', unit: 'redis-server', debian: true },
};

/**
 * The package that holds each server where the service's own is a metapackage, on each system server changes support
 * (plan.ts refuses any other): Ubuntu 24.04's and Debian 12's archives.
 */
const SERVER_PACKAGES: Readonly<Partial<Record<ServerServiceId, Readonly<Record<string, string>>>>> = {
  mysql: { 'ubuntu 24.04': 'mysql-server-8.0' },
  postgresql: { 'ubuntu 24.04': 'postgresql-16', 'debian 12': 'postgresql-15' },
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
      case 'remove': {
        if (!ubuntu && !debian)
          throw suiteError(
            'UNSUPPORTED',
            `${request.service} isn’t in ${probe.os?.pretty ?? 'this system'}’s archive`,
            { hint: 'Remove it the way it was installed.' },
          );
        const server = SERVER_PACKAGES[request.service]?.[`${probe.os?.id ?? ''} ${probe.os?.version ?? ''}`];
        return {
          riskClass: 'destructive',
          operations: [
            { kind: 'packages', install: [], remove: server ? [pkg, server] : [pkg], sources: [] },
          ],
          warnings: ['dataStays'],
        };
      }
      default:
        return {
          riskClass: 'execute',
          operations: [{ kind: 'command', argv: ['systemctl', request.action, unit], why: request.action }],
        };
    }
  },
};
