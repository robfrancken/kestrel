import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach } from 'vitest';

// Shared by the importer tests: fixture paths, temporary directories and Beekeeper's app.db, which is built from
// fixtures/beekeeper/app.sql so the repository holds no binary database.

export const FIXTURES = path.join(import.meta.dirname, 'fixtures');

export const fixture = (...parts: string[]): string => path.join(FIXTURES, ...parts);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temporary directory, removed after the test. */
export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-importers-'));
  dirs.push(dir);
  return dir;
}

/** Builds Beekeeper's app.db at `file` from fixtures/beekeeper/app.sql. */
export function beekeeperDb(file: string = path.join(tempDir(), 'app.db')): string {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.exec(readFileSync(fixture('beekeeper', 'app.sql'), 'utf8'));
  db.close();
  return file;
}

/** Copies a fixture file to `target`, creating its folders. */
export function place(source: string, target: string): string {
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
  return target;
}
