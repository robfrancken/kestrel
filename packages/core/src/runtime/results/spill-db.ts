import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import type { Logger } from '#core/services';

// The spill database (spec 01 §4.3, §8): one SQLite file per store in `<tempDir>/results-<pid>-<random>/`, created
// when the first result spills, deleted when the store is disposed or the process exits, and swept at startup when a
// directory belongs to a process that no longer runs.

const DIR = /^results-(\d+)-/;
const PAGE_SIZE = 4096;

function alive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Removes spill directories left behind by processes that have exited. */
export function removeStaleSpillDirs(tempDir: string, logger: Logger): void {
  let names: string[];
  try {
    names = readdirSync(tempDir);
  } catch {
    return;
  }
  for (const name of names) {
    const pid = DIR.exec(name)?.[1];
    if (pid === undefined || alive(Number(pid))) continue;
    try {
      rmSync(path.join(tempDir, name), { recursive: true, force: true });
      logger.info('Removed a stale result spill directory', { name });
    } catch (error) {
      logger.warn('Could not remove a stale result spill directory', {
        name,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

const open = new Set<SpillDb>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const spill of [...open]) spill.close();
  });
}

export class SpillDb {
  private database: Database.Database | null = null;
  private dir: string | null = null;
  private nextTable = 1;

  constructor(
    private readonly tempDir: string,
    private readonly logger: Logger,
    /** Most bytes the file may grow to; Infinity for no limit beyond the disk. */
    private readonly maxBytes: number,
  ) {}

  /** The database, opened on first use. */
  get db(): Database.Database {
    if (this.database) return this.database;
    const dir = path.join(this.tempDir, `results-${process.pid}-${randomBytes(4).toString('hex')}`);
    mkdirSync(dir, { recursive: true });
    const db = new Database(path.join(dir, 'spill.db'));
    db.pragma(`page_size = ${PAGE_SIZE}`);
    db.pragma('journal_mode = MEMORY');
    db.pragma('synchronous = OFF');
    db.pragma('temp_store = FILE');
    if (Number.isFinite(this.maxBytes))
      db.pragma(`max_page_count = ${Math.max(1, Math.floor(this.maxBytes / PAGE_SIZE))}`);
    this.database = db;
    this.dir = dir;
    open.add(this);
    installExitHook();
    this.logger.debug('Opened the result spill database', { dir });
    return db;
  }

  /** A number for a new pair of result tables. */
  newTable(): number {
    return this.nextTable++;
  }

  /** The tables currently in the file. */
  tables(): string[] {
    if (!this.database) return [];
    return this.database
      .prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .pluck()
      .all();
  }

  /** Closes the database and deletes its directory. */
  close(): void {
    open.delete(this);
    try {
      this.database?.close();
    } catch {
      // Already closed.
    }
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.database = null;
    this.dir = null;
  }
}
