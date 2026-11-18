import { describe, expect, it } from 'vitest';

import {
  isLoopbackHost,
  isNeverReached,
  isNonPublic,
  loopbackAddress,
  originRefuser,
} from '../src/browse/address';

// Which addresses the review window's proxy reaches (review Phase 3 plan §3.1.4, review focus 2; security review of
// #365, notes for PR 7). An IPv6 address that carries an IPv4 one is judged as that IPv4 address, in every form a
// host or a NAT64 gateway would reach it by.

const METADATA_FORMS = [
  '169.254.169.254',
  '::ffff:169.254.169.254', // IPv4-mapped
  '[::ffff:a9fe:a9fe]', // the same, in hex and brackets
  '::169.254.169.254', // IPv4-compatible
  '::ffff:0:169.254.169.254', // IPv4-translated
  '64:ff9b::169.254.169.254', // NAT64
  '64:ff9b::a9fe:a9fe',
  '2002:a9fe:a9fe::1', // 6to4
];

describe('isNeverReached', () => {
  it.each(METADATA_FORMS)('refuses the metadata address as %s', (address) => {
    expect(isNeverReached(address)).toBe(true);
  });

  it.each([
    '0.0.0.0',
    '::',
    '[::]',
    '::0.0.0.0',
    '::ffff:0.0.0.0',
    'fe80::1',
    'fe80::1%en0',
    'ff02::1',
    '224.0.0.1',
  ])('refuses the unspecified, link-local or multicast %s', (address) =>
    expect(isNeverReached(address)).toBe(true),
  );

  it.each(['fd00:ec2::254', '[fd00:ec2::254]', '100.100.100.200'])(
    'refuses the cloud metadata address %s',
    (address) => expect(isNeverReached(address)).toBe(true),
  );

  it('refuses the local-use NAT64 prefix, whose IPv4 address can sit anywhere', () => {
    expect(isNeverReached('64:ff9b:1:a9fe:a900:fe00::')).toBe(true);
  });

  it.each(['203.0.113.10', '192.168.1.20', '10.0.0.5', '::1', '2001:db8::1', '64:ff9b::cb00:710a'])(
    'reaches %s by its literal',
    (address) => expect(isNeverReached(address)).toBe(false),
  );
});

describe('isNonPublic', () => {
  it.each([
    ...METADATA_FORMS,
    '127.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    '::127.0.0.1',
    '::ffff:0:10.0.0.5',
    '64:ff9b::192.168.1.4',
    '2002:c0a8:0104::1',
    '10.0.0.5',
    '100.64.0.1',
    'fd12:3456::1',
    'not-an-address',
  ])('refuses a name resolving to %s', (address) => expect(isNonPublic(address)).toBe(true));

  it.each(['203.0.113.10', '2001:db8::1', '64:ff9b::203.0.113.10', '::ffff:203.0.113.10'])(
    'lets a name resolve to %s',
    (address) => expect(isNonPublic(address)).toBe(false),
  );
});

describe('loopback', () => {
  it.each([
    'localhost',
    'pr-1.shop.localhost',
    'shop.test',
    '127.0.0.1',
    '127.1.2.3',
    '::1',
    '[::1]',
    '0:0:0:0:0:0:0:1',
    '[0:0::1]',
    '::0.0.0.1',
    '::ffff:127.0.0.1',
  ])('reads %s as loopback', (host) => expect(isLoopbackHost(host)).toBe(true));

  it.each(['localhost.example.com', 'test', 'shop.testing', '128.0.0.1', '0.0.0.0', '::', '::2'])(
    'reads %s as not loopback',
    (host) => expect(isLoopbackHost(host)).toBe(false),
  );

  it('dials a name at 127.0.0.1, and an address carrying an IPv4 one at that one', () => {
    expect(loopbackAddress('pr-1.shop.localhost')).toBe('127.0.0.1');
    expect(loopbackAddress('shop.test')).toBe('127.0.0.1');
    expect(loopbackAddress('127.0.0.2')).toBe('127.0.0.2');
    expect(loopbackAddress('[::1]')).toBe('::1');
    expect(loopbackAddress('64:ff9b::7f00:1')).toBe('127.0.0.1');
  });
});

describe('originRefuser', () => {
  it('refuses a loopback origin at every loopback name and address at its port, and nothing else', () => {
    const refuses = originRefuser([{ host: 'localhost', port: 5173 }]);
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'pr-1.shop.localhost', '::ffff:127.0.0.1'])
      expect(refuses(host, 5173), host).toBe(true);
    expect(refuses('localhost', 5174)).toBe(false);
    expect(refuses('example.com', 5173)).toBe(false);
  });

  it('refuses any other origin by its host and port', () => {
    const refuses = originRefuser([{ host: 'Dev.Example.com', port: 8443 }]);
    expect(refuses('dev.example.com', 8443)).toBe(true);
    expect(refuses('dev.example.com', 443)).toBe(false);
  });
});
