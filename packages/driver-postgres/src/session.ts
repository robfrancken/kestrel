import { ftError } from '@suite/contracts';
import type { DriverSession, ExecuteResult, Introspector, ServerInfo } from '@suite/driver-api';
import type pg from 'pg';

// One live Postgres connection (spec 02 §7.3): one pg.Client per session.

interface StartupFacts {
  pid: string;
  version: string;
  version_num: string;
  standard_strings: string;
  database: string;
}

const notYet = (what: string) => ftError('UNSUPPORTED', `${what} is not implemented yet`);

export class PostgresSession implements DriverSession {
  readonly introspector: Introspector;
  private ended = false;

  private constructor(
    readonly client: pg.Client,
    readonly server: ServerInfo,
    readonly backendId: string,
    private readonly database: string,
    /** `standard_conforming_strings` at connect time: the dialect escapes literals for it. */
    readonly standardStrings: boolean,
  ) {
    this.introspector = new Proxy({} as Introspector, {
      get: () => () => Promise.reject(notYet('Introspection')),
    });
    client.on('error', () => {
      this.ended = true;
    });
    client.on('end', () => {
      this.ended = true;
    });
  }

  /** Reads what the session needs to know about the server right after connecting. */
  static async start(client: pg.Client): Promise<PostgresSession> {
    const { rows } = await client.query<StartupFacts>(
      `SELECT pg_backend_pid()::text AS pid, current_setting('server_version') AS version,
              current_setting('server_version_num') AS version_num,
              current_setting('standard_conforming_strings') AS standard_strings,
              current_database() AS database`,
    );
    const facts = rows[0];
    if (!facts) throw ftError('INTERNAL', 'The server did not describe itself after connecting.');
    const versionNumber = Number(facts.version_num);
    return new PostgresSession(
      client,
      {
        version: `PostgreSQL ${facts.version}`,
        versionNumber: Number.isFinite(versionNumber) ? versionNumber : null,
        flavor: null,
      },
      facts.pid,
      facts.database,
      facts.standard_strings === 'on',
    );
  }

  execute(): Promise<ExecuteResult> {
    return Promise.reject(notYet('Executing statements'));
  }

  transactionState(): 'idle' | 'active' | 'failed' | 'unknown' {
    return 'unknown';
  }

  currentDatabase(): Promise<string | null> {
    return Promise.resolve(this.database);
  }

  async currentSchema(): Promise<string | null> {
    const { rows } = await this.client.query<{ schema: string | null }>('SELECT current_schema() AS schema');
    return rows[0]?.schema ?? null;
  }

  async setSchema(name: string): Promise<void> {
    await this.client.query(`SELECT set_config('search_path', $1, false)`, [`"${name.replace(/"/g, '""')}"`]);
  }

  isAlive(): boolean {
    return !this.ended;
  }

  async close(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    await this.client.end();
  }
}
