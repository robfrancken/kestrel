import {
  suiteError,
  type RepoRef,
  type ReviewRole,
  type ReviewSessionState,
  type StepResult,
} from '@suite/contracts';
import type Database from 'better-sqlite3';

import { definedOnly } from '../patch';
import type { AppStore, ReviewResultRow, ReviewSessionRow } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Review design §3.3: test sessions. The unique index lets a pull request have one session that isn't superseded;
// project_id is a foreign key (ON DELETE SET NULL) and environment_key isn't, so a session whose Project is gone
// reports no environment either. Results, submissions and evidence go with their session (ON DELETE CASCADE); a
// superseding insert moves the old session's evidence to the new one (review Phase 2 plan §3.4), and its notes (review
// Phase 3 plan §3.2.1).

interface Row {
  id: string;
  host: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  author: string;
  mine: number;
  base_ref: string;
  tested_sha: string;
  head_sha: string;
  checklist: string;
  steps: string;
  target: string;
  environment: string;
  project_id: string | null;
  environment_key: string | null;
  state: ReviewSessionState;
  closed_at: string | null;
  current_base_ref: string | null;
  updated_from: string | null;
  notified_sha: string | null;
  notified_base: string | null;
  notified_merged: number;
  mode: ReviewRole;
  left_out: number;
  explore: string | null;
  created_at: string;
  updated_at: string;
}

const toSession = (row: Row): ReviewSessionRow => ({
  id: row.id,
  repository: { host: row.host, owner: row.owner, name: row.repo },
  number: row.number,
  title: row.title,
  author: row.author,
  mine: row.mine === 1,
  baseRef: row.base_ref,
  testedSha: row.tested_sha,
  headSha: row.head_sha,
  checklist: fromJson(row.checklist),
  steps: fromJson(row.steps),
  target: fromJson(row.target),
  environment: fromJson(row.environment),
  projectId: row.project_id,
  environmentKey: row.project_id === null ? null : row.environment_key,
  state: row.state,
  closedAt: row.closed_at,
  currentBaseRef: row.current_base_ref,
  updatedFrom: row.updated_from === null ? null : fromJson(row.updated_from),
  notifiedSha: row.notified_sha,
  notifiedBase: row.notified_base,
  notifiedMerged: row.notified_merged === 1,
  mode: row.mode,
  leftOut: row.left_out,
  explore: row.explore === null ? null : fromJson(row.explore),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const NEWEST_FIRST = 'ORDER BY updated_at DESC, id DESC';

export function createReviewSessionsRepo({ db, open }: RepoContext): AppStore['reviewSessions'] {
  const insert = db.prepare(
    `INSERT INTO review_sessions (id, host, owner, repo, number, title, author, mine, base_ref, tested_sha, head_sha,
       checklist, steps, target, environment, project_id, environment_key, state, closed_at, current_base_ref,
       updated_from, notified_sha, notified_base, notified_merged, mode, left_out, explore, created_at, updated_at)
     VALUES (@id, @host, @owner, @repo, @number, @title, @author, @mine, @baseRef, @testedSha, @headSha, @checklist,
       @steps, @target, @environment, @projectId, @environmentKey, @state, @closedAt, @currentBaseRef, @updatedFrom,
       @notifiedSha, @notifiedBase, @notifiedMerged, @mode, @leftOut, @explore, @createdAt, @updatedAt)`,
  );
  const insertResult = db.prepare<[string, string, StepResult | null, string, string]>(
    'INSERT INTO review_results (session_id, step_id, result, note, updated_at) VALUES (?, ?, ?, ?, ?)',
  );
  const moveEvidence = db.prepare<[string, string]>(
    'UPDATE review_evidence SET session_id = ? WHERE session_id = ?',
  );
  const moveNotes = db.prepare<[string, string]>(
    'UPDATE review_notes SET session_id = ? WHERE session_id = ?',
  );
  // Review Phase 3 plan §3.1.6: captures move with the evidence.
  const moveCaptures = db.prepare<[string, string]>(
    'UPDATE review_captures SET session_id = ? WHERE session_id = ?',
  );
  // WP 14.14a: findings move with the evidence they copy.
  const moveFindings = db.prepare<[string, string]>(
    'UPDATE review_findings SET session_id = ? WHERE session_id = ?',
  );
  const supersede = db.prepare<[string, string]>(
    "UPDATE review_sessions SET state = 'superseded', updated_at = ? WHERE id = ?",
  );
  const get = db.prepare<[string], Row>('SELECT * FROM review_sessions WHERE id = ?');
  const current = db.prepare<[string, string, string, number], Row>(
    `SELECT * FROM review_sessions WHERE host = ? AND owner = ? AND repo = ? AND number = ? AND state <> 'superseded'`,
  );
  const update = db.prepare(
    `UPDATE review_sessions SET title = @title, head_sha = @headSha, steps = @steps, target = @target,
       environment = @environment, state = @state, closed_at = @closedAt, current_base_ref = @currentBaseRef,
       notified_sha = @notifiedSha, notified_base = @notifiedBase, notified_merged = @notifiedMerged,
       explore = @explore, updated_at = @updatedAt WHERE id = @id`,
  );
  const remove = db.prepare<[string]>('DELETE FROM review_sessions WHERE id = ?');
  const pruneClosed = db.prepare<[string]>('DELETE FROM review_sessions WHERE closed_at < ?');
  const lists = new Map<string, Database.Statement<unknown[], Row>>();
  const listStatement = (where: string): Database.Statement<unknown[], Row> => {
    let prepared = lists.get(where);
    if (!prepared)
      lists.set(
        where,
        (prepared = db.prepare<unknown[], Row>(
          `SELECT * FROM review_sessions WHERE ${where} ${NEWEST_FIRST} LIMIT ?`,
        )),
      );
    return prepared;
  };

  const insertOne = db.transaction(
    (row: ReviewSessionRow, supersedes: string | undefined, results: readonly ReviewResultRow[]) => {
      if (supersedes !== undefined) supersede.run(row.createdAt, supersedes);
      insert.run({
        id: row.id,
        host: row.repository.host,
        owner: row.repository.owner,
        repo: row.repository.name,
        number: row.number,
        title: row.title,
        author: row.author,
        mine: row.mine ? 1 : 0,
        baseRef: row.baseRef,
        testedSha: row.testedSha,
        headSha: row.headSha,
        checklist: toJson(row.checklist),
        steps: toJson(row.steps),
        target: toJson(row.target),
        environment: toJson(row.environment),
        projectId: row.projectId,
        environmentKey: row.environmentKey,
        state: row.state,
        closedAt: row.closedAt,
        currentBaseRef: row.currentBaseRef,
        updatedFrom: row.updatedFrom === null ? null : toJson(row.updatedFrom),
        notifiedSha: row.notifiedSha,
        notifiedBase: row.notifiedBase,
        notifiedMerged: row.notifiedMerged ? 1 : 0,
        mode: row.mode,
        leftOut: row.leftOut,
        explore: row.explore === null ? null : toJson(row.explore),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
      // The new row exists now, so the evidence's and the results' foreign keys hold.
      if (supersedes !== undefined) {
        moveEvidence.run(row.id, supersedes);
        moveNotes.run(row.id, supersedes);
        moveCaptures.run(row.id, supersedes);
        moveFindings.run(row.id, supersedes);
      }
      for (const result of results)
        insertResult.run(row.id, result.stepId, result.result, result.note, result.updatedAt);
    },
  );

  const read = (id: string): ReviewSessionRow | null => {
    const row = get.get(id);
    return row ? toSession(row) : null;
  };

  return {
    insert(row, supersedes, results = []) {
      open();
      insertOne(row, supersedes, results);
    },
    get(id) {
      open();
      return read(id);
    },
    current(repository: RepoRef, number: number) {
      open();
      const row = current.get(repository.host, repository.owner, repository.name, number);
      return row ? toSession(row) : null;
    },
    list({ repository, state }, limit) {
      open();
      const where: string[] = [];
      const params: unknown[] = [];
      if (repository) {
        where.push('host = ? AND owner = ? AND repo = ?');
        params.push(repository.host, repository.owner, repository.name);
      }
      if (state) {
        where.push('state = ?');
        params.push(state);
      }
      return listStatement(where.length > 0 ? where.join(' AND ') : '1')
        .all(...params, limit)
        .map(toSession);
    },
    update(id, patch) {
      open();
      const found = read(id);
      if (!found) throw suiteError('NOT_FOUND', `No review session with id ${id}`);
      const next = { ...found, ...definedOnly(patch) };
      update.run({
        id,
        title: next.title,
        headSha: next.headSha,
        steps: toJson(next.steps),
        target: toJson(next.target),
        environment: toJson(next.environment),
        state: next.state,
        closedAt: next.closedAt,
        currentBaseRef: next.currentBaseRef,
        notifiedSha: next.notifiedSha,
        notifiedBase: next.notifiedBase,
        notifiedMerged: next.notifiedMerged ? 1 : 0,
        explore: next.explore === null ? null : toJson(next.explore),
        updatedAt: next.updatedAt,
      });
    },
    remove(id) {
      open();
      remove.run(id);
    },
    pruneClosed(before) {
      open();
      return pruneClosed.run(before).changes;
    },
  };
}
