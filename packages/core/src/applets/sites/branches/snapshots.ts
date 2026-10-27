import { randomUUID } from 'node:crypto';

import {
  isSuiteError,
  suiteError,
  type ConfirmationRequired,
  type SnapshotAction,
  type SnapshotOrigin,
  type SnapshotPlan,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { SnapshotsService } from '#core/snapshots/service';
import { canonical } from './job';
import type { PlanDeps } from './plan-common';
import { commandLine } from './recipe';
import type { SeededStore } from './seeded';

// Capture and snapshot design §10.1 (WP 13.19d): a branch's database through the snapshot engine. Copying the main
// database is the engine's clone, unmasked (the developer's own local data); Reset to clean state restores the seeded
// snapshot; remove removes the site's snapshots. The engine's own preview and approval are skipped for these (the
// review of #364), so the branch plan carries them: it builds each action with an id it chooses and keeps, shows its
// steps and the gate's answer, and is approved as a whole. Its run builds the action again with that id and runs it
// only while the engine would do exactly the steps shown, confirming only what the plan showed the gate asking for.

export type Prepare = SnapshotsService['prepare'];

/** One engine action of a branch job, as its plan showed it. */
export interface EngineRun {
  action: SnapshotAction;
  newId: string;
  made: SnapshotOrigin;
  /** The branch plan step's title. */
  title: string;
  steps: SnapshotPlan['steps'];
  /** Whether the plan showed the gate asking to confirm these steps, and to have the name typed. */
  confirm: boolean;
  typed: boolean;
}

/** The ids a plan's engine actions are built with, by what each is for: chosen once, kept with the plan for apply. */
export type PlanIds = Map<string, string>;

export function idFor(ids: PlanIds, purpose: string): string {
  let id = ids.get(purpose);
  if (id === undefined) ids.set(purpose, (id = randomUUID()));
  return id;
}

/** How a branch plan's database section shows engine steps: each one's SQL, else its title and command as a comment. */
export const shownLines = (steps: SnapshotPlan['steps']): string[] =>
  steps.map(
    (step) => step.sql ?? `-- ${step.title}${step.argv === null ? '' : `: ${commandLine(step.argv)}`}`,
  );

export interface PlannedEngine {
  run: EngineRun;
  lines: string[];
  confirmation: ConfirmationRequired | null;
  /** It replaces a database that exists: the plan has its name typed (§12, review of #392). */
  replaced: boolean;
}

/** `action` as the engine would run it now, built with the plan's id for `purpose`. */
export async function planEngine(
  deps: Pick<PlanDeps, 'snapshots'>,
  ids: PlanIds,
  purpose: string,
  action: SnapshotAction,
  title: string,
): Promise<PlannedEngine> {
  const newId = idFor(ids, purpose);
  const plan = await deps.snapshots.plan(action, newId);
  return {
    run: {
      action,
      newId,
      made: 'user',
      title,
      steps: plan.steps,
      confirm: plan.confirmation !== null,
      typed: plan.confirmation?.requireTypedName ?? false,
    },
    lines: shownLines(plan.steps),
    confirmation: plan.confirmation,
    replaced: plan.target?.replaced ?? false,
  };
}

/** Several planned actions as one database section shows them: every line, and the first confirmation asked. */
export const combined = (
  planned: readonly PlannedEngine[],
): { lines: string[]; confirmation: ConfirmationRequired | null } => ({
  lines: planned.flatMap((each) => each.lines),
  confirmation: planned.find((each) => each.confirmation !== null)?.confirmation ?? null,
});

/** The engine's clone of the main database into the branch's (§10.1: local, so never masked). */
export const cloneAction = (connectionId: string, from: string, into: string): SnapshotAction => ({
  action: 'clone',
  from: { connectionId, database: from },
  into: { connectionId, database: into },
  masking: 'none',
});

const changed = (why: string) => suiteError('PREVIEW_REQUIRED', `${why}. Plan the run again.`);

/** Runs a job's engine action when it is still the one its plan showed; PREVIEW_REQUIRED otherwise. */
export async function runEngine(
  prepare: Prepare,
  run: EngineRun,
  siteId: string | null,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const prepared = await prepare(run.action, { newId: run.newId, made: run.made, siteId }, origin, signal);
  if (canonical(prepared.plan.steps) !== canonical(run.steps))
    throw changed('The database steps differ from the plan’s');
  const asked = prepared.plan.confirmation;
  // A gate that now asks, or asks for the name typed (a team floor rose since), asks for what wasn't approved.
  if ((asked !== null && !run.confirm) || (asked?.requireTypedName === true && !run.typed))
    throw changed('The safety gate now asks more for these database steps than the plan showed');
  await prepared.run(prepared.plan.confirmation?.token);
}

export interface SeededDeps {
  prepare: Prepare;
  seeded: SeededStore;
  digest(siteRoot: string): Promise<string | null>;
  /** The snapshots there are now: the digests of others are forgotten. */
  kept?(): ReadonlySet<string>;
}

/**
 * After seeding: the seeded snapshot Reset to clean state restores, and the digest of the migrations it was seeded
 * with. Best effort: why it wasn't taken, or null. Its steps couldn't be shown before the database existed, so what the
 * gate asks to confirm here is never confirmed; a cancel still cancels the run.
 */
export async function takeSeeded(
  deps: SeededDeps,
  input: { siteId: string; target: { connectionId: string; database: string }; siteRoot: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<string | null> {
  const digest = await deps.digest(input.siteRoot);
  if (digest === null)
    return 'Its migrations, seeders or composer.lock couldn’t be read, so Reset to clean state will migrate and seed again';
  try {
    const prepared = await deps.prepare(
      { action: 'create', ...input.target },
      { newId: randomUUID(), made: 'seeded', siteId: input.siteId },
      origin,
      signal,
    );
    if (prepared.plan.confirmation !== null)
      return 'The safety gate asks to confirm this snapshot: take one from the site’s Snapshots instead';
    const made = await prepared.run(undefined);
    if (made !== null) await deps.seeded.write(made.id, digest, deps.kept?.() ?? new Set([made.id]));
    return null;
  } catch (error) {
    if (isSuiteError(error) && error.code === 'CANCELLED') throw error;
    return `No snapshot to reset from: ${isSuiteError(error) ? error.message : 'it couldn’t be taken'}`;
  }
}
