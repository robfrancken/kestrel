import { describe, expect, it } from 'vitest';

import {
  fingerprintSha256,
  listConfigHosts,
  matchKnownHost,
  openTunnel,
  readOpenSshKnownHosts,
  resolveHops,
  type SshTunnelOptions,
} from '../src';

// WP 0.2 stubs (spec 02 §6.5): the readers return nothing; everything else waits for WP 1.5.
describe('@freetable/ssh stubs', () => {
  it('reads no config hosts and no known hosts', async () => {
    await expect(listConfigHosts()).resolves.toEqual([]);
    await expect(readOpenSshKnownHosts({ path: '/nowhere' })).resolves.toEqual([]);
  });

  it('rejects tunnels and hop resolution with UNSUPPORTED', async () => {
    await expect(openTunnel({} as SshTunnelOptions)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(resolveHops([])).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('throws UNSUPPORTED from the synchronous helpers', () => {
    expect(() => matchKnownHost([], 'h', 22, 'ssh-ed25519', 'AAAA')).toThrow(/WP 1\.5/);
    expect(() => fingerprintSha256('AAAA')).toThrow(/WP 1\.5/);
  });
});
