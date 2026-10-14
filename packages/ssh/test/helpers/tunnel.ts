import type { EgressPurpose } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import pg from 'pg';
import { vi } from 'vitest';

import { fingerprintSha256 } from '../../src';
import type { ResolvedSshHop, SshEvent, SshTunnelOptions } from '../../src/types';
import { answerTwoFactor, bastionHostKeys, credentials } from './env';

/** Which bastion a hop reaches: bastion-a is published on 127.0.0.1, bastion-b is only reachable by name. */
const bastionOf = (hop: ResolvedSshHop) => (hop.host === 'bastion-b' ? 'bastion-b' : 'bastion-a');

export interface TestOptions extends SshTunnelOptions {
  events: SshEvent[];
  verifyHostKey: ReturnType<typeof vi.fn<SshTunnelOptions['verifyHostKey']>>;
  getSecret: ReturnType<typeof vi.fn<SshTunnelOptions['getSecret']>>;
  keyboardInteractive: ReturnType<typeof vi.fn<SshTunnelOptions['keyboardInteractive']>>;
  openSocket: ReturnType<typeof vi.fn<SshTunnelOptions['openSocket']>>;
}

// Hop 1's socket comes from an egress gate, as in the core. The test bastions are published on loopback, which the
// gate allows without a rule.
const gate = createEgressGate({ sink: memoryLedgerSink() });
const purpose: EgressPurpose = { applet: 'core', reason: 'ssh test', source: { kind: 'tunnel', id: 'test' } };

/** Tunnel options that accept exactly the test bastions' host keys and answer every secret from test/env/.env. */
export function tunnelOptions(
  hops: ResolvedSshHop[],
  target: { host: string; port: number },
  overrides: Partial<SshTunnelOptions> = {},
): TestOptions {
  const events: SshEvent[] = [];
  const verifyHostKey = vi.fn<SshTunnelOptions['verifyHostKey']>((hop, key) => {
    const resolved = hops[hop];
    const known = resolved === undefined ? [] : bastionHostKeys(bastionOf(resolved));
    const ok = known.includes(key.keyBase64) && key.fingerprintSha256 === fingerprintSha256(key.keyBase64);
    return Promise.resolve(ok ? 'accept' : 'reject');
  });
  const getSecret = vi.fn<SshTunnelOptions['getSecret']>((hop, kind) =>
    Promise.resolve(
      kind === 'passphrase'
        ? credentials.keyPassphrase
        : hops[hop]?.user === credentials.twoFactorUser
          ? null
          : credentials.sshPassword,
    ),
  );
  const keyboardInteractive = vi.fn<SshTunnelOptions['keyboardInteractive']>(answerTwoFactor);
  const openSocket = vi.fn<SshTunnelOptions['openSocket']>((target, signal) =>
    gate.connectTcp({ ...target, protocol: 'ssh' }, purpose, signal),
  );
  return {
    hops,
    target,
    keepaliveIntervalMs: 15_000,
    keepaliveCountMax: 3,
    readyTimeoutMs: 30_000,
    verifyHostKey,
    getSecret,
    keyboardInteractive,
    openSocket,
    onEvent: (event) => events.push(event),
    events,
    ...overrides,
  } as TestOptions;
}

/** Runs one query on a Postgres reached at 127.0.0.1:port. */
export async function pgQuery<T extends Record<string, unknown>>(port: number, sql: string): Promise<T[]> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: credentials.pgPassword,
    database: 'postgres',
    connectionTimeoutMillis: 20_000,
  });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

export const PG14 = { host: 'pg14', port: 5432 };
export const PG_PRIVATE = { host: 'pg-private', port: 5432 };
