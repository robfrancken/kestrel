import { Socket } from 'node:net';

import { describe, expect, expectTypeOf, it } from 'vitest';

import { CONFORMANCE_GROUPS, type ConformanceOptions } from '../src/conformance';
import { createFakeDriver, type ConnectParams } from '../src';

// ConnectParams.socketFactory (suite principles §3.2): the core's egress gate hands drivers their sockets.

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: null,
  port: null,
  socketPath: null,
  user: 'u',
  password: null,
  database: 'postgres',
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 1000,
  statementTimeoutMs: null,
  ...overrides,
});

describe('ConnectParams.socketFactory', () => {
  it('is an optional factory of unconnected net sockets', () => {
    expectTypeOf<ConnectParams['socketFactory']>().toEqualTypeOf<(() => Socket) | undefined>();
    expectTypeOf(params()).toExtend<ConnectParams>();
  });

  it('has an opt-in conformance group', () => {
    expect(CONFORMANCE_GROUPS).toContain('socketFactory');
    expectTypeOf<ConformanceOptions['socketFactory']>().toEqualTypeOf<boolean | undefined>();
  });
});

describe('FakeDriver and socketFactory', () => {
  it('takes one socket from the factory per connect, and opens nothing with it', async () => {
    const { descriptor } = createFakeDriver();
    const made: Socket[] = [];
    const socketFactory = () => {
      const socket = new Socket();
      made.push(socket);
      return socket;
    };
    const session = await descriptor.connect(params({ socketFactory }), new AbortController().signal);
    expect(made).toHaveLength(1);
    expect(made[0]?.destroyed).toBe(true);
    expect(made[0]?.connecting).toBe(false);
    await session.close();
  });

  it('connects as before without one', async () => {
    const { descriptor } = createFakeDriver();
    const session = await descriptor.connect(params(), new AbortController().signal);
    expect(session.isAlive()).toBe(true);
    await session.close();
  });
});
