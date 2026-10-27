import {
  PROVISION_KEYS_MAX,
  PROVISION_KEYS_MAX_BYTES,
  PROVISION_LOGIN_KEYS_MAX,
  ProvisionLoginKeySchema,
  ProvisionProfileSchema,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { loginKeys, suggestedKeys } from '#core/applets/deploy/provision/keys';
import { profile } from './fixtures';

// The provisioning login's authorized_keys (deploy Phase 3 plan §3.1): untrusted text from the Server, parsed in the
// core. Every key is listed with the fingerprint `ssh-keygen -lf` prints for it; only a line without options, of an
// allowed type and size, is offered, and the suggestion takes each key once, within the profile's limits.

/** Public halves made with ssh-keygen 9 (the security key's by hand), and what `ssh-keygen -lf` says of each. */
const FIXTURES = [
  [
    'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDydSQgjb8jY22IW7xKP6Wn6HAOGUdlbnYXCPkHWWB81 ed25519@fixture',
    'SHA256:SquzFi2QxDlb5x2q+QvBd66ZiD1BvjCJW/MjVg88zSA',
  ],
  [
    'ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEBe/Etmo4014HwmUpyGbmyZr2Tihynj+O6veQjpS8mPJRzHiqz8I4i+CFOeYJIR6jv5SqA+KjQjYsCYsxmfNgM= ecdsa256@fixture',
    'SHA256:mrWhs2ZT3T9x2ukxl9vIEitVSruDG/5xWso5eS8ikHY',
  ],
  [
    'ecdsa-sha2-nistp384 AAAAE2VjZHNhLXNoYTItbmlzdHAzODQAAAAIbmlzdHAzODQAAABhBFBeoAchAShyh1LLI0IzMUQViEW8yuqbCyXgnVvfZsiaw1y6PmjwMrP+zQL6zU/skWHRsmbE/IU6gS0zpivKcafa6jfUPeCDKjoZBnlw1Ie448uxJzCwf5wgnGyZ+3ND8g== ecdsa384@fixture',
    'SHA256:69xIbdoa/Ti3cXyrD+c1yFSOuy5wZcZB8ZHXUHJx2P4',
  ],
  [
    'ecdsa-sha2-nistp521 AAAAE2VjZHNhLXNoYTItbmlzdHA1MjEAAAAIbmlzdHA1MjEAAACFBAFK/LRG5YpJ0T322vT4CUCjebZkHuwP9YsXlcZBb0fy/k73kh+0/RRsQHE9ZqpOXo48jxmhG0SrO9bAvcY6Pj0hVgAuCLoiPy96tt+DxYWBD4+dZ3pt/ZshRHAgYGQbHpGimR+rCYGyCvHQ4SMmtk6p9Z+sxufW9/oQ6SHdiTNNj8BhyA== ecdsa521@fixture',
    'SHA256:NtnA4VSzn+48BLuLo/sZpx6dRYBJwl0olgXmMNToa5I',
  ],
  [
    'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7HJr6JSTMXVsmg8+G+/Ru0r7ljkLuNhfJJ4wYHgBx1UAUW3MdO4tXZ1zp0VCNHDr2cDvvFwr9UyMcVLK+TWGumkhNRnKwT14AQrGRs7jdj27BzX0yW6WVDYYpEjRlzjKMynG5oG9FIppJR4GNKWk53ppZ/Sfwvwge7L0qS2GKztBx/ncdTl/AwibslWsk5Gp5oMfcdnmsZdIYEblwxv64vA2OprYds8y3RjwQcuFSOnVPfiwwPf33oIJkclN4mdeu9YgcX05RRk/VBodwRrHKpZ2lvJScr9QcsG9JZGDMqYkfw+7dOEE1oB3Q8uVXbxJ2GEeMw1wgQLOt8sAo71Yb rsa2048@fixture',
    'SHA256:pgbwy/5+kDLzQKd0Qivn4v4JIUGse5p7JmAjToCcfhU',
  ],
  [
    'sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29tAAAAIAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gAAAABHNzaDo= yubikey@fixture',
    'SHA256:nX0hpi5mKbTIJ10yBq5/sLQhiI1Y0RBAqN0drDdgJWs',
  ],
] as const;
const WEAK_RSA = [
  'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAgQDLreEwo388YDQXp0PDM4QI1cK7pA8Y1IufJrp07gWYHw6m6/CRj5ZiblRWm0TfLnj+NnR6xrW/ASVQM6kqRrJ6p/8EbGOXwcGUnTB37IWdMYPRm336uMzNx3983+E53GJmsZklBDWhxWWVVKQrAhlYNtWQKLwkTYfSzacBRH1FQQ== rsa1024@fixture',
  'SHA256:jO3INu6kJvcz5a5IKzbBXIxjcSd/evYFViusSTtOzBc',
] as const;
const ED25519 = FIXTURES[0][0];

describe('the login’s keys', () => {
  it('fingerprints every key type as ssh-keygen does, and offers each as it is', () => {
    const keys = loginKeys(FIXTURES.map(([line]) => line).join('\n'));
    expect(keys.map((k) => k.fingerprint)).toEqual(FIXTURES.map(([, fingerprint]) => fingerprint));
    expect(keys.map((k) => k.type)).toEqual([
      'ssh-ed25519',
      'ecdsa-sha2-nistp256',
      'ecdsa-sha2-nistp384',
      'ecdsa-sha2-nistp521',
      'ssh-rsa',
      'sk-ssh-ed25519@openssh.com',
    ]);
    expect(keys.every((k) => k.offered)).toBe(true);
    expect(keys.map((k) => k.line)).toEqual(FIXTURES.map(([line]) => line));
    expect(keys[0]!.comment).toBe('ed25519@fixture');
    for (const key of keys) expect(ProvisionLoginKeySchema.parse(key)).toEqual(key);
  });

  it('lists a key with options, a weak one or another type, but never offers it', () => {
    const text = [
      `from="10.0.0.0/8",no-agent-forwarding ${ED25519}`,
      `command="/usr/bin/backup" ${ED25519}`,
      WEAK_RSA[0],
      'ssh-dss AAAAB3NzaC1kc3MAAAABAQ== old@box',
    ].join('\n');
    const keys = loginKeys(text);
    expect(keys.map((k) => [k.type, k.offered, k.line])).toEqual([
      ['ssh-ed25519', false, null],
      ['ssh-ed25519', false, null],
      ['ssh-rsa', false, null],
      ['ssh-dss', false, null],
    ]);
    expect(keys[0]!.fingerprint).toBe(FIXTURES[0][1]);
    expect(keys[2]!.fingerprint).toBe(WEAK_RSA[1]);
  });

  it('skips blank lines, comments and lines that hold no key, and reads CRLF', () => {
    const keys = loginKeys(`# laptop\n\n   \nnot a key at all\nssh-ed25519 !!!notbase64 x\r\n${ED25519}\r\n`);
    expect(keys.map((k) => k.fingerprint)).toEqual([FIXTURES[0][1]]);
    expect(keys[0]!.line).toBe(ED25519);
  });

  it('caps what the Server sends: the number of lines, the type and the comment', () => {
    const many = Array.from({ length: 80 }, (_, i) => `${ED25519.split(' ').slice(0, 2).join(' ')} k${i}`);
    expect(loginKeys(many.join('\n'))).toHaveLength(PROVISION_LOGIN_KEYS_MAX);
    const control = loginKeys(`${ED25519.split(' ').slice(0, 2).join(' ')} evil\u001b[2Jcomment`);
    expect(control[0]).toMatchObject({ offered: false, line: null, comment: 'evil[2Jcomment' });
    const long = loginKeys(`${ED25519.split(' ').slice(0, 2).join(' ')} ${'é'.repeat(10_000)}`);
    expect(ProvisionLoginKeySchema.safeParse(long[0]).success).toBe(true);
    expect(long[0]!.offered).toBe(false);
  });
});

describe('the suggested keys', () => {
  it('takes each offered key once, whatever its comment, the first line kept', () => {
    const blob = ED25519.split(' ').slice(0, 2).join(' ');
    const keys = loginKeys([`${blob} new-name`, FIXTURES[1][0], `${blob} old-name`, WEAK_RSA[0]].join('\n'));
    expect(suggestedKeys(keys)).toEqual([`${blob} new-name`, FIXTURES[1][0]]);
  });

  it('stays inside the profile’s limits, so the suggestion is a valid profile', () => {
    const rsa = FIXTURES[4][0].split(' ').slice(0, 2).join(' ');
    // Distinct keys (another byte each), each under the line cap but together over the total.
    const distinct = Array.from({ length: 40 }, (_, i) => {
      const [type, base64] = rsa.split(' ');
      const bytes = Buffer.from(base64!, 'base64');
      bytes[bytes.length - 1] = i;
      return `${type} ${bytes.toString('base64')} ${'c'.repeat(3000)}`;
    });
    const suggested = suggestedKeys(loginKeys(distinct.join('\n')));
    expect(suggested.length).toBeLessThanOrEqual(PROVISION_KEYS_MAX);
    expect(suggested.reduce((total, line) => total + Buffer.byteLength(line) + 1, 0)).toBeLessThanOrEqual(
      PROVISION_KEYS_MAX_BYTES,
    );
    expect(ProvisionProfileSchema.safeParse({ ...profile, authorizedKeys: suggested }).success).toBe(true);
  });
});
