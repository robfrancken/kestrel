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
describe('@suite/ssh stubs', () => {
  it('reads no config hosts and no known hosts from missing files', async () => {
    await expect(listConfigHosts({ configPath: '/nowhere/config' })).resolves.toEqual([]);
    await expect(readOpenSshKnownHosts({ path: '/nowhere' })).resolves.toEqual([]);
  });

  it('resolves hops against the given config, with defaults', async () => {
    const [hop] = await resolveHops(
      [{ alias: null, host: 'db.example.com', port: null, user: 'u', auth: 'password', keyFile: null }],
      { configPath: '/nowhere/config' },
    );
    expect(hop).toMatchObject({ host: 'db.example.com', port: 22, user: 'u', auth: 'password' });
    await expect(resolveHops([])).rejects.toMatchObject({ code: 'SSH_CONFIG_ERROR' });
  });

  it('rejects tunnels with UNSUPPORTED', async () => {
    await expect(openTunnel({} as SshTunnelOptions)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('throws UNSUPPORTED from the synchronous helpers', () => {
    expect(() => matchKnownHost([], 'h', 22, 'ssh-ed25519', 'AAAA')).toThrow(/WP 1\.5/);
    expect(() => fingerprintSha256('AAAA')).toThrow(/WP 1\.5/);
  });
});
