import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFileGrants, isSqlFile, osOpenGrants } from '../src/main/file-grants';
import type { UtilityProcessLike } from '../src/main/main-rpc';
import { FILE_GRANT_MESSAGE, FILE_GRANT_PATHS_MAX, FILE_GRANT_RESULT_MESSAGE } from '../src/shared/handshake';

// ROB-89, ROB-99: main grants the core the files the user chose over its parent port, and waits for the answer.

class FakeCore extends EventEmitter implements UtilityProcessLike {
  readonly sent: { type: string; id: number; access: string; paths: string[] }[] = [];
  answers = true;
  postMessage(message: unknown): void {
    const grant = message as { type: string; id: number; access: string; paths: string[] };
    this.sent.push(grant);
    if (this.answers)
      queueMicrotask(() => this.emit('message', { type: FILE_GRANT_RESULT_MESSAGE, id: grant.id }));
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe('file grants', () => {
  it('sends the paths to the core and resolves once it answered', async () => {
    const grants = createFileGrants();
    const core = new FakeCore();
    grants.attach(core);
    await grants.grant('sql', ['/q/a.sql', '/q/b.sql']);
    await grants.grant('write', ['/q/out.csv']);
    expect(core.sent).toEqual([
      { type: FILE_GRANT_MESSAGE, id: 1, access: 'sql', paths: ['/q/a.sql', '/q/b.sql'] },
      { type: FILE_GRANT_MESSAGE, id: 2, access: 'write', paths: ['/q/out.csv'] },
    ]);
  });

  it("waits for a core when none runs, and sends what the last one didn't answer to the next", async () => {
    const grants = createFileGrants();
    const first = new FakeCore();
    first.answers = false;
    grants.attach(first);
    let done = false;
    const pending = grants.grant('read', ['/q/a.csv']).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    first.emit('exit');
    const next = new FakeCore();
    grants.attach(next);
    await pending;
    expect(next.sent).toEqual([{ type: FILE_GRANT_MESSAGE, id: 1, access: 'read', paths: ['/q/a.csv'] }]);
  });

  it('sends many paths in batches the core takes, and resolves once every batch is answered', async () => {
    const grants = createFileGrants();
    const core = new FakeCore();
    grants.attach(core);
    const paths = Array.from({ length: 2 * FILE_GRANT_PATHS_MAX + 500 }, (_, index) => `/q/${index}.sql`);
    await grants.grant('sql', paths);
    expect(core.sent.map((message) => message.paths.length)).toEqual([
      FILE_GRANT_PATHS_MAX,
      FILE_GRANT_PATHS_MAX,
      500,
    ]);
    expect(new Set(core.sent.map((message) => message.access))).toEqual(new Set(['sql']));
    expect(core.sent.flatMap((message) => message.paths)).toEqual(paths);
  });

  it('gives up after the timeout, so a dialog never hangs', async () => {
    vi.useFakeTimers();
    const grants = createFileGrants({ timeoutMs: 100 });
    const core = new FakeCore();
    core.answers = false;
    grants.attach(core);
    const pending = grants.grant('sql', ['/q/a.sql']);
    await vi.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toBeUndefined();
  });

  it("ignores another grant's answer and sends nothing for no paths", async () => {
    vi.useFakeTimers();
    const grants = createFileGrants({ timeoutMs: 100 });
    const core = new FakeCore();
    core.answers = false;
    grants.attach(core);
    let done = false;
    void grants.grant('sql', ['/q/a.sql']).then(() => (done = true));
    core.emit('message', { type: FILE_GRANT_RESULT_MESSAGE, id: 99 });
    core.emit('message', { type: 'other', id: 1 });
    await vi.advanceTimersByTimeAsync(50);
    expect(done).toBe(false);
    await grants.grant('read', []);
    expect(core.sent).toHaveLength(1);
  });

  it('grants only SQL files the OS opens with the app', () => {
    expect(isSqlFile('/q/orders.sql')).toBe(true);
    expect(isSqlFile('C:\\q\\ORDERS.SQL')).toBe(true);
    for (const file of ['/q/orders.sqlite', '/home/me/.ssh/id_ed25519', '/q/sql', '/q/orders.sql.txt'])
      expect(isSqlFile(file)).toBe(false);
  });
});

describe('osOpenGrants (ROB-121)', () => {
  it('grants database for .sqlite/.db and sql for .sql, case-insensitively, and nothing else', () => {
    expect(
      osOpenGrants([
        '/d/a.sqlite',
        '/d/B.DB',
        '/d/c.sqlite3',
        '/d/d.db3',
        '/q/x.sql',
        '/q/Y.SQL',
        '/d/notes.txt',
      ]),
    ).toEqual([
      { access: 'sql', paths: ['/q/x.sql', '/q/Y.SQL'] },
      { access: 'database', paths: ['/d/a.sqlite', '/d/B.DB', '/d/c.sqlite3', '/d/d.db3'] },
    ]);
    expect(osOpenGrants(['/d/notes.txt', '/d/archive.db.zip'])).toEqual([]);
  });

  it('grants database for DuckDB files and the data files DuckDB opens as tables (WP 5.4)', () => {
    expect(
      osOpenGrants([
        '/a/b.PARQUET',
        '/a/c.ddb',
        '/a/shop.duckdb',
        '/a/e.csv',
        '/a/f.tsv',
        '/a/g.json',
        '/a/h.jsonl',
        '/a/i.ndjson',
        '/a/d.txt',
      ]),
    ).toEqual([
      {
        access: 'database',
        paths: [
          '/a/b.PARQUET',
          '/a/c.ddb',
          '/a/shop.duckdb',
          '/a/e.csv',
          '/a/f.tsv',
          '/a/g.json',
          '/a/h.jsonl',
          '/a/i.ndjson',
        ],
      },
    ]);
  });
});
