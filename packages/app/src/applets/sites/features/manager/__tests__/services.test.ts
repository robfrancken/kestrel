import type { SiteService, SiteServices } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { canAddServices, exposedPorts, needsLanConfirm, startable } from '../composables/services';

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
  exposedUis: [],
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

describe('Add services', () => {
  it('applies to a site with no compose file, and to {brand}’s own with a ready runtime', () => {
    expect(canAddServices(services({ source: { kind: 'none', file: null, sail: false } }))).toBe(true);
    expect(
      canAddServices(services({ source: { kind: 'generated', file: 'compose.yaml', sail: false } })),
    ).toBe(true);
    expect(canAddServices(services())).toBe(false);
    // Hunt 7 S1: a site without a compose file never asks the runtime, so adding is offered and checks it then.
    expect(
      canAddServices(
        services({
          source: { kind: 'none', file: null, sail: false },
          runtime: { tool: null, state: 'notInstalled', version: null },
        }),
      ),
    ).toBe(true);
    expect(
      canAddServices(
        services({
          source: { kind: 'generated', file: 'compose.yaml', sail: false },
          runtime: { tool: 'docker', state: 'daemonDown', version: '2.29.7' },
        }),
      ),
    ).toBe(false);
  });
});
