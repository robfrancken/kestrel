import { describe, expect, it } from 'vitest';

import { remoteEndpoint } from '#core/util/git-remote';

// Local sites design §4.8: the host `git fetch` reaches, from the remote's URL, for the Network ledger. Host and port
// only; a user name or password in the URL is never kept.

describe('remote endpoints', () => {
  it.each([
    ['https://github.com/acme/shop.git', { host: 'github.com', port: 443, protocol: 'https' }],
    [
      'https://ana:ghp_secret@GitHub.com:8443/acme/shop',
      { host: 'github.com', port: 8443, protocol: 'https' },
    ],
    ['http://git.internal/shop.git', { host: 'git.internal', port: 80, protocol: 'tcp' }],
    ['ssh://git@github.com/acme/shop.git', { host: 'github.com', port: 22, protocol: 'ssh' }],
    ['ssh://git@git.internal:2222/shop.git', { host: 'git.internal', port: 2222, protocol: 'ssh' }],
    ['git+ssh://git@github.com/acme/shop', { host: 'github.com', port: 22, protocol: 'ssh' }],
    ['git@github.com:acme/shop.git', { host: 'github.com', port: 22, protocol: 'ssh' }],
    ['github.com:acme/shop.git', { host: 'github.com', port: 22, protocol: 'ssh' }],
    ['git@[::1]:shop.git', { host: '::1', port: 22, protocol: 'ssh' }],
    ['ssh://git@[2001:db8::1]:2222/shop', { host: '2001:db8::1', port: 2222, protocol: 'ssh' }],
    ['git://git.kernel.org/pub/scm/git/git.git', { host: 'git.kernel.org', port: 9418, protocol: 'tcp' }],
  ])('%s', (url, endpoint) => {
    expect(remoteEndpoint(url)).toEqual(endpoint);
  });

  it.each([
    'file:///Users/me/origin.git',
    '/Users/me/origin.git',
    '../origin.git',
    './origin',
    '~/origin.git',
    'C:\\repos\\origin.git',
    'C:/repos/origin.git',
    'origin',
    '',
  ])('reaches no network for %s', (url) => {
    expect(remoteEndpoint(url)).toBeNull();
  });

  it('refuses a transport it doesn’t know rather than guess', () => {
    expect(() => remoteEndpoint('ext::sh -c touch% /tmp/x')).toThrow();
    expect(() => remoteEndpoint('fd::17')).toThrow();
  });
});
