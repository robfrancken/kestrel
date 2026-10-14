import type { Socket } from 'node:net';

import { suiteError } from '@suite/contracts';
import type { DriverSession, ExecuteOptions } from '@suite/driver-api';
import pg from 'pg';

import { PostgresSession } from './session';

// Protocol-level cancel (WP 1.1 item 5): a CancelRequest on a fresh socket, used when `execute`'s signal aborts.
// `descriptor.cancel` uses `pg_cancel_backend` over an auxiliary session instead (spec 02 §7.1).

interface CancelTarget {
  host: string;
  port: number;
  processID: number | null;
  secretKey: number | null;
}

/** The parts of pg's Connection that @types/pg leaves out. */
interface RawConnection {
  readonly stream: { destroy(): void };
  connect(portOrPath: number | string, host?: string): void;
  cancel(processID: number, secretKey: number): void;
  on(event: 'error' | 'end', listener: () => void): void;
  once(event: 'connect', listener: () => void): void;
}

const CANCEL_TIMEOUT_MS = 5000;

/**
 * Asks the server to cancel whatever `client`'s backend is running, over a socket from `socketFactory` when the
 * session has one (the core's egress gate). Never rejects.
 */
export function sendCancelRequest(client: pg.Client, socketFactory?: () => Socket): Promise<void> {
  const target = client as unknown as CancelTarget;
  if (target.processID === null || target.secretKey === null) return Promise.resolve();
  const { processID, secretKey } = target;
  return new Promise((resolve) => {
    const unix = target.host.startsWith('/');
    const con = new pg.Connection(
      socketFactory && !unix ? { stream: () => socketFactory() } : undefined,
    ) as unknown as RawConnection;
    const done = () => {
      clearTimeout(timer);
      con.stream.destroy();
      resolve();
    };
    const timer = setTimeout(done, CANCEL_TIMEOUT_MS);
    con.on('error', done);
    con.on('end', done);
    con.once('connect', () => con.cancel(processID, secretKey));
    if (unix) con.connect(`${target.host}/.s.PGSQL.${target.port}`);
    else con.connect(target.port, target.host);
  });
}

const discard: ExecuteOptions = {
  signal: new AbortController().signal,
  batchSize: 1,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
};

/**
 * `descriptor.cancel` (spec 02 §7.1, WP 1.1 item 5): `pg_cancel_backend(<pid>)` on a short-lived auxiliary session.
 * The target is marked first, so the 57014 it gets back reads as CANCELLED rather than TIMEOUT.
 */
export async function cancelPostgres(
  target: DriverSession,
  connectAux: () => Promise<DriverSession>,
): Promise<void> {
  const pid = Number(target.backendId);
  if (!Number.isSafeInteger(pid) || pid <= 0)
    throw suiteError('INVALID_INPUT', 'This session has no Postgres backend to cancel.');
  if (target instanceof PostgresSession) target.markCancelRequested();
  const aux = await connectAux();
  try {
    await aux.execute(`SELECT pg_catalog.pg_cancel_backend(${pid})`, discard);
  } finally {
    await aux.close().catch(() => undefined);
  }
}
