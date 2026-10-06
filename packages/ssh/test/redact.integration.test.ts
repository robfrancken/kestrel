import { readFileSync } from 'node:fs';

import { afterAll, describe, expect, it } from 'vitest';

import { openTunnel } from '../src';
import type { ResolvedSshHop, SshTunnelOptions } from '../src/types';
import { bastionA, credentials, keyPath, startAgent, totp } from './helpers/env';
import { PG14, tunnelOptions } from './helpers/tunnel';

// Acceptance criterion 8: every authentication path runs with known secrets, and no debug event or error contains
// any of them (or any line of a private key).

const agent = startAgent();
afterAll(() => {
  if ('stop' in agent) agent.stop();
});

const keyLines = (['id_ed25519', 'id_rsa', 'id_ed25519_encrypted'] as const).flatMap((name) =>
  readFileSync(keyPath(name), 'utf8')
    .split('\n')
    .filter((line) => line.length > 20 && !line.startsWith('-----')),
);

function secretsNow(): string[] {
  return [
    credentials.sshPassword,
    credentials.keyPassphrase,
    credentials.twoFactorPassword,
    totp(credentials.totpSecret),
    totp(credentials.totpSecret, Date.now() - 30_000),
    'wrong-password-123',
    'wrong-passphrase-456',
    ...keyLines,
  ];
}

const cases: [string, ResolvedSshHop, Partial<SshTunnelOptions>][] = [
  ['password', bastionA({ auth: 'password', keyFiles: [] }), {}],
  [
    'wrong password',
    bastionA({ auth: 'password', keyFiles: [] }),
    { getSecret: () => Promise.resolve('wrong-password-123') },
  ],
  ['keys', bastionA({ auth: 'key', keyFiles: [keyPath('id_rsa'), keyPath('id_ed25519')] }), {}],
  ['passphrase key', bastionA({ auth: 'key', keyFiles: [keyPath('id_ed25519_encrypted')] }), {}],
  [
    'wrong passphrase',
    bastionA({ auth: 'key', keyFiles: [keyPath('id_ed25519_encrypted')] }),
    { getSecret: () => Promise.resolve('wrong-passphrase-456') },
  ],
  [
    'keyboard-interactive',
    bastionA({ user: credentials.twoFactorUser, auth: 'keyboardInteractive', keyFiles: [] }),
    {},
  ],
  [
    'auto',
    bastionA({
      auth: 'auto',
      keyFiles: [keyPath('id_ed25519_encrypted')],
      agent: 'socket' in agent ? agent.socket : null,
    }),
    {},
  ],
];

describe('redaction', () => {
  it.each(cases)('%s: no secret in any debug event or error', async (_label, hop, overrides) => {
    const options = tunnelOptions([hop], PG14, overrides);
    const texts: string[] = [];
    try {
      const tunnel = await openTunnel(options);
      await tunnel.close();
    } catch (error) {
      texts.push(JSON.stringify(error), (error as Error).message);
    }
    for (const event of options.events) texts.push(JSON.stringify(event));
    expect(options.events.some((event) => event.type === 'debug')).toBe(true);
    const leaks = secretsNow().filter((secret) => texts.some((text) => text.includes(secret)));
    expect(leaks).toEqual([]);
  });
});
