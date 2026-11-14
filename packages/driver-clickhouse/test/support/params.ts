import type { ConnectParams } from '@suite/driver-api';

/** A recognizable password: tests check it never shows up where it mustn't. */
export const PASSWORD = 'pw-5c1d0e';

const unreachable = (): Promise<Response> => Promise.reject(new Error('no fetch for this test'));

/** HTTPS to a remote host, as a new connection's defaults give; `fetch` answers nothing unless a test passes its own. */
export const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: 'db.example.test',
  port: null,
  socketPath: null,
  user: 'suite',
  password: PASSWORD,
  database: null,
  file: null,
  ssl: { mode: 'verify-full', ca: null, cert: null, key: null, servername: 'db.example.test' },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  fetch: unreachable,
  ...overrides,
});

/** A TLS block, for the endpoint table's rows. */
export const ssl = (
  mode: ConnectParams['ssl']['mode'],
  servername: string | null = null,
): ConnectParams['ssl'] => ({ mode, ca: null, cert: null, key: null, servername });

export const signal = (): AbortSignal => new AbortController().signal;
