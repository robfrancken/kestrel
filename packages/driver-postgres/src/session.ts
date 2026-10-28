import type { Socket } from 'node:net';

import { suiteError } from '@suite/contracts';
import type { DriverSession, ExecuteOptions, ExecuteResult, Introspector } from '@suite/driver-api';
import type pg from 'pg';

import { sendCancelRequest } from './cancel';
import { ATTRIBUTES_SQL, TYPES_SQL, type AttributeRow, type TypeRow } from './columns';
import type { PostgresServerInfo } from './dialect';
import { executeStatement } from './execute';
import { asJson, type Catalog } from './introspect/catalog';
import type { ColumnTypes, PostgresProfile } from './profiles/types';

// One live Postgres connection (spec 02 §7.3): one pg.Client per session. Its profile (WP 5.6) says how it reads the
// server's facts, how catalog rows come back, how result columns get their types and how errors read.

export interface StartupFacts {
  pid: string;
  version: string;
  version_num: string;
  standard_strings: string;
  database: string;
  /** Null before Postgres 16, which added the setting. */
  scram_iterations: string | null;
}

/**
 * What the dialect needs to know about the server, from the startup facts: its version, how it reads string literals
 * and, from 16, how many SCRAM iterations it hashes passwords with (WP 5.11, review of #227).
 */
export function serverInfoOf(facts: StartupFacts): PostgresServerInfo {
  const versionNumber = Number(facts.version_num);
  const iterations = facts.scram_iterations === null ? Number.NaN : Number(facts.scram_iterations);
  return {
    version: `PostgreSQL ${facts.version}`,
    versionNumber: Number.isFinite(versionNumber) ? versionNumber : null,
    flavor: null,
    // Not part of ServerInfo: the dialect reads them (dialect/index.ts).
    standardStrings: facts.standard_strings === 'on',
    scramIterations: Number.isInteger(iterations) && iterations > 0 ? iterations : null,
  };
}

/** What the connection reports between statements: ReadyForQuery status and CommandComplete tags. */
class ProtocolState {
  status: string | null = null;
  tag: string | null = null;
  readyCount = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(client: pg.Client) {
    client.connection.on('readyForQuery', (message: { status?: string }) => {
      this.status = message.status ?? null;
      this.readyCount++;
      for (const resolve of this.waiting.splice(0)) resolve();
    });
    // A dead connection sends no more ReadyForQuery messages.
    client.on('end', () => {
      for (const resolve of this.waiting.splice(0)) resolve();
    });
    client.connection.on('commandComplete', (message: { text?: string }) => {
      this.tag = message.text ?? null;
    });
  }

  waitForReady(since: number): Promise<void> {
    if (this.readyCount > since) return Promise.resolve();
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

const TRANSACTION_STATES = { I: 'idle', T: 'active', E: 'failed' } as const;

export class PostgresSession implements DriverSession {
  readonly introspector: Introspector;
  /** The catalog queries behind `introspector`. */
  readonly catalog: Catalog;
  private ended = false;
  private cancelRequested = false;
  private noticeHandler: ((message: string) => void) | null = null;
  private readonly resolver: ColumnTypes;

  private constructor(
    readonly client: pg.Client,
    private readonly protocol: ProtocolState,
    readonly profile: PostgresProfile,
    readonly server: PostgresServerInfo,
    readonly backendId: string,
    private readonly database: string,
    /** `standard_conforming_strings` at connect time: the dialect escapes literals for it. */
    readonly standardStrings: boolean,
    /** Where the protocol-level cancel request gets its socket: ConnectParams.socketFactory, for TCP sessions. */
    private readonly cancelSockets: (() => Socket) | undefined,
  ) {
    const catalog: Catalog = (this.catalog = {
      database,
      standardStrings,
      rows: async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
        if (this.ended)
          throw suiteError('CONNECTION_LOST', 'The connection to the server is closed.', { retryable: true });
        // 'plain' rows come back as text, and the profile's introspector parses them.
        const text = profile.catalogRows === 'json' ? asJson(sql) : sql;
        try {
          if (profile.catalogRows === 'plain') return (await client.query(text, params)).rows as T[];
          const { rows } = await client.query<{ rows: string }>(text, params);
          return JSON.parse(rows[0]?.rows ?? '[]') as T[];
        } catch (error) {
          // A position inside the driver's own catalog query means nothing to the user.
          const { code, message, retryable, detail, hint, engineCode } = profile.mapError(error, text);
          throw suiteError(code, message, {
            retryable,
            ...(detail === undefined ? {} : { detail }),
            ...(hint === undefined ? {} : { hint }),
            ...(engineCode === undefined ? {} : { engineCode }),
          });
        }
      },
    });
    this.introspector = profile.introspector(catalog);
    this.resolver = profile.columnTypes({
      types: async (oids) => (await client.query<TypeRow>(TYPES_SQL, [oids])).rows,
      attributes: async (tables) => (await client.query<AttributeRow>(ATTRIBUTES_SQL, [tables])).rows,
    });
    client.on('notice', (message: { message?: string }) => {
      if (message.message !== undefined) this.noticeHandler?.(message.message);
    });
    client.on('error', () => {
      this.ended = true;
    });
    client.on('end', () => {
      this.ended = true;
    });
  }

  /** Reads what the session needs to know about the server right after connecting. */
  static async start(
    client: pg.Client,
    profile: PostgresProfile,
    cancelSockets?: () => Socket,
  ): Promise<PostgresSession> {
    const protocol = new ProtocolState(client);
    const { rows } = await client.query<Record<string, string | null>>(profile.factsSql);
    const facts = rows[0];
    if (typeof facts?.pid !== 'string' || typeof facts.database !== 'string')
      throw suiteError('INTERNAL', 'The server did not describe itself after connecting.');
    // The profile is the one source of the flavor, so the descriptor (server.flavor) and the session agree.
    const server = { ...profile.serverInfo(facts), flavor: profile.id === 'postgres' ? null : profile.id };
    return new PostgresSession(
      client,
      protocol,
      profile,
      server,
      facts.pid,
      facts.database,
      server.standardStrings === true,
      cancelSockets,
    );
  }

  async execute(sql: string, opts: ExecuteOptions): Promise<ExecuteResult> {
    if (this.ended)
      throw suiteError('CONNECTION_LOST', 'The connection to the server is closed.', { retryable: true });
    this.cancelRequested = false;
    return executeStatement(
      {
        client: this.client,
        resolver: this.resolver,
        database: this.database,
        takeCommandTag: () => {
          const tag = this.protocol.tag;
          this.protocol.tag = null;
          return tag;
        },
        requestCancel: () => {
          void this.cancelByProtocol();
        },
        setNoticeHandler: (handler) => {
          this.noticeHandler = handler;
        },
        readyCount: () => this.protocol.readyCount,
        waitForReady: (since) => (this.ended ? Promise.resolve() : this.protocol.waitForReady(since)),
      },
      sql,
      opts,
      (error) => this.profile.mapError(error, sql, this.cancelRequested),
    );
  }

  /** Marks the next 57014 as a user cancel rather than a statement timeout. */
  markCancelRequested(): void {
    this.cancelRequested = true;
  }

  /**
   * Cancels what the session runs with the protocol's CancelRequest, over a socket from ConnectParams.socketFactory
   * for TCP sessions; the next 57014 reads as a user cancel. Never rejects.
   */
  cancelByProtocol(): Promise<void> {
    this.cancelRequested = true;
    return sendCancelRequest(this.client, this.cancelSockets);
  }

  transactionState(): 'idle' | 'active' | 'failed' | 'unknown' {
    const status = this.protocol.status;
    return status === 'I' || status === 'T' || status === 'E' ? TRANSACTION_STATES[status] : 'unknown';
  }

  currentDatabase(): Promise<string | null> {
    return Promise.resolve(this.database);
  }

  async currentSchema(): Promise<string | null> {
    const [row] = await this.catalog.rows<{ schema: string | null }>('SELECT current_schema() AS schema');
    return row?.schema ?? null;
  }

  async setSchema(name: string): Promise<void> {
    await this.catalog.rows(`SELECT set_config('search_path', $1, false)`, [`"${name.replace(/"/g, '""')}"`]);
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
