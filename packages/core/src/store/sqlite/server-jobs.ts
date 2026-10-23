import type { ServerJob, ServerJobSummary } from '@suite/contracts';

import { UNFINISHED_SERVER_JOB_STATES, type AppStore, type StoredServerJob } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Deploy Phase 2 plan §2 choice 8: this machine's Server change jobs. Lists order by start time, then by rowid (the
// order rows were first put), and read only the summary columns: a change set can be large. A Server's jobs cascade
// with it.

interface Row {
  id: string;
  server_id: string;
  server_name: string;
  area: ServerJob['area'];
  action: ServerJob['action'];
  project_id: string | null;
  environment_key: string | null;
  state: ServerJob['state'];
  reverted: number;
  failed_step: ServerJob['failedStep'];
  steps_json: string;
  change_set_json: string;
  error_json: string | null;
  failed_tail: string | null;
  guard_deadline: string | null;
  run_dir: string;
  started_at: string;
  finished_at: string | null;
}

type SummaryRow = Omit<
  Row,
  'steps_json' | 'change_set_json' | 'error_json' | 'failed_tail' | 'guard_deadline' | 'run_dir'
>;

const toSummary = (row: SummaryRow): ServerJobSummary => ({
  jobId: row.id,
  serverId: row.server_id,
  serverName: row.server_name,
  area: row.area,
  action: row.action,
  projectId: row.project_id,
  environmentKey: row.environment_key,
  state: row.state,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  failedStep: row.failed_step,
  reverted: row.reverted === 1,
});

const toStored = (row: Row): StoredServerJob => ({
  job: {
    ...toSummary(row),
    steps: fromJson(row.steps_json),
    changeSet: fromJson(row.change_set_json),
    error: row.error_json === null ? null : fromJson(row.error_json),
    failedTail: row.failed_tail,
    guardDeadline: row.guard_deadline,
  },
  runDir: row.run_dir,
});

const toRow = ({ job, runDir }: StoredServerJob): Row => ({
  id: job.jobId,
  server_id: job.serverId,
  server_name: job.serverName,
  area: job.area,
  action: job.action,
  project_id: job.projectId,
  environment_key: job.environmentKey,
  state: job.state,
  reverted: job.reverted ? 1 : 0,
  failed_step: job.failedStep,
  steps_json: toJson(job.steps),
  change_set_json: toJson(job.changeSet),
  error_json: job.error === null ? null : toJson(job.error),
  failed_tail: job.failedTail,
  guard_deadline: job.guardDeadline,
  run_dir: runDir,
  started_at: job.startedAt,
  finished_at: job.finishedAt,
});

const COLUMNS: readonly (keyof Row)[] = [
  'id',
  'server_id',
  'server_name',
  'area',
  'action',
  'project_id',
  'environment_key',
  'state',
  'reverted',
  'failed_step',
  'steps_json',
  'change_set_json',
  'error_json',
  'failed_tail',
  'guard_deadline',
  'run_dir',
  'started_at',
  'finished_at',
];
const SUMMARY: readonly (keyof SummaryRow)[] = [
  'id',
  'server_id',
  'server_name',
  'area',
  'action',
  'project_id',
  'environment_key',
  'state',
  'reverted',
  'failed_step',
  'started_at',
  'finished_at',
];
const UNFINISHED = UNFINISHED_SERVER_JOB_STATES.map((state) => `'${state}'`).join(', ');
const NEWEST_FIRST = 'ORDER BY started_at DESC, rowid DESC';

export function createServerJobsRepo({ db, open }: RepoContext): AppStore['serverJobs'] {
  const put = db.prepare<[Row]>(
    `INSERT INTO server_jobs (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((c) => `@${c}`).join(', ')})
     ON CONFLICT (id) DO UPDATE SET ${COLUMNS.filter((c) => c !== 'id')
       .map((c) => `${c} = excluded.${c}`)
       .join(', ')}`,
  );
  const one = db.prepare<[string], Row>('SELECT * FROM server_jobs WHERE id = ?');
  const position = db.prepare<[string], { server_id: string; started_at: string; rowid: number }>(
    'SELECT server_id, started_at, rowid FROM server_jobs WHERE id = ?',
  );
  const page = db.prepare<
    { server: string; at: string | null; seq: number | null; limit: number },
    SummaryRow
  >(
    `SELECT ${SUMMARY.join(', ')} FROM server_jobs
     WHERE server_id = @server AND (@at IS NULL OR started_at < @at OR (started_at = @at AND rowid < @seq))
     ${NEWEST_FIRST} LIMIT @limit`,
  );
  const unfinished = db.prepare<[], Row>(
    `SELECT * FROM server_jobs WHERE state IN (${UNFINISHED}) ORDER BY started_at, rowid`,
  );
  const prune = db.prepare<[string, string, number]>(
    `DELETE FROM server_jobs WHERE server_id = ? AND state NOT IN (${UNFINISHED}) AND id NOT IN (
       SELECT id FROM server_jobs WHERE server_id = ? ${NEWEST_FIRST} LIMIT ?)`,
  );

  return {
    put(row) {
      open();
      put.run(toRow(row));
    },
    get(jobId) {
      open();
      const row = one.get(jobId);
      return row ? toStored(row) : null;
    },
    list(serverId, { after, limit }) {
      open();
      let at: string | null = null;
      let seq: number | null = null;
      if (after !== undefined) {
        const found = position.get(after);
        if (!found || found.server_id !== serverId) return null;
        ({ started_at: at, rowid: seq } = found);
      }
      const rows = page.all({ server: serverId, at, seq, limit: limit + 1 });
      return { jobs: rows.slice(0, limit).map(toSummary), more: rows.length > limit };
    },
    unfinished() {
      open();
      return unfinished.all().map(toStored);
    },
    prune(serverId, keep) {
      open();
      return prune.run(serverId, serverId, keep).changes;
    },
  };
}
