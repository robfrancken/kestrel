import {
  BRANCH_DATABASE_MODES,
  BRANCH_STEPS,
  BranchNameSchema,
  isUntrustedBranchRun,
  RemoteRefSchema,
  type BranchDatabaseMode,
  type BranchPlan,
  type BranchPlanRequest,
  type BranchPlanStep,
  type BranchPullRequest,
  type BranchRefs,
  type BranchRunOutcome,
  type BranchStepState,
  type BranchWarning,
  type CoreEvents,
  type HandoffEnvelope,
  type Site,
} from '@suite/contracts';
import type { SqlDialect } from '@suite/sql-tools';

// The Run branch dialog's rules as plain functions (local sites design §9, §11.1; WP 13.12a), so the dialog and its
// store stay thin. The renderer only shows the plan the core built: it never builds argv, SQL or `.env` values. What
// it sends back is the plan's id, so what the user reviewed is what runs.

/** The branch site's run log: the core writes each step's output to it (local sites plan 13.7, item 17). */
export const RUN_LOG = 'branch-run';

/** sites.runBranch's payload (hand-off catalogue, workflow 7). */
export interface RunBranchPayload {
  branch: string;
  remoteRef?: string;
  pullRequest?: BranchPullRequest;
}

/** What a create plan is asked for: the Project, the ref field as typed, and the database choice. */
export interface CreateForm {
  projectId: string;
  environmentKey: string | null;
  text: string;
  /** A hand-off's branch and ref, which hold while the field still shows that branch. */
  handed: { branch: string; remoteRef: string | null } | null;
  pullRequest: BranchPullRequest | null;
  database: BranchDatabaseMode;
}

export interface BranchRef {
  branch: string;
  remoteRef?: string;
}

const PULL_NUMBER = /^#([1-9][0-9]{0,9})$/;
const PULL_REF = /^refs\/pull\/([1-9][0-9]{0,9})\/head$/;

const validBranch = (branch: string): boolean => BranchNameSchema.safeParse(branch).success;
const validRemoteRef = (ref: string): boolean => RemoteRefSchema.safeParse(ref).success;

/**
 * The ref field (§11.1): a branch, `origin/<branch>` or `refs/heads/<branch>` (fetched from origin), or a pull request
 * as `#<n>` or `refs/pull/<n>/head`, which runs as `pr-<n>` (review design §3.4). Any other `refs/` is refused: run
 * branch fetches nothing else. A leading `#` is always a pull request. Null when the text is none of these.
 */
export function parseRef(text: string): BranchRef | null {
  const trimmed = text.trim();
  const pull = PULL_NUMBER.exec(trimmed) ?? PULL_REF.exec(trimmed);
  if (pull) return { branch: `pr-${pull[1]}`, remoteRef: `refs/pull/${pull[1]}/head` };
  if (trimmed.startsWith('#')) return null;
  let ref: BranchRef;
  if (trimmed.startsWith('refs/')) {
    if (!trimmed.startsWith('refs/heads/')) return null;
    ref = { branch: trimmed.slice('refs/heads/'.length), remoteRef: trimmed };
  } else if (trimmed.startsWith('origin/')) {
    const branch = trimmed.slice('origin/'.length);
    ref = { branch, remoteRef: `refs/heads/${branch}` };
  } else ref = { branch: trimmed };
  if (!validBranch(ref.branch) || (ref.remoteRef !== undefined && !validRemoteRef(ref.remoteRef)))
    return null;
  return ref;
}

/**
 * The ref field's suggestions (sites.branches.refs, ROB-164): the local branches, then origin's as `origin/<branch>`,
 * so picking one fetches it. A local branch the field would read as something else (`origin/x`, `#12`) is left out.
 */
export function branchSuggestions(refs: BranchRefs): string[] {
  return [
    ...refs.local.filter((branch) => {
      const read = parseRef(branch);
      return read !== null && read.remoteRef === undefined;
    }),
    ...refs.remote.map((branch) => `origin/${branch}`),
  ];
}

/** sites.runBranch's arguments as the dialog's form; null without a Project to run a branch of. */
export function prefill(
  args: HandoffEnvelope<RunBranchPayload>,
  windowProjectId: string | null,
): CreateForm | null {
  const projectId = args.projectId ?? windowProjectId;
  if (projectId === undefined || projectId === null) return null;
  const { branch, remoteRef, pullRequest } = args.payload;
  return {
    projectId,
    environmentKey: args.environmentKey ?? null,
    text: branch,
    handed: { branch, remoteRef: remoteRef ?? null },
    pullRequest: pullRequest ?? null,
    database: 'seed',
  };
}

/** The form's branch and ref: the hand-off's while the field shows its branch, else the text read afresh. */
export function refOf(form: CreateForm): BranchRef | null {
  const handed = form.handed;
  if (handed === null || form.text.trim() !== handed.branch) return parseRef(form.text);
  if (!validBranch(handed.branch) || (handed.remoteRef !== null && !validRemoteRef(handed.remoteRef)))
    return null;
  return handed.remoteRef === null
    ? { branch: handed.branch }
    : { branch: handed.branch, remoteRef: handed.remoteRef };
}

/** The plan request for the form; null while the field isn't a branch the core would take. */
export function createRequest(form: CreateForm): BranchPlanRequest | null {
  const ref = refOf(form);
  if (ref === null) return null;
  const handed = form.handed !== null && form.text.trim() === form.handed.branch;
  return {
    kind: 'create',
    projectId: form.projectId,
    ...(form.environmentKey === null ? {} : { environmentKey: form.environmentKey }),
    ...ref,
    database: form.database,
    ...(handed && form.pullRequest !== null ? { pullRequest: form.pullRequest } : {}),
  };
}

/**
 * The plan request for the form: a create, or, when the Project runs that branch already, an update of its branch site
 * to the branch's new head, which keeps its database (review Phase 2 plan §1.2 item 1). The hand-off's pull request goes
 * with either, so an update is pinned to the commit reviewed. Null while the field isn't a branch the core would take.
 */
type BranchSite = Pick<Site, 'id' | 'projectId'> & {
  branch: { name: string; worktreeOwner?: 'sites' | 'user' } | null;
};

/**
 * The branch site that runs the form's branch in the user's own worktree (adopted, #347 review): {brand} never updates
 * it, as moving it to a new head would detach the HEAD of a checkout that isn't {brand}'s.
 */
export function userWorktreeSite(form: CreateForm, sites: readonly BranchSite[]): BranchSite | null {
  const create = createRequest(form);
  if (create?.kind !== 'create') return null;
  return (
    sites.find(
      (site) =>
        site.projectId === create.projectId &&
        site.branch?.name === create.branch &&
        site.branch.worktreeOwner === 'user',
    ) ?? null
  );
}

export function planRequest(form: CreateForm, sites: readonly BranchSite[]): BranchPlanRequest | null {
  const create = createRequest(form);
  if (create?.kind !== 'create') return create;
  if (userWorktreeSite(form, sites) !== null) return null;
  const running = sites.find(
    (site) => site.projectId === create.projectId && site.branch?.name === create.branch,
  );
  if (running === undefined) return create;
  return {
    kind: 'update',
    siteId: running.id,
    ...(create.pullRequest === undefined ? {} : { pullRequest: create.pullRequest }),
  };
}

/** The snapshot engine's steps (WP 13.19d), labelled here as BRANCH_STEPS are. */
const SNAPSHOT_STEPS: readonly string[] = ['copyDatabase', 'restoreSeeded', 'snapshot', 'removeSnapshots'];

/**
 * A step's label (an i18n key under `sites.branch.step`), numbered for the recipe's `setup.<n>` and `build.<n>`; null
 * for an id this version doesn't know, which shows the core's own title.
 */
export function stepLabel(id: string, kind: BranchPlan['kind']): { key: string; n: number | null } | null {
  const [base = id, number] = id.split('.');
  if (!(BRANCH_STEPS as readonly string[]).includes(base) && !SNAPSHOT_STEPS.includes(base)) return null;
  const key = base === 'database' && kind === 'resetDatabase' ? 'recreateDatabase' : base;
  return { key, n: number === undefined ? null : Number(number) };
}

/** A step's name as shown: its label, else the core's own title (a step this version has no label for). */
export function stepTitle(
  step: Pick<BranchPlanStep, 'id' | 'title'>,
  kind: BranchPlan['kind'],
  t: (key: string, params: Record<string, unknown>) => string,
): string {
  const label = stepLabel(step.id, kind);
  return label === null ? step.title : t(`sites.branch.step.${label.key}`, { n: label.n ?? 0 });
}

/**
 * Whether a plan runs code that may be someone else's: a fork's pull request, or a pull request's ref that doesn't
 * say it isn't one (the contract's isUntrustedBranchRun, from what the plan shows).
 */
export const planIsUntrusted = (plan: Pick<BranchPlan, 'head' | 'pullRequest'>): boolean =>
  isUntrustedBranchRun({
    remoteRef: plan.head.ref,
    ...(plan.pullRequest === null ? {} : { pullRequest: plan.pullRequest }),
  });

/**
 * A warning's string under `sites.branch.warning`: a fork's names its author, a pull request of unknown origin can't;
 * an update keeps a dirty worktree's changes, where a remove deletes them.
 */
export function warningKey(warning: BranchWarning, plan: Pick<BranchPlan, 'pullRequest' | 'kind'>): string {
  if (warning === 'fork' && plan.pullRequest === null) return 'forkUnknown';
  if (warning === 'dirtyWorktree' && plan.kind === 'update') return 'dirtyWorktreeUpdate';
  return warning;
}

/** The key the core gives an untrusted run a new value for (core branches/env.ts), so the site boots. */
const GENERATED_KEY = 'APP_KEY';

export type EnvRow =
  | { kind: 'masked' }
  | { kind: 'generated' }
  | { kind: 'added'; to: string }
  | { kind: 'removed'; from: string }
  | { kind: 'changed'; from: string; to: string };

/**
 * One `.env` change as the plan shows it. A masked change has no value at all (§4.9): it shows none, and an untrusted
 * run's APP_KEY says it is a new one.
 */
export function envRow(row: BranchPlan['env'][number], untrusted = false): EnvRow {
  if (row.masked) return untrusted && row.key === GENERATED_KEY ? { kind: 'generated' } : { kind: 'masked' };
  if (row.from === null) return { kind: 'added', to: row.to ?? '' };
  if (row.to === null) return { kind: 'removed', from: row.from };
  return { kind: 'changed', from: row.from, to: row.to };
}

/** The engines whose main database a branch can copy: SQLite's file, and the others through the snapshot engine. */
const COPIES = new Set(['sqlite', 'mysql', 'mariadb', 'postgres', 'pgsql']);

/**
 * The database choice (D6, seed first); `copy` copies the main database (WP 13.19d: MySQL, MariaDB and Postgres too),
 * and is never offered to an untrusted run, whose code would get the main database.
 */
export function databaseModes(engine: string | null, untrusted = false): BranchDatabaseMode[] {
  return BRANCH_DATABASE_MODES.filter(
    (mode) => mode !== 'copy' || (engine !== null && COPIES.has(engine) && !untrusted),
  );
}

const CARD_ORDER: readonly BranchDatabaseMode[] = ['copy', 'seed', 'migrate', 'empty'];

/** Run a branch's database choice (UI-6): the first two modes as cards, a copy first, and the rest under More. */
export function databaseCards(modes: readonly BranchDatabaseMode[]): {
  cards: BranchDatabaseMode[];
  more: BranchDatabaseMode[];
} {
  const ordered = CARD_ORDER.filter((mode) => modes.includes(mode));
  return { cards: ordered.slice(0, 2), more: ordered.slice(2) };
}

const DIALECTS: Readonly<Record<string, SqlDialect>> = {
  postgres: 'postgres',
  pgsql: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
};

export const sqlDialect = (engine: string): SqlDialect => DIALECTS[engine] ?? 'generic';

/** Whether Run applies: a plan is in, and a dirty worktree's remove has its typed text. */
export function canApply(plan: BranchPlan | null, typed: string): boolean {
  if (plan === null) return false;
  return plan.approval.typedText === null || typed === plan.approval.typedText;
}

export type StepProgress = BranchStepState | 'pending' | 'cancelled';

/** A run as the dialog shows it: each step of the applied plan, and how it ended. */
export interface RunView {
  runId: string;
  siteId: string;
  steps: Record<string, StepProgress>;
  outcome: BranchRunOutcome | null;
  /** The step that failed and the core's short reason (never tool output: the run log has that). */
  failed: { step: string; detail: string | null } | null;
}

export function startRun(plan: BranchPlan, run: { runId: string; siteId: string }): RunView {
  return {
    ...run,
    steps: Object.fromEntries(plan.steps.map((step) => [step.id, 'pending' as const])),
    outcome: null,
    failed: null,
  };
}

/** sites.branches.progress for this run. */
export function onProgress(view: RunView, event: CoreEvents['sites.branches.progress']): RunView {
  if (event.runId !== view.runId) return view;
  return {
    ...view,
    steps: { ...view.steps, [event.step]: event.state },
    failed: event.state === 'failed' ? { step: event.step, detail: event.detail ?? null } : view.failed,
  };
}

/** sites.branches.finished for this run: a cancel marks the step it stopped. */
export function onFinished(view: RunView, event: CoreEvents['sites.branches.finished']): RunView {
  if (event.runId !== view.runId) return view;
  const steps = { ...view.steps };
  if (event.outcome === 'cancelled' && event.step !== undefined) steps[event.step] = 'cancelled';
  if (event.outcome === 'failed' && event.step !== undefined) steps[event.step] = 'failed';
  const failed =
    event.outcome === 'failed'
      ? { step: event.step ?? view.failed?.step ?? '', detail: view.failed?.detail ?? null }
      : null;
  return { ...view, steps, outcome: event.outcome, failed };
}
