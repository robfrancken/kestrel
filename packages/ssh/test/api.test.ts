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

// The public entry points (spec 02 §6.5) are wired to their implementations.
describe('@suite/ssh', () => {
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

  it('rejects a tunnel without hops', async () => {
    await expect(openTunnel({ hops: [] } as unknown as SshTunnelOptions)).rejects.toMatchObject({
      code: 'SSH_CONFIG_ERROR',
    });
  });

  it('exposes the known-hosts helpers', () => {
    expect(matchKnownHost([], 'h', 22, 'ssh-ed25519', 'AAAA')).toBe('unknown');
    expect(fingerprintSha256('AAAA')).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  });
});
