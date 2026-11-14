import type { ConnectParams } from '@suite/driver-api';

import type { FakeSqld } from './fake-sqld';

/** A recognizable token: tests check it never shows up where it mustn't. */
export const TOKEN = 'tok-3f1c9e';

/** Plain HTTP to a fake libSQL server on this machine, through the fake's fetch. */
export const params = (fake: FakeSqld, overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: '127.0.0.1',
  port: 8080,
  socketPath: null,
  user: null,
  password: TOKEN,
  database: null,
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  fetch: (url, init) => fake.fetch(url, init),
  ...overrides,
});

export const signal = (): AbortSignal => new AbortController().signal;
