import { brand } from '@suite/brand';
import {
  parseDeepLink,
  type DeployPlan,
  type DeployRunSummary,
  type HandoffEnvelope,
  type ReleaseGateResult,
} from '@suite/contracts';

import { deploys, tryCore } from './context';
import type { Frame } from './frames';

// A run's hand-offs to other applets (deploy Phase 2 plan §3.8), as plain functions of the run: which command each
// opens and with what. The views show one only while its command exists (commands.exists), so a missing applet hides
// the button. Nothing here runs on arrival: the receiving applet opens a tab or a view, and never runs the SQL.

/** A command to run and its arguments. */
export interface Handoff {
  command: string;
  args: HandoffEnvelope;
}

type RunEnvironment = Pick<DeployRunSummary, 'projectId' | 'environmentKey'>;

const envelopeOf = (run: RunEnvironment) => ({
  projectId: run.projectId,
  environmentKey: run.environmentKey,
});

/** The handoff when its command is registered, else null. */
export const available = (handoff: Handoff | null, exists: (id: string) => boolean): Handoff | null =>
  handoff !== null && exists(handoff.command) ? handoff : null;

export async function runHandoff(handoff: Handoff): Promise<void> {
  await tryCore('deploy.error.handoff', () => deploys().commands.execute(handoff.command, handoff.args));
}

/**
 * Open in {applet.review} on a release gate's row (WP 15.8): the approval view the result's link names, in the run's
 * environment. The link is read as a deep link, never followed as a URL, and only review.approvalFor opens.
 */
export function gateHandoff(run: RunEnvironment, result: Pick<ReleaseGateResult, 'link'>): Handoff | null {
  if (result.link === null) return null;
  let link: ReturnType<typeof parseDeepLink>;
  try {
    link = parseDeepLink(result.link, brand.executableName);
  } catch {
    return null;
  }
  if (link.commandId !== 'review.approvalFor') return null;
  return { command: link.commandId, args: { ...envelopeOf(run), payload: link.payload } };
}

/** The database connections linked to the run's environment (projects.resolve); none when it can't be read. */
export async function linkedConnections(run: RunEnvironment): Promise<string[]> {
  const resolved = await deploys()
    .core.projects.resolve(envelopeOf(run))
    .catch(() => null);
  return (resolved?.links ?? [])
    .filter((link) => link.applet === 'database' && link.kind === 'connection')
    .map((link) => link.targetId);
}

/**
 * Open in database (workflow 8): the plan's statements in run order, each joined with `;\n`, and its flags by statement
 * index, as database's read-only SQL review. The environment's connection is the target when it has exactly one; with
 * none there is nothing to review against, so there is no hand-off.
 */
export function sqlReviewHandoff(
  run: RunEnvironment & { plan: Pick<DeployPlan, 'migrations'> },
  connections: readonly string[],
): Handoff | null {
  const statements = run.plan.migrations.pending.flatMap((migration) => migration.statements);
  const [only] = connections;
  if (statements.length === 0 || only === undefined) return null;
  return {
    command: 'database.openSqlReview',
    args: {
      ...envelopeOf(run),
      ...(connections.length === 1 ? { targetId: only } : {}),
      payload: {
        sql: statements.map((statement) => statement.sql.replace(/;\s*$/, '')).join(';\n'),
        flags: statements.flatMap((statement, n) =>
          statement.flags.map((reason) => ({ statement: n, reason })),
        ),
      },
    },
  };
}

/** Open database (workflow 9): the environment's linked connection, or the Project overview to pick one. */
export const openDatabaseHandoff = (run: RunEnvironment): Handoff => ({
  command: 'database.openConnection',
  args: { ...envelopeOf(run), payload: {} },
});

/** New scratchpad (workflow 9): a scratchpad in `code`, on the run's environment. */
export const scratchpadHandoff = (run: RunEnvironment): Handoff => ({
  command: 'code.newScratchpad',
  args: { ...envelopeOf(run), payload: {} },
});

/** A stack frame in the user's editor, mapped from its release folder onto the Project's. */
export const frameHandoff = (run: RunEnvironment, frame: Frame): Handoff => ({
  command: 'shell.openInEditor',
  args: { ...envelopeOf(run), payload: { path: frame.path, line: frame.line, remoteRoot: frame.root } },
});
