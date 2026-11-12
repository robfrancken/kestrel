import type { CellValue } from '@suite/contracts';
import type { DriverSession, ExecuteOptions, ExecuteResult, Introspector } from '@suite/driver-api';
import type { Connection } from 'mysql2';

import type { MysqlServerInfo } from './connect';
import { mapQueryError } from './errors';
import { executeStatement } from './execute';
import { createMysqlIntrospector } from './introspector';
import { flavorOf, serverInfoFor, type Flavor } from './flavor';
import { toCellValue, type FieldInfo } from './values';

// One live MySQL or MariaDB connection (spec 02 §7.3). Transaction state comes from the server-status flags (WP 1.2
// item 6): OK packets carry them in mysql2's result header, and a result set's closing EOF packet carries them too,
// which mysql2 reads but doesn't expose, so the session taps EOF packets as they arrive.

const SERVER_STATUS_IN_TRANS = 1;
/** An EOF packet: 0xFE, warning count (2 bytes), status flags (2 bytes), after the 4-byte packet header. */
const EOF_PACKET_LENGTH = 9;
/** ER_LOCK_DEADLOCK: InnoDB rolls the whole transaction back. */
const DEADLOCK = 1213;

interface PacketTap {
  handlePacket(packet?: { buffer: Buffer; offset: number; length(): number }): void;
}

const EMPTY_FIELD: FieldInfo = { columnType: 6, characterSet: 63, flags: 0, columnLength: 0 };
/** MySQL 8.0.16 added partial_revokes. */
const PARTIAL_REVOKES_SINCE = 80016;

export class MysqlSession implements DriverSession {
  server: MysqlServerInfo;
  backendId: string | null = null;
  readonly introspector: Introspector = createMysqlIntrospector(this);
  private alive = true;
  private running = false;
  private cancelRequested = false;
  private inTransaction = false;
  private eofWarnings = 0;

  constructor(
    readonly connection: Connection,
    readonly flavor: Flavor,
  ) {
    this.server = { version: '', versionNumber: null, flavor, sqlMode: '' };
    connection.on('error', () => {
      this.alive = false;
    });
    connection.on('end', () => {
      this.alive = false;
    });
    const tap = connection as unknown as PacketTap;
    const handlePacket = tap.handlePacket.bind(connection);
    tap.handlePacket = (packet) => {
      if (packet && packet.length() === EOF_PACKET_LENGTH && packet.buffer[packet.offset] === 0xfe) {
        this.eofWarnings = packet.buffer.readUInt16LE(packet.offset + 1);
        this.noteStatus(packet.buffer.readUInt16LE(packet.offset + 3));
      }
      handlePacket(packet);
    };
  }

  /** Server-status flags from an OK or EOF packet. */
  noteStatus(status: number | undefined): void {
    if (typeof status === 'number') this.inTransaction = (status & SERVER_STATUS_IN_TRANS) !== 0;
  }

  /** The warning count of the last result set's closing EOF packet. */
  lastEofWarnings(): number {
    return this.eofWarnings;
  }

  beginStatement(): void {
    this.eofWarnings = 0;
    this.running = true;
    this.cancelRequested = false;
  }

  /** Ends the statement; true when a cancel was requested while it ran. */
  endStatement(): boolean {
    const cancelled = this.running && this.cancelRequested;
    this.running = false;
    this.cancelRequested = false;
    return cancelled;
  }

  /** Marks the running statement as cancelled; false when nothing is running. */
  requestCancel(): boolean {
    if (this.running) this.cancelRequested = true;
    return this.running;
  }

  isRunning(): boolean {
    return this.running;
  }

  statementFailed(error: unknown): void {
    if ((error as { errno?: unknown }).errno === DEADLOCK) this.inTransaction = false;
  }

  /**
   * Reads the server facts the dialect needs, with the thread id: at connect, and again after a statement that may
   * have changed sql_mode (execute.ts), so the dialect escapes literals for the session as it reads them now.
   * `@@basedir` tells RDS and Aurora (WP 5.10, K2).
   */
  async readServer(): Promise<void> {
    const [row] = await this.query(
      'SELECT @@version, @@version_comment, @@SESSION.sql_mode, CONNECTION_ID(), @@basedir',
    );
    const [version, comment, sqlMode, id, basedir] = (row ?? []).map((v) =>
      typeof v === 'string' || typeof v === 'number' ? String(v) : '',
    );
    const info = serverInfoFor(version ?? '', comment ?? '', basedir ?? '');
    const { partialRevokes } = this.server;
    this.server = { ...info, flavor: flavorOf(info, this.flavor), sqlMode: sqlMode ?? '' };
    this.server.partialRevokes =
      partialRevokes === undefined ? await this.readPartialRevokes() : partialRevokes;
    this.backendId = id ?? null;
  }

  /** `@@partial_revokes`, which only MySQL 8.0.16 and later has (connect.ts, MysqlServerInfo). */
  private async readPartialRevokes(): Promise<boolean | null> {
    if (this.server.flavor !== 'mysql' || (this.server.versionNumber ?? 0) < PARTIAL_REVOKES_SINCE)
      return false;
    try {
      const value = (await this.query('SELECT @@GLOBAL.partial_revokes'))[0]?.[0];
      return value === 1 || value === '1' || value === true || value === 'ON';
    } catch {
      return null;
    }
  }

  /** Runs one internal statement and returns its rows as CellValues (introspection, session setup). */
  query(sql: string): Promise<CellValue[][]> {
    return new Promise((resolve, reject) => {
      this.connection.query({ sql, rowsAsArray: true }, (error, rows, fields) => {
        if (error) return reject(mapQueryError(error, sql, false, this.server.flavor));
        if (!Array.isArray(rows) || !Array.isArray(fields)) return resolve([]);
        const info = fields as unknown as FieldInfo[];
        resolve(
          (rows as unknown as (Buffer | null)[][]).map((row) =>
            row.map((cell, i) => toCellValue(cell, info[i] ?? EMPTY_FIELD)),
          ),
        );
      });
    });
  }

  execute(sql: string, opts: ExecuteOptions): Promise<ExecuteResult> {
    return executeStatement(this, sql, opts);
  }

  transactionState(): 'idle' | 'active' | 'failed' | 'unknown' {
    return this.inTransaction ? 'active' : 'idle';
  }

  async currentDatabase(): Promise<string | null> {
    const value = (await this.query('SELECT DATABASE()'))[0]?.[0];
    return typeof value === 'string' ? value : null;
  }

  async useDatabase(name: string): Promise<void> {
    await this.query(`USE \`${name.replace(/`/g, '``')}\``);
  }

  currentSchema(): Promise<string | null> {
    return Promise.resolve(null);
  }

  isAlive(): boolean {
    return this.alive;
  }

  close(): Promise<void> {
    if (!this.alive) {
      this.connection.destroy();
      return Promise.resolve();
    }
    this.alive = false;
    return new Promise((resolve) => {
      this.connection.end(() => {
        this.connection.destroy();
        resolve();
      });
    });
  }
}
