import { describe, expect, it } from 'vitest';

import { endpointOf, mayBeTunnelled } from '../src/endpoint';
import { params, ssl } from './support/params';

// Plan §2.4 (Review Focus 5): which URL each TLS mode and host gives, and what is refused before any request. "Through a
// tunnel" is `ssl.servername` set and different from `host`: the core rewrote `host` to the tunnel's local end.

const TUNNEL_HINT = 'Use TLS mode “disable” to send plain HTTP inside the tunnel, or connect directly.';

const urlOf = (overrides: Parameters<typeof params>[0]) => endpointOf(params(overrides)).baseUrl.href;
const refusal = (overrides: Parameters<typeof params>[0]) => {
  try {
    endpointOf(params(overrides));
  } catch (error) {
    return error as { code: string; message: string; hint?: string };
  }
  throw new Error('expected a refusal');
};

describe('endpointOf: TLS modes and hosts', () => {
  it('disable to loopback sends plain HTTP, directly or through a tunnel', () => {
    for (const host of ['127.0.0.1', '127.8.9.1', 'localhost', '::1'])
      expect(endpointOf(params({ host, ssl: ssl('disable') })).secure).toBe(false);
    expect(urlOf({ host: 'localhost', ssl: ssl('disable') })).toBe('http://localhost:8123/');
    expect(urlOf({ host: '::1', ssl: ssl('disable') })).toBe('http://[::1]:8123/');
    // Through a tunnel, as the core builds it: disable keeps no server name.
    expect(urlOf({ host: '127.0.0.1', port: 40123, ssl: ssl('disable') })).toBe('http://127.0.0.1:40123/');
    // A server name set anyway (an external adapter's) changes nothing for disable.
    expect(urlOf({ host: '127.0.0.1', port: 40123, ssl: ssl('disable', 'db.example.test') })).toBe(
      'http://127.0.0.1:40123/',
    );
  });

  it('disable to any other host is INVALID_INPUT before any request', () => {
    expect(refusal({ host: 'db.example.test', ssl: ssl('disable') })).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'Plain HTTP to ClickHouse is only for a server on this computer or inside an SSH tunnel.',
      hint: 'Choose a TLS mode to use HTTPS.',
    });
    expect(refusal({ host: '10.0.0.5', ssl: ssl('disable') }).code).toBe('INVALID_INPUT');
    expect(refusal({ host: '127.0.0.1.example.test', ssl: ssl('disable') }).code).toBe('INVALID_INPUT');
  });

  it('prefer to a loopback host connected directly sends plain HTTP to 8123', () => {
    expect(urlOf({ host: 'localhost', ssl: ssl('prefer', 'localhost') })).toBe('http://localhost:8123/');
    expect(urlOf({ host: '127.0.0.1', ssl: ssl('prefer', '127.0.0.1') })).toBe('http://127.0.0.1:8123/');
  });

  it('prefer to a remote host is HTTPS on 8443', () => {
    expect(urlOf({ host: 'db.example.test', ssl: ssl('prefer', 'db.example.test') })).toBe(
      'https://db.example.test:8443/',
    );
  });

  it('prefer through a tunnel is UNSUPPORTED with libSQL’s hint: never plain HTTP from the bastion', () => {
    expect(refusal({ host: '127.0.0.1', port: 40123, ssl: ssl('prefer', 'db.example.test') })).toMatchObject({
      code: 'UNSUPPORTED',
      message: 'ClickHouse over HTTPS can’t go through an SSH tunnel yet.',
      hint: TUNNEL_HINT,
    });
  });

  it('require, verify-ca and verify-full through a tunnel are UNSUPPORTED before any request', () => {
    for (const mode of ['require', 'verify-ca', 'verify-full'] as const)
      expect(refusal({ host: '127.0.0.1', port: 40123, ssl: ssl(mode, 'db.example.test') })).toMatchObject({
        code: 'UNSUPPORTED',
        hint: TUNNEL_HINT,
      });
  });

  it('require, verify-ca and verify-full are HTTPS, to remote and loopback hosts alike', () => {
    for (const mode of ['require', 'verify-ca', 'verify-full'] as const) {
      expect(urlOf({ host: 'db.example.test', ssl: ssl(mode, 'db.example.test') })).toBe(
        'https://db.example.test:8443/',
      );
      expect(urlOf({ host: 'localhost', ssl: ssl(mode, 'localhost') })).toBe('https://localhost:8443/');
    }
  });

  it('takes the port given, and brackets an IPv6 host', () => {
    expect(urlOf({ host: 'db.example.test', port: 9440 })).toBe('https://db.example.test:9440/');
    expect(urlOf({ host: '2001:db8::1', ssl: ssl('verify-full', '2001:db8::1') })).toBe(
      'https://[2001:db8::1]:8443/',
    );
    expect(urlOf({ host: '[2001:db8::1]', ssl: ssl('verify-full', '[2001:db8::1]') })).toBe(
      'https://[2001:db8::1]:8443/',
    );
    expect(refusal({ port: 0 }).code).toBe('INVALID_INPUT');
    expect(refusal({ port: 70_000 }).code).toBe('INVALID_INPUT');
  });

  it('refuses a host with a scheme, a path, a user or anything else a URL could carry', () => {
    for (const host of [
      '',
      'https://db.example.test',
      'db/x',
      'u@db',
      'db?x',
      'db#x',
      'db%2f',
      'a b',
      'db\\x',
    ])
      expect(refusal({ host }).code).toBe('INVALID_INPUT');
  });

  it('refuses CA and client-certificate files: the gate’s fetch can’t take them', () => {
    for (const files of [{ ca: 'pem' }, { cert: 'pem' }, { key: 'pem' }])
      expect(refusal({ ssl: { ...ssl('verify-full', 'db.example.test'), ...files } })).toMatchObject({
        code: 'UNSUPPORTED',
        message:
          'ClickHouse connections trust the certificate authorities Node ships. CA and client-certificate files aren’t supported yet.',
      });
  });
});

describe('mayBeTunnelled: when a failed connect gets the HTTP port hint', () => {
  it('is a loopback plain-HTTP connection with a port given: a tunnel’s local end has one', () => {
    expect(mayBeTunnelled(params({ host: '127.0.0.1', port: 40123, ssl: ssl('disable') }))).toBe(true);
    expect(
      mayBeTunnelled(params({ host: '127.0.0.1', port: 40123, ssl: ssl('disable', 'db.example.test') })),
    ).toBe(true);
  });

  it('is never a direct connection: HTTPS to a remote host, or loopback with the port left empty', () => {
    expect(mayBeTunnelled(params())).toBe(false);
    expect(mayBeTunnelled(params({ host: 'localhost', ssl: ssl('disable') }))).toBe(false);
    expect(mayBeTunnelled(params({ host: 'localhost', ssl: ssl('prefer', 'localhost') }))).toBe(false);
  });
});
