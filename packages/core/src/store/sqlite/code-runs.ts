import type { CodeRunSummary, CodeScratchpadRef } from '@suite/contracts';
import type Database from 'better-sqlite3';

import type { AppStore, CodeRunRow } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Query-lens design §6.1: each scratchpad's stored runs. seq is the storage order; rows go with their scratchpad or
// Project (ON DELETE CASCADE). Snapshots arrive compressed: the store never inflates them.

interface Row {
  seq: number;
  id: string;
  scratchpad_id: string | null;
  project_id: string | null;
  shared_file_name: string | null;
  summary: string;
  code: string;
  snapshot: Buffer;
}

const toRef = (row: Row): CodeScratchpadRef =>
  row.scratchpad_id !== null
    ? { source: 'personal', scratchpadId: row.scratchpad_id }
    : { source: 'shared', projectId: row.project_id as string, fileName: row.shared_file_name as string };

const toRun = (row: Row): CodeRunRow & { seq: number } => ({
  seq: row.seq,
  runId: row.id,
  scratchpad: toRef(row),
  summary: fromJson<CodeRunSummary>(row.summary),
  code: row.code,
  snapshot: row.snapshot,
});

/** The WHERE clause and its parameters for one scratchpad. */
const scope = (ref: CodeScratchpadRef): { where: string; params: string[] } =>
  ref.source === 'personal'
    ? { where: 'scratchpad_id = ?', params: [ref.scratchpadId] }
    : { where: 'project_id = ? AND shared_file_name = ?', params: [ref.projectId, ref.fileName] };

const ALL = { where: '1', params: [] };

export function createCodeRunsRepo({ db, open }: RepoContext): AppStore['codeRuns'] {
  const statements = new Map<string, Database.Statement<unknown[]>>();
  const statement = (sql: string): Database.Statement<unknown[]> => {
    let prepared = statements.get(sql);
    if (!prepared) statements.set(sql, (prepared = db.prepare<unknown[]>(sql)));
    return prepared;
  };

  const insert = db.prepare(
    `INSERT INTO code_runs (id, scratchpad_id, project_id, shared_file_name, summary, code, snapshot, snapshot_bytes)
     VALUES (@id, @scratchpadId, @projectId, @fileName, @summary, @code, @snapshot, @snapshotBytes)`,
  );
  const get = db.prepare<[string], Row>('SELECT * FROM code_runs WHERE id = ?');

  /**
   * Runs a write to code_runs with secure_delete on: SQLite zeroes what it frees, overflow pages included, also when an
   * insert splits a page and moves rows, which would otherwise leave copies of them behind.
   */
  const secure = <T>(write: () => T): T => {
    db.pragma('secure_delete = ON');
    try {
      return write();
    } finally {
      // The store's default.
      db.pragma('secure_delete = OFF');
    }
  };
  /**
   * A delete the user asked for (§6.6 "Deletes are real"): zeroed, then checkpointed, which writes the zeroed pages
   * into the file and empties the WAL that still held the old ones.
   */
  const erase = (write: () => void): void => {
    secure(write);
    db.pragma('wal_checkpoint(TRUNCATE)');
  };
  const remove = db.prepare<[string]>('DELETE FROM code_runs WHERE id = ?');
  const pruneTotal = db.prepare<[number]>(
    `DELETE FROM code_runs WHERE seq IN (
       SELECT seq FROM (SELECT seq, SUM(snapshot_bytes) OVER (ORDER BY seq DESC) AS total FROM code_runs)
       WHERE total > ?)`,
  );

  return {
    insert({ runId, scratchpad, summary, code, snapshot }) {
      open();
      secure(() =>
        insert.run({
          id: runId,
          scratchpadId: scratchpad.source === 'personal' ? scratchpad.scratchpadId : null,
          projectId: scratchpad.source === 'shared' ? scratchpad.projectId : null,
          fileName: scratchpad.source === 'shared' ? scratchpad.fileName : null,
          summary: toJson(summary),
          code,
          snapshot,
          snapshotBytes: snapshot.byteLength,
        }),
      );
    },
    list(ref, { beforeSeq, limit }) {
      open();
      const { where, params } = scope(ref);
      const rows = statement(
        `SELECT seq, summary FROM code_runs WHERE ${where} AND seq < ? ORDER BY seq DESC LIMIT ?`,
      ).all(...params, beforeSeq ?? Number.MAX_SAFE_INTEGER, limit + 1) as Pick<Row, 'seq' | 'summary'>[];
      const kept = rows.slice(0, limit);
      return {
        runs: kept.map((row) => ({ seq: row.seq, summary: fromJson<CodeRunSummary>(row.summary) })),
        nextSeq: rows.length > limit ? (kept.at(-1)?.seq ?? null) : null,
      };
    },
    get(runId) {
      open();
      const row = get.get(runId);
      return row ? toRun(row) : null;
    },
    remove(runId) {
      open();
      erase(() => remove.run(runId));
    },
    clear(ref) {
      open();
      const { where, params } = scope(ref);
      erase(() => statement(`DELETE FROM code_runs WHERE ${where}`).run(...params));
    },
    pruneScratchpads(keep, ref) {
      open();
      const { where, params } = ref ? scope(ref) : ALL;
      return secure(
        () =>
          statement(
            `DELETE FROM code_runs WHERE seq IN (
           SELECT seq FROM (
             SELECT seq, ROW_NUMBER() OVER (
               PARTITION BY scratchpad_id, project_id, shared_file_name ORDER BY seq DESC) AS n
             FROM code_runs WHERE ${where})
           WHERE n > ?)`,
          ).run(...params, keep).changes,
      );
    },
    pruneTotal(maxBytes) {
      open();
      return secure(() => pruneTotal.run(maxBytes).changes);
    },
  };
}
