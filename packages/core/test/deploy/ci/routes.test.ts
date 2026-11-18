import type { Server, SshHop } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { blocked, jumpsOf, loginOf } from '#core/applets/deploy/ci/routes';

// 2.69.0 (brief 2026-11-14, B3): the jump host logins on the routes of an environment's Servers, as the CI takes them.
// Each login gets one line for the environment, so a bastion in front of several Servers is listed once, its line
// opening a tunnel to each host it leads to. A hop saved by its ssh config name alone is one the CI can't take.

const hop = (host: string | null, user: string | null, extra: Partial<SshHop> = {}): SshHop => ({
  alias: null,
  host,
  port: 22,
  user,
  auth: 'agent',
  keyFile: null,
  ...extra,
});
const server = (id: string, host: string, jumpHosts: SshHop[]): Server =>
  ({ id, name: id, host, port: 22, user: 'deploy', jumpHosts }) as unknown as Server;

describe('push-to-deploy routes', () => {
  it('takes a hop with its host and login, and its port unless an alias may set it', () => {
    expect(loginOf(hop('bastion', 'jump'))).toEqual({ host: 'bastion', port: 22, user: 'jump' });
    expect(loginOf(hop('bastion', 'jump', { port: null }))).toEqual({
      host: 'bastion',
      port: 22,
      user: 'jump',
    });
    expect(loginOf(hop(null, null, { alias: 'bastion' }))).toBeNull();
    expect(loginOf(hop('bastion', null))).toBeNull();
    expect(loginOf(hop('bastion', 'jump', { alias: 'b', port: null }))).toBeNull();
    expect(loginOf(hop('bastion', 'jump', { alias: 'b', port: 2222 }))).toEqual({
      host: 'bastion',
      port: 2222,
      user: 'jump',
    });
  });

  it('lists each login once, in route order, with every host it leads to', () => {
    const bastion = hop('bastion.example.com', 'jump');
    const inner = hop('10.0.0.2', 'relay', { port: 2222 });
    const jumps = jumpsOf([
      server('s1', 'web-1.internal', [bastion, inner]),
      server('s2', 'web-2.internal', [bastion]),
      server('s3', 'web-3.example.com', []),
    ]);
    expect(jumps).toEqual([
      {
        host: 'bastion.example.com',
        port: 22,
        user: 'jump',
        via: { serverId: 's1', hop: 0 },
        ends: [
          { host: '10.0.0.2', port: 2222 },
          { host: 'web-2.internal', port: 22 },
        ],
      },
      {
        host: '10.0.0.2',
        port: 2222,
        user: 'relay',
        via: { serverId: 's1', hop: 1 },
        ends: [{ host: 'web-1.internal', port: 22 }],
      },
    ]);
  });

  it('lists none, and says the CI can’t take the route, when a hop is saved by its alias alone', () => {
    const servers = [server('s1', 'web-1', [hop('bastion', 'jump'), hop(null, null, { alias: 'inner' })])];
    expect(blocked(servers)).toBe(true);
    expect(jumpsOf(servers)).toEqual([]);
    expect(blocked([server('s1', 'web-1', [hop('bastion', 'jump')])])).toBe(false);
  });
});
