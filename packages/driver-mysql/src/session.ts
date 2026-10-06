import { ftError, type CellValue } from '@suite/contracts';
import type { DriverSession, ExecuteResult, Introspector } from '@suite/driver-api';
import type { Connection } from 'mysql2';

import type { MysqlServerInfo } from './connect';
import type { Flavor } from './flavor';
import { toCellValue, type FieldInfo } from './values';

// One live MySQL or MariaDB connection (spec 02 §7.3).

const notYet = (what: string) => ftError('UNSUPPORTED', `${what} is not implemented yet (WP 1.2)`);

const unavailable: Introspector = {
  databases: () => Promise.reject(notYet('Introspection')),
  schemas: () => Promise.reject(notYet('Introspection')),
  objects: () => Promise.reject(notYet('Introspection')),
  table: () => Promise.reject(notYet('Introspection')),
  ddl: () => Promise.reject(notYet('Introspection')),
  completion: () => Promise.reject(notYet('Introspection')),
  types: () => Promise.reject(notYet('Introspection')),
  estimateCount: () => Promise.reject(notYet('Introspection')),
};

const EMPTY_FIELD: FieldInfo = { columnType: 6, characterSet: 63, flags: 0, columnLength: 0 };

export class MysqlSession implements DriverSession {
  server: MysqlServerInfo;
  backendId: string | null = null;
  introspector: Introspector = unavailable;
  private alive = true;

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
  }

  /** Called once the server facts are read at connect. */
  ready(server: MysqlServerInfo, backendId: string | null): void {
    this.server = server;
    this.backendId = backendId;
  }

  /** Runs one internal statement and returns its rows as CellValues (introspection, session setup). */
  query(sql: string): Promise<CellValue[][]> {
    return new Promise((resolve, reject) => {
      this.connection.query({ sql, rowsAsArray: true }, (error, rows, fields) => {
        if (error) return reject(error);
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

  execute(): Promise<ExecuteResult> {
    return Promise.reject(notYet('execute'));
  }

  transactionState(): 'idle' | 'active' | 'failed' | 'unknown' {
    return 'unknown';
  }

  async currentDatabase(): Promise<string | null> {
    const value = (await this.query('SELECT DATABASE()'))[0]?.[0];
    return typeof value === 'string' ? value : null;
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
