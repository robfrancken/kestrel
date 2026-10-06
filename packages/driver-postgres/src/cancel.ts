import pg from 'pg';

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

/** Asks the server to cancel whatever `client`'s backend is running. Never rejects. */
export function sendCancelRequest(client: pg.Client): Promise<void> {
  const target = client as unknown as CancelTarget;
  if (target.processID === null || target.secretKey === null) return Promise.resolve();
  const { processID, secretKey } = target;
  return new Promise((resolve) => {
    const con = new pg.Connection() as unknown as RawConnection;
    const done = () => {
      clearTimeout(timer);
      con.stream.destroy();
      resolve();
    };
    const timer = setTimeout(done, CANCEL_TIMEOUT_MS);
    con.on('error', done);
    con.on('end', done);
    con.once('connect', () => con.cancel(processID, secretKey));
    if (target.host.startsWith('/')) con.connect(`${target.host}/.s.PGSQL.${target.port}`);
    else con.connect(target.port, target.host);
  });
}
