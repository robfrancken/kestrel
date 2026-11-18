import {
  DEPLOY_FINAL_STATES,
  type DeployRunServer,
  type DeployRunState,
  type DeployStep,
  type DeployTimelineGate,
} from '@suite/contracts';

import type { AppStore, StoredDeployRun } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Deploy applet design §3.9: this machine's deploy runs. Lists order by start time, then by rowid (the order rows were
// first put), so runs that started in the same millisecond keep their order. A Project's runs cascade with it; a
// removed Server leaves server_id null. A run on several Servers keeps its legs in servers_json (deploy Phase 2 plan
// §3.7): NULL for a run on one Server. gates_json holds the release gates its approval went on (WP 15.8), NULL for none.

interface Row {
  id: string;
  project_id: string;
  environment_key: string;
  server_id: string | null;
  server_name: string;
  kind: StoredDeployRun['run']['kind'];
  strategy: StoredDeployRun['run']['strategy'];
  path: string;
  branch: string | null;
  ref: string | null;
  sha: string | null;
  commit_subject: string | null;
  release_id: string | null;
  previous_release_id: string | null;
  state: DeployRunState;
  live: number;
  reverted_to: string | null;
  approval_id: string | null;
  plan_hash: string | null;
  steps_json: string;
  migrations_json: string | null;
  recipe_json: string;
  failed_step: string | null;
  failed_tail: string | null;
  error_code: string | null;
  error_message: string | null;
  started_at: string;
  finished_at: string | null;
  servers_json: string | null;
  server_count: number;
  partial: number;
  gates_json: string | null;
}

const toStored = (row: Row): StoredDeployRun => ({
  run: {
    deployId: row.id,
    projectId: row.project_id,
    environmentKey: row.environment_key,
    kind: row.kind,
    strategy: row.strategy,
    serverId: row.server_id,
    serverName: row.server_name,
    path: row.path,
    branch: row.branch,
    sha: row.sha,
    commitSubject: row.commit_subject,
    releaseId: row.release_id,
    state: row.state,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    failedStep: row.failed_step,
    revertedTo: row.reverted_to,
    live: row.live === 1,
    ref: row.ref,
    previousReleaseId: row.previous_release_id,
    approvalId: row.approval_id,
    steps: fromJson<DeployStep[]>(row.steps_json),
    failedTail: row.failed_tail,
    error:
      row.error_code === null
        ? null
        : { code: row.error_code as never, message: row.error_message ?? '', retryable: false },
    servers: row.servers_json === null ? [] : fromJson<DeployRunServer[]>(row.servers_json),
    serverCount: row.server_count,
    partial: row.partial === 1,
  },
  planHash: row.plan_hash,
  migrations: row.migrations_json === null ? null : fromJson(row.migrations_json),
  recipe: row.recipe_json,
  ...(row.gates_json === null ? {} : { gates: fromJson<DeployTimelineGate[]>(row.gates_json) }),
});

const toRow = ({ run, planHash, migrations, recipe, gates = [] }: StoredDeployRun): Row => ({
  id: run.deployId,
  project_id: run.projectId,
  environment_key: run.environmentKey,
  server_id: run.serverId,
  server_name: run.serverName,
  kind: run.kind,
  strategy: run.strategy,
  path: run.path,
  branch: run.branch,
  ref: run.ref,
  sha: run.sha,
  commit_subject: run.commitSubject,
  release_id: run.releaseId,
  previous_release_id: run.previousReleaseId,
  state: run.state,
  live: run.live ? 1 : 0,
  reverted_to: run.revertedTo,
  approval_id: run.approvalId,
  plan_hash: planHash,
  steps_json: toJson(run.steps),
  migrations_json: migrations === null ? null : toJson(migrations),
  recipe_json: recipe,
  failed_step: run.failedStep,
  failed_tail: run.failedTail,
  error_code: run.error?.code ?? null,
  error_message: run.error?.message ?? null,
  started_at: run.startedAt,
  finished_at: run.finishedAt,
  servers_json: run.servers.length === 0 ? null : toJson(run.servers),
  server_count: run.serverCount,
  partial: run.partial ? 1 : 0,
  gates_json: gates.length === 0 ? null : toJson(gates),
});

const COLUMNS: readonly (keyof Row)[] = [
  'id',
  'project_id',
  'environment_key',
  'server_id',
  'server_name',
  'kind',
  'strategy',
  'path',
  'branch',
  'ref',
  'sha',
  'commit_subject',
  'release_id',
  'previous_release_id',
  'state',
  'live',
  'reverted_to',
  'approval_id',
  'plan_hash',
  'steps_json',
  'migrations_json',
  'recipe_json',
  'failed_step',
  'failed_tail',
  'error_code',
  'error_message',
  'started_at',
  'finished_at',
  'servers_json',
  'server_count',
  'partial',
  'gates_json',
];
const FINAL = DEPLOY_FINAL_STATES.map((state) => `'${state}'`).join(', ');
const NEWEST_FIRST = 'ORDER BY started_at DESC, rowid DESC';

export function createDeployRunsRepo({ db, open }: RepoContext): AppStore['deployRuns'] {
  const put = db.prepare<[Row]>(
    `INSERT INTO deploy_runs (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((c) => `@${c}`).join(', ')})
     ON CONFLICT (id) DO UPDATE SET ${COLUMNS.filter((c) => c !== 'id')
       .map((c) => `${c} = excluded.${c}`)
       .join(', ')}`,
  );
  const one = db.prepare<[string], Row & { rowid: number }>('SELECT rowid, * FROM deploy_runs WHERE id = ?');
  const page = db.prepare<
    { project: string; environment: string | null; at: string | null; seq: number | null; limit: number },
    Row
  >(
    `SELECT * FROM deploy_runs
     WHERE project_id = @project AND (@environment IS NULL OR environment_key = @environment)
       AND (@at IS NULL OR started_at < @at OR (started_at = @at AND rowid < @seq))
     ${NEWEST_FIRST} LIMIT @limit`,
  );
  const unfinished = db.prepare<[], Row>(
    `SELECT * FROM deploy_runs WHERE state NOT IN (${FINAL}) ORDER BY started_at, rowid`,
  );
  const lastSucceeded = db.prepare<[string, string], Row>(
    `SELECT * FROM deploy_runs WHERE project_id = ? AND environment_key = ? AND kind = 'deploy'
       AND state = 'succeeded' ${NEWEST_FIRST} LIMIT 1`,
  );
  const recent = db.prepare<[number], Row>(`SELECT * FROM deploy_runs ${NEWEST_FIRST} LIMIT ?`);
  const prune = db.prepare<[string, string, number]>(
    `DELETE FROM deploy_runs WHERE project_id = ? AND state IN (${FINAL}) AND id NOT IN (
       SELECT id FROM deploy_runs WHERE project_id = ? ${NEWEST_FIRST} LIMIT ?)`,
  );

  return {
    put(row) {
      open();
      put.run(toRow(row));
    },
    get(deployId) {
      open();
      const row = one.get(deployId);
      return row ? toStored(row) : null;
    },
    list(projectId, { environmentKey, after, limit }) {
      open();
      let at: string | null = null;
      let seq: number | null = null;
      if (after !== undefined) {
        const found = one.get(after);
        if (
          !found ||
          found.project_id !== projectId ||
          (environmentKey !== undefined && found.environment_key !== environmentKey)
        )
          return null;
        ({ started_at: at, rowid: seq } = found);
      }
      const rows = page.all({
        project: projectId,
        environment: environmentKey ?? null,
        at,
        seq,
        limit: limit + 1,
      });
      return { runs: rows.slice(0, limit).map(toStored), more: rows.length > limit };
    },
    unfinished() {
      open();
      return unfinished.all().map(toStored);
    },
    lastSucceeded(projectId, environmentKey) {
      open();
      const row = lastSucceeded.get(projectId, environmentKey);
      return row ? toStored(row) : null;
    },
    prune(projectId, keep) {
      open();
      return prune.run(projectId, projectId, keep).changes;
    },
    recent(limit) {
      open();
      return recent.all(limit).map(toStored);
    },
  };
}
