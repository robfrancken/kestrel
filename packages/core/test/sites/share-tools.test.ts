import { describe, expect, it } from 'vitest';

import { lanAddresses, scrubTokens, TUNNELS, tunnelEnv } from '#core/applets/sites/shares/tools';

// The tunnel tools (sites Phase 3 plan §3.4): each one's argv (no token in it, ever), the environment its token goes
// in, the hosts it connects to for the egress ledger, and the public URL read from its output, pattern-checked before
// anything shows it.

describe('the tunnel tools', () => {
  it('cloudflared: a quick tunnel over HTTP/2, never updating itself, to the share listener on loopback', () => {
    expect(TUNNELS.cloudflare.argv(41234, '/data/sites/s1/cloudflare-x.yml')).toEqual([
      'tunnel',
      '--config',
      '/data/sites/s1/cloudflare-x.yml',
      '--no-autoupdate',
      '--protocol',
      'http2',
      '--metrics',
      '127.0.0.1:0',
      '--url',
      'http://127.0.0.1:41234',
    ]);
    expect(TUNNELS.cloudflare.tokenEnv).toBeNull();
    // An empty config of {brand}'s, and no TUNNEL_* variables: never the user's own tunnel settings.
    expect(TUNNELS.cloudflare.config).toBe('');
    expect(TUNNELS.cloudflare.dropEnv?.test('TUNNEL_TOKEN')).toBe(true);
    expect(TUNNELS.cloudflare.dropEnv?.test('PATH')).toBe(false);
  });

  it('cloudflared: reads the trycloudflare URL from its banner, and nothing else', () => {
    const urlIn = TUNNELS.cloudflare.urlIn;
    expect(
      urlIn('2026-10-27T10:00:00Z INF |  https://quiet-river-4821.trycloudflare.com                    |'),
    ).toBe('https://quiet-river-4821.trycloudflare.com/');
    for (const line of [
      'INF Requesting new quick Tunnel on trycloudflare.com...',
      'see https://evil.example/ for details',
      'https://quiet-river.trycloudflare.com.evil.example',
      'http://quiet-river-4821.trycloudflare.com',
      'https://QUIET.trycloudflare.com/?share-key=x',
    ])
      expect(urlIn(line), line).toBeNull();
  });

  it('ngrok: its own config file, the token only in NGROK_AUTHTOKEN, the URL from its started-tunnel line', () => {
    expect(TUNNELS.ngrok.argv(41234, '/data/sites/s1/ngrok-x.yml')).toEqual([
      'http',
      '127.0.0.1:41234',
      '--log',
      'stdout',
      '--log-format',
      'json',
      '--config',
      '/data/sites/s1/ngrok-x.yml',
    ]);
    expect(TUNNELS.ngrok.config).toMatch(/^version: "?3"?$/m);
    expect(TUNNELS.ngrok.config).toMatch(/^\s+web_addr: false$/m);
    expect(TUNNELS.ngrok.config).toMatch(/^\s+update_check: false$/m);
    expect(TUNNELS.ngrok.tokenEnv).toBe('NGROK_AUTHTOKEN');
    const started = JSON.stringify({
      lvl: 'info',
      msg: 'started tunnel',
      obj: 'tunnels',
      addr: 'http://127.0.0.1:41234',
      url: 'https://5d3a-81-2-69-142.ngrok-free.app',
    });
    expect(TUNNELS.ngrok.urlIn(started)).toBe('https://5d3a-81-2-69-142.ngrok-free.app/');
    expect(TUNNELS.ngrok.urlIn(started.replace('https://', 'http://'))).toBeNull();
    expect(TUNNELS.ngrok.urlIn('{"msg":"started tunnel","url":"https://evil.example/x?y"}')).toBeNull();
    expect(TUNNELS.ngrok.urlIn('not json at all https://a.ngrok-free.app')).toBeNull();
  });

  it('Expose: shares the listener, keeps its own token, and names its public HTTPS URL', () => {
    expect(TUNNELS.expose.argv(41234, null)).toEqual(['share', 'http://127.0.0.1:41234']);
    expect(TUNNELS.expose.tokenEnv).toBeNull();
    expect(TUNNELS.expose.urlIn('Public HTTPS:   https://shop-x1.sharedwithexpose.com')).toBe(
      'https://shop-x1.sharedwithexpose.com/',
    );
    expect(TUNNELS.expose.urlIn('Public HTTP:  http://shop-x1.sharedwithexpose.com')).toBeNull();
    // Its table row, with colours.
    expect(
      TUNNELS.expose.urlIn(
        '\u001b[32m│ Public URL      │ https://shop-x1.sharedwithexpose.com          │\u001b[0m',
      ),
    ).toBe('https://shop-x1.sharedwithexpose.com/');
    expect(TUNNELS.expose.urlIn('│ Public URL │ https://evil.example/path │')).toBeNull();
  });

  it('scrubs a token from every line before it is written anywhere', () => {
    const scrub = scrubTokens(['tok-2Xy9AbCdEf']);
    expect(scrub('ERROR: authentication failed for token tok-2Xy9AbCdEf (tok-2Xy9AbCdEf)')).toBe(
      'ERROR: authentication failed for token [token] ([token])',
    );
    expect(scrubTokens([])('nothing to hide')).toBe('nothing to hide');
  });

  it('lists the hosts each tool connects to, for the egress ledger', () => {
    expect(TUNNELS.cloudflare.hosts).toEqual([
      { host: 'api.trycloudflare.com', port: 443, protocol: 'https' },
      { host: 'region1.v2.argotunnel.com', port: 7844, protocol: 'tcp' },
      { host: 'region2.v2.argotunnel.com', port: 7844, protocol: 'tcp' },
    ]);
    expect(TUNNELS.ngrok.hosts).toEqual([{ host: 'connect.ngrok-agent.com', port: 443, protocol: 'tcp' }]);
    expect(TUNNELS.expose.hosts.length).toBeGreaterThan(0);
  });

  it('puts the token in the child’s environment only, over a clean one', () => {
    const env = tunnelEnv({ PATH: '/usr/bin', HOME: '/home/dev' }, TUNNELS.ngrok, 'tok-123');
    expect(env).toMatchObject({ PATH: '/usr/bin', NGROK_AUTHTOKEN: 'tok-123' });
    expect(tunnelEnv({ PATH: '/usr/bin' }, TUNNELS.cloudflare, 'tok-123')).toEqual({ PATH: '/usr/bin' });
  });
});

describe('lanAddresses', () => {
  it('offers this computer’s private IPv4 addresses only', () => {
    expect(
      lanAddresses({
        lo0: [
          { address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0', mac: '', cidr: null },
        ],
        en0: [
          {
            address: '192.168.1.20',
            family: 'IPv4',
            internal: false,
            netmask: '255.255.255.0',
            mac: '',
            cidr: null,
          },
          {
            address: 'fe80::1',
            family: 'IPv6',
            internal: false,
            netmask: 'ffff::',
            mac: '',
            cidr: null,
            scopeid: 4,
          },
        ],
        utun3: [
          {
            address: '100.101.1.2',
            family: 'IPv4',
            internal: false,
            netmask: '255.255.255.255',
            mac: '',
            cidr: null,
          },
        ],
        en7: [
          { address: '10.0.0.5', family: 'IPv4', internal: false, netmask: '255.0.0.0', mac: '', cidr: null },
        ],
      }),
    ).toEqual([
      { name: 'en0', address: '192.168.1.20' },
      { name: 'en7', address: '10.0.0.5' },
    ]);
  });
});
