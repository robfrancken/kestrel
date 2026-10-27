import type { ProvisionRun } from '@suite/contracts';

import {
  provisionRunSummary,
  UNFINISHED_PROVISION_RUN_STATES,
  type AppStore,
  type ProvisionRunPlan,
  type StoredProvisionRun,
} from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Deploy Phase 3 plan §3.3: this machine's provisioning runs. Lists order by start time, then by rowid (the order rows
// were first put), and read only the summary columns. A Server's runs cascade with it.

interface Row {
  id: string;
  server_id: string;
  server_name: string;
  project_id: string | null;
  environment_key: string | null;
  state: ProvisionRun['state'];
  current_module: ProvisionRun['currentModule'];
  failed_module: ProvisionRun['failedModule'];
  profile_json: string;
  plan_json: string;
  modules_json: string;
  hash: string;
  approval_id: string;
  error_json: string | null;
  started_at: string;
  finished_at: string | null;
}

type SummaryRow = Pick<
  Row,
  | 'id'
  | 'server_id'
  | 'server_name'
  | 'project_id'
  | 'environment_key'
  | 'state'
  | 'current_module'
  | 'failed_module'
  | 'started_at'
  | 'finished_at'
>;

const toSummary = (row: SummaryRow) => ({
  provisionId: row.id,
  serverId: row.server_id,
  serverName: row.server_name,
  projectId: row.project_id,
  environmentKey: row.environment_key,
  state: row.state,
  currentModule: row.current_module,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  failedModule: row.failed_module,
});

const toStored = (row: Row): StoredProvisionRun => {
  const { context, rung, binding, items } = fromJson<Omit<ProvisionRunPlan, 'hash' | 'approvalId'>>(
    row.plan_json,
  );
  return {
    run: {
      ...toSummary(row),
      profile: fromJson(row.profile_json),
      modules: fromJson(row.modules_json),
      error: row.error_json === null ? null : fromJson(row.error_json),
    },
    plan: { hash: row.hash, approvalId: row.approval_id, context, rung, binding, items },
  };
};

const toRow = ({ run, plan }: StoredProvisionRun): Row => {
  const summary = provisionRunSummary(run);
  const { hash, approvalId, ...rest } = plan;
  return {
    id: summary.provisionId,
    server_id: summary.serverId,
    server_name: summary.serverName,
    project_id: summary.projectId,
    environment_key: summary.environmentKey,
    state: summary.state,
    current_module: summary.currentModule,
    failed_module: summary.failedModule,
    profile_json: toJson(run.profile),
    plan_json: toJson(rest),
    modules_json: toJson(run.modules),
    hash,
    approval_id: approvalId,
    error_json: run.error === null ? null : toJson(run.error),
    started_at: summary.startedAt,
    finished_at: summary.finishedAt,
  };
};

const COLUMNS: readonly (keyof Row)[] = [
  'id',
  'server_id',
  'server_name',
  'project_id',
  'environment_key',
  'state',
  'current_module',
  'failed_module',
  'profile_json',
  'plan_json',
  'modules_json',
  'hash',
  'approval_id',
  'error_json',
  'started_at',
  'finished_at',
];
const SUMMARY: readonly (keyof SummaryRow)[] = [
  'id',
  'server_id',
  'server_name',
  'project_id',
  'environment_key',
  'state',
  'current_module',
  'failed_module',
  'started_at',
  'finished_at',
];
const UNFINISHED = UNFINISHED_PROVISION_RUN_STATES.map((state) => `'${state}'`).join(', ');
const NEWEST_FIRST = 'ORDER BY started_at DESC, rowid DESC';

export function createProvisionRunsRepo({ db, open }: RepoContext): AppStore['provisionRuns'] {
  const put = db.prepare<[Row]>(
    `INSERT INTO provision_runs (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((c) => `@${c}`).join(', ')})
     ON CONFLICT (id) DO UPDATE SET ${COLUMNS.filter((c) => c !== 'id')
       .map((c) => `${c} = excluded.${c}`)
       .join(', ')}`,
  );
  const one = db.prepare<[string], Row>('SELECT * FROM provision_runs WHERE id = ?');
  const position = db.prepare<[string], { server_id: string; started_at: string; rowid: number }>(
    'SELECT server_id, started_at, rowid FROM provision_runs WHERE id = ?',
  );
  const page = db.prepare<
    { server: string; at: string | null; seq: number | null; limit: number },
    SummaryRow
  >(
    `SELECT ${SUMMARY.join(', ')} FROM provision_runs
     WHERE server_id = @server AND (@at IS NULL OR started_at < @at OR (started_at = @at AND rowid < @seq))
     ${NEWEST_FIRST} LIMIT @limit`,
  );
  const unfinished = db.prepare<[], Row>(
    `SELECT * FROM provision_runs WHERE state IN (${UNFINISHED}) ORDER BY started_at, rowid`,
  );
  const prune = db.prepare<[string, string, number]>(
    `DELETE FROM provision_runs WHERE server_id = ? AND state NOT IN (${UNFINISHED}) AND id NOT IN (
       SELECT id FROM provision_runs WHERE server_id = ? ${NEWEST_FIRST} LIMIT ?)`,
  );

  return {
    put(row) {
      open();
      put.run(toRow(row));
    },
    get(provisionId) {
      open();
      const row = one.get(provisionId);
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
      return { runs: rows.slice(0, limit).map(toSummary), more: rows.length > limit };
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
