import type { SmokeRun, SmokeRunSummary } from '@suite/contracts';

import type { AppStore } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Deploy Phase 4 plan §3.1.2 (DEPLOY-38): a deploy's smoke runs. Lists order by start time, then by rowid (the order
// rows were first put), and read only the summary columns. A run cascades with its deploy run.

interface Row {
  id: string;
  deploy_id: string;
  project_id: string;
  environment_key: string;
  trigger: SmokeRun['trigger'];
  state: SmokeRun['state'];
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
  checks_json: string;
  started_at: string;
  finished_at: string | null;
}

type SummaryRow = Omit<Row, 'checks_json'>;

const toSummary = (row: SummaryRow): SmokeRunSummary => ({
  smokeRunId: row.id,
  deployId: row.deploy_id,
  projectId: row.project_id,
  environmentKey: row.environment_key,
  trigger: row.trigger,
  state: row.state,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  passed: row.passed,
  failed: row.failed,
  errors: row.errors,
  skipped: row.skipped,
});

const toRow = (run: SmokeRun): Row => ({
  id: run.smokeRunId,
  deploy_id: run.deployId,
  project_id: run.projectId,
  environment_key: run.environmentKey,
  trigger: run.trigger,
  state: run.state,
  passed: run.passed,
  failed: run.failed,
  errors: run.errors,
  skipped: run.skipped,
  checks_json: toJson(run.checks),
  started_at: run.startedAt,
  finished_at: run.finishedAt,
});

const COLUMNS: readonly (keyof Row)[] = [
  'id',
  'deploy_id',
  'project_id',
  'environment_key',
  'trigger',
  'state',
  'passed',
  'failed',
  'errors',
  'skipped',
  'checks_json',
  'started_at',
  'finished_at',
];
const SUMMARY = COLUMNS.filter((column) => column !== 'checks_json');
const NEWEST_FIRST = 'ORDER BY started_at DESC, rowid DESC';

export function createDeploySmokeRunsRepo({ db, open }: RepoContext): AppStore['deploySmokeRuns'] {
  const put = db.prepare<[Row]>(
    `INSERT INTO deploy_smoke_runs (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((c) => `@${c}`).join(', ')})
     ON CONFLICT (id) DO UPDATE SET ${COLUMNS.filter((c) => c !== 'id')
       .map((c) => `${c} = excluded.${c}`)
       .join(', ')}`,
  );
  const one = db.prepare<[string], Row>('SELECT * FROM deploy_smoke_runs WHERE id = ?');
  const list = db.prepare<[string, string, number], SummaryRow>(
    `SELECT ${SUMMARY.join(', ')} FROM deploy_smoke_runs WHERE project_id = ? AND environment_key = ?
     ${NEWEST_FIRST} LIMIT ?`,
  );
  const prune = db.prepare<[string, string, string, string, number]>(
    `DELETE FROM deploy_smoke_runs WHERE project_id = ? AND environment_key = ? AND id NOT IN (
       SELECT id FROM deploy_smoke_runs WHERE project_id = ? AND environment_key = ? ${NEWEST_FIRST} LIMIT ?)`,
  );

  return {
    put(run) {
      open();
      put.run(toRow(run));
    },
    get(smokeRunId) {
      open();
      const row = one.get(smokeRunId);
      return row ? { ...toSummary(row), checks: fromJson(row.checks_json) } : null;
    },
    list(projectId, environmentKey, limit) {
      open();
      return list.all(projectId, environmentKey, limit).map(toSummary);
    },
    prune(projectId, environmentKey, keep) {
      open();
      return prune.run(projectId, environmentKey, projectId, environmentKey, keep).changes;
    },
  };
}
