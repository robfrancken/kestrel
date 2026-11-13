import type { SiteService, SiteServices } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  canAddServices,
  envText,
  exposedPorts,
  needsLanConfirm,
  serviceKind,
  startable,
} from '../composables/services';

// The Services tab's rules (local sites design §8, plan §3.4): which ports other computers could reach before a start
// with an old Compose, the .env lines to copy, and when Add services applies.

const service = (name: string, extra: Partial<SiteService> = {}): SiteService => ({
  name,
  image: `${name}:1`,
  state: 'stopped',
  health: null,
  ports: [],
  wanted: true,
  startedHere: false,
  ...extra,
});

const services = (extra: Partial<SiteServices> = {}): SiteServices => ({
  runtime: { tool: 'docker', state: 'ready', version: '2.20.0' },
  source: { kind: 'project', file: 'compose.yaml', sail: false },
  services: [
    service('mysql', {
      ports: [{ hostIp: '0.0.0.0', published: 3306, target: 3306, loopback: false }],
    }),
    service('redis', {
      ports: [{ hostIp: '127.0.0.1', published: 6379, target: 6379, loopback: true }],
    }),
    service('mailpit', {
      wanted: false,
      ports: [{ hostIp: '', published: 8025, target: 8025, loopback: false }],
    }),
  ],
  loopbackOnly: 'unsupported',
  native: [],
  ...extra,
});

describe('ports other computers could reach', () => {
  it('lists every published port not on loopback, for the services a start names', () => {
    expect(exposedPorts(services())).toEqual([
      { service: 'mysql', port: { hostIp: '0.0.0.0', published: 3306, target: 3306, loopback: false } },
      { service: 'mailpit', port: { hostIp: '', published: 8025, target: 8025, loopback: false } },
    ]);
    expect(exposedPorts(services(), ['redis'])).toEqual([]);
    expect(exposedPorts(services(), ['mailpit']).map((entry) => entry.service)).toEqual(['mailpit']);
  });

  it('asks first only when this Compose can’t keep them on loopback', () => {
    expect(needsLanConfirm(services(), startable(services()))).toBe(true);
    expect(needsLanConfirm(services({ loopbackOnly: 'enforced' }))).toBe(false);
    expect(needsLanConfirm(services(), ['redis'])).toBe(false);
  });
});

describe('Start all', () => {
  it('starts the wanted services that are not running', () => {
    const listed = services();
    listed.services[0] = { ...service('mysql'), state: 'running' };
    expect(startable(listed)).toEqual(['redis']);
  });
});

describe('the .env lines', () => {
  it('copies as KEY=value lines, quoting a value that needs it', () => {
    expect(
      envText([
        { key: 'DB_HOST', value: '127.0.0.1' },
        { key: 'DB_PASSWORD', value: '' },
        { key: 'MAIL_FROM_NAME', value: 'Shop app' },
      ]),
    ).toBe('DB_HOST=127.0.0.1\nDB_PASSWORD=\nMAIL_FROM_NAME="Shop app"');
  });
});

describe('Add services', () => {
  it('applies with a ready runtime to a site with no compose file of its own', () => {
    expect(canAddServices(services({ source: { kind: 'none', file: null, sail: false } }))).toBe(true);
    expect(
      canAddServices(services({ source: { kind: 'generated', file: 'compose.yaml', sail: false } })),
    ).toBe(true);
    expect(canAddServices(services())).toBe(false);
    expect(
      canAddServices(
        services({
          source: { kind: 'none', file: null, sail: false },
          runtime: { tool: null, state: 'notInstalled', version: null },
        }),
      ),
    ).toBe(false);
  });
});

// UI design pass v2 (board OutServices): each service's card shows what it is.
describe('a service’s kind', () => {
  it('reads databases, caches, mail and search from the name or image, and anything else as other', () => {
    expect(
      [
        'mysql',
        'mariadb:11',
        'postgres',
        'redis',
        'valkey/valkey',
        'mailpit',
        'axllent/mailpit',
        'meilisearch',
        'soketi',
      ].map(serviceKind),
    ).toEqual(['database', 'database', 'database', 'cache', 'cache', 'mail', 'mail', 'search', 'other']);
  });
});
