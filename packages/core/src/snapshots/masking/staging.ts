import { brand } from '@suite/brand';
import { suiteError, type CellValue, type ConnectionConfig, type SnapshotAction } from '@suite/contracts';

import { checkAppReads, collect, summaries } from '#core/runtime/table/statements';
import type { ConsoleEntryText, CoreServices, JobHandle, ManagedSession } from '#core/services';
import type { SnapshotRow } from '#core/store/types';
import { jobSession } from '#core/transfer/common';
import {
  endOwnSessions,
  gateKey,
  reindexed,
  runStatements,
  statement,
  type Built,
  type BuildContext,
} from '../engines';
import { isOwnMaskingDatabase } from '../names';
import { countOf } from '../rows/values';
import { requireLocal } from '../targets';

// A masked clone's staging database (capture and snapshot design §13.3, WP 13.19c): `<target>__masking_<id>` on the
// target's own local server, recorded before it exists, so a crash leaves it listed (as a leftover holding unmasked
// data) rather than forgotten. It is dropped only through a gated plan (the clone's own, the next clone's into that
// server, or the remove plan), and only after checking again that it is this clone's: its name, and on MySQL and
// MariaDB its marker table, `__suite_masking`, which names the clone.

export const MARKER = '__suite_masking';

/** A clone's staging record: its server name is a masking database of its own id. */
export const isStagingRecord = (row: SnapshotRow): boolean =>
  row.serverName !== null && isOwnMaskingDatabase(row.serverName, row.id);

/** A statement's rows, on `session`, with origin `restore`: a statement of the plan, which the gate has judged. */
export async function rowsOf(
  session: ManagedSession,
  sql: string,
  signal: AbortSignal,
  consoleEntry?: ConsoleEntryText,
): Promise<CellValue[][]> {
  const { collected, options } = collect(signal);
  await session.execute(sql, { origin: 'restore', ...options, ...(consoleEntry ? { consoleEntry } : {}) });
  return collected.rows;
}

/** The steps that drop a staging database, and their run: the name checked now, and the marker again in the run. */
export function stagingDrop(
  services: CoreServices,
  config: ConnectionConfig,
  staging: string,
  cloneId: string,
) {
  requireLocal(services, config.id);
  if (!isOwnMaskingDatabase(staging, cloneId))
    throw suiteError('INTERNAL', `${staging} isn’t this clone’s own staging database`);
  const dialect = services.connections.dialect(config.id);
  const q = (name: string) => dialect.quoteIdentifier(name);
  const pg = config.engine === 'postgres';
  // Postgres 13 and newer end what still holds the staging database, a cancelled tool's session too (the review of
  // #381): on {brand}'s own staging name only, checked above.
  const force = pg && (services.connections.info(config.id)?.serverVersionNumber ?? 0) >= 130000;
  const drop = `DROP DATABASE IF EXISTS ${q(staging)}${force ? ' WITH (FORCE)' : ''}`;
  const first = pg
    ? { title: `End ${brand.name}’s own sessions on ${staging}`, sql: endOwnSessions(dialect, staging) }
    : {
        title: `Check that ${staging}’s marker names this clone`,
        sql: `SELECT clone_id FROM ${q(staging)}.${q(MARKER)}`,
      };
  return {
    steps: [first, { title: `Drop ${staging}`, sql: drop }],
    async run(ctx: BuildContext, job: JobHandle): Promise<void> {
      requireLocal(services, config.id);
      if (!pg) await requireMarker(ctx, job, config, staging, cloneId, first.sql);
      await runStatements(ctx, job, config, pg ? [first.sql, drop] : [drop]);
    },
  };
}

/**
 * MySQL and MariaDB: the marker names this clone, or the database has no table at all (a crash right after CREATE
 * DATABASE) or is gone; anything else isn't dropped.
 */
async function requireMarker(
  ctx: BuildContext,
  job: JobHandle,
  config: ConnectionConfig,
  staging: string,
  cloneId: string,
  markerSql: string,
): Promise<void> {
  const { services } = ctx;
  const session = await jobSession(services, config.id, job, null);
  const marked = await rowsOf(session, markerSql, job.signal).catch(() => null);
  if (marked !== null) {
    if (marked[0]?.[0] === cloneId) return;
    throw suiteError('INTERNAL', `${staging}’s marker doesn’t name this clone: it is left as it is`);
  }
  // No marker table: {brand}'s own read of how many tables the database has.
  const sql = `SELECT count(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${session.dialect().literal(staging)}`;
  await checkAppReads(
    services.safety,
    config.id,
    `job:${job.jobId}`,
    summaries([sql], session.dialect().sqlToolsDialect),
  );
  const { collected, options } = collect(job.signal);
  await session.execute(sql, { origin: 'app', ...options });
  const [[count] = []] = collected.rows;
  if (countOf(count) > 0)
    throw suiteError(
      'INTERNAL',
      `${staging} has tables but no marker naming this clone: it is left as it is`,
    );
}

/** The remove plan of an interrupted clone's staging database: its name and marker checked, then dropped. */
export function removeStagingPlan(
  ctx: BuildContext,
  action: Extract<SnapshotAction, { action: 'remove' }>,
  row: SnapshotRow,
): Built {
  const { services } = ctx;
  const target = requireLocal(services, row.connectionId);
  const { config } = target;
  const drop = stagingDrop(services, config, row.serverName!, row.id);
  const dialect = services.connections.dialect(config.id);
  return {
    plan: {
      action: 'remove',
      target: null,
      steps: drop.steps.map((step) => ({ ...step, argv: null })),
      masking: [],
      checkByHand: [],
      estimateBytes: null,
      confirmation: null,
      warnings: [],
    },
    approval: {
      riskClass: 'write',
      target: `${config.name}/${row.serverName!}`,
      context: { tag: target.tag, name: config.name },
      summary: `Remove what an interrupted clone into ${row.database} left`,
    },
    connectionId: config.id,
    gate: {
      connectionId: config.id,
      sessionKey: gateKey(action, ctx.newId),
      statements: reindexed(drop.steps.map((step) => statement(step.sql, dialect.sqlToolsDialect))),
    },
    async run(job) {
      await drop.run(ctx, job);
      await ctx.removed(row);
      return { snapshotId: row.id, reason: 'removed' };
    },
  };
}
