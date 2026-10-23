import {
  SERVER_SERVICE_IDS,
  type Server,
  type ServerChangeRequest,
  type ServerProbe,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { AREAS } from '#core/applets/deploy/changes/areas';
import { services } from '#core/applets/deploy/changes/areas/services';

// Services on a Server (deploy Phase 2 plan §3.4, Q3, PR 12): MySQL, MariaDB, PostgreSQL and Redis from the system's
// own archive, with their distribution's defaults (bound to localhost, root through socket auth, no password made),
// started and stopped through systemd. Removing one removes the package that holds its server, not only a metapackage,
// and keeps its data (`dataStays`).

const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'staging' } as Server;
const ubuntu = { os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' } } as ServerProbe;
const debian = { os: { id: 'debian', version: '12', pretty: 'Debian GNU/Linux 12' } } as ServerProbe;
/** The programs a change set may run (review of #284). */
const PROGRAMS = /^systemctl$/;

type Action = Extract<ServerChangeRequest, { area: 'service' }>['action'];

const plan = (service: string, action: Action, probe = ubuntu) =>
  services.plan({
    request: { area: 'service', service, action } as Extract<ServerChangeRequest, { area: 'service' }>,
    server,
    probe,
    privilege: 'sudo',
    environment: null,
    appUser: null,
    live: new Map(),
  });

const argvs = (service: string, action: Action) =>
  plan(service, action).operations.flatMap((op) => (op.kind === 'command' ? [op.argv] : []));

describe('the services area', () => {
  it('is the service area of the change-set engine, and reads nothing', () => {
    expect(AREAS.service).toBe(services);
    expect(services.reads({ area: 'service', service: 'redis', action: 'start' }, null)).toEqual({
      paths: [],
      appUser: false,
    });
  });

  it.each([
    ['mysql', 'mysql-server', 'mysql'],
    ['mariadb', 'mariadb-server', 'mariadb'],
    ['postgresql', 'postgresql', 'postgresql'],
    ['redis', 'redis-server', 'redis-server'],
  ])('installs %s from the archive as %s, and starts %s', (service, pkg, unit) => {
    expect(plan(service, 'install')).toEqual({
      riskClass: 'provision',
      operations: [
        { kind: 'packages', install: [pkg], remove: [], sources: [] },
        { kind: 'command', argv: ['systemctl', 'enable', '--now', unit], why: 'enable' },
      ],
      warnings: ['packagesStay'],
      serverReaches: ['archive.ubuntu.com'],
    });
  });

  it('removes a service and keeps its data', () => {
    expect(plan('redis', 'remove')).toEqual({
      riskClass: 'destructive',
      operations: [{ kind: 'packages', install: [], remove: ['redis-server'], sources: [] }],
      warnings: ['dataStays'],
    });
  });

  it.each([
    ['mysql', ubuntu, ['mysql-server', 'mysql-server-8.0']],
    ['postgresql', ubuntu, ['postgresql', 'postgresql-16']],
    ['postgresql', debian, ['postgresql', 'postgresql-15']],
    ['mariadb', debian, ['mariadb-server']],
  ] as const)(
    'removes %s’s server package with its metapackage, so the server stops (review of #292)',
    (service, on, remove) => {
      expect(plan(service, 'remove', on).operations).toEqual([
        { kind: 'packages', install: [], remove: [...remove], sources: [] },
      ]);
    },
  );

  it('refuses to remove MySQL on Debian, whose archive has none to remove', () => {
    expect(() => plan('mysql', 'remove', debian)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });

  it.each(['start', 'stop', 'restart'] as const)('%ss a service through systemd', (action) => {
    expect(plan('redis', action)).toEqual({
      riskClass: 'execute',
      operations: [{ kind: 'command', argv: ['systemctl', action, 'redis-server'], why: action }],
    });
  });

  it('installs from Debian’s archive, where MySQL isn’t: MariaDB is', () => {
    expect(plan('mariadb', 'install', debian)).toMatchObject({ serverReaches: ['deb.debian.org'] });
    expect(() => plan('mysql', 'install', debian)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });

  it('runs only allow-listed programs, and refuses a service it doesn’t know', () => {
    for (const service of SERVER_SERVICE_IDS)
      for (const action of ['install', 'remove', 'start', 'stop', 'restart'] as const)
        expect(argvs(service, action).every((argv) => PROGRAMS.test(argv[0] ?? ''))).toBe(true);
    expect(() => plan('memcached', 'install')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field: 'service' } }),
    );
  });
});
