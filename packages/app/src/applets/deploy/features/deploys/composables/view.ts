import { brand } from '@suite/brand';
import {
  DEPLOY_FINAL_STATES,
  type DeployMigrations,
  type DeployPlan,
  type DeployPlanStep,
  type DeployProjectSection,
  type DeployRunServer,
  type DeployRunServerState,
  type DeployRunState,
  type DeployStatement,
  type DeployStep,
  type DeployTarget,
  type DeployWarning,
} from '@suite/contracts';

// What the deploy views show (deploy applet design §4.1), as plain functions of the contract's values, so the views stay
// thin and the rules are unit-tested.

export type Tone = 'success' | 'warning' | 'neutral' | 'danger';

const TONES: Readonly<Record<DeployRunState, Tone>> = {
  preparing: 'warning',
  awaitingApproval: 'warning',
  running: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  discarded: 'neutral',
  detached: 'warning',
};

/** The state pill's and the sidebar dot's tone: always shown with the state in words. */
export const runTone = (state: DeployRunState): Tone => TONES[state];

export const isFinal = (state: DeployRunState): boolean => DEPLOY_FINAL_STATES.includes(state);

/**
 * Why Deploy, Rollback and Checks are off for the target, as the i18n key of a sentence (`{environment}`, `{project}`);
 * null when they're on. A recipe waiting for approval still deploys: the deploy asks for it.
 */
export const deployOff = (target: Pick<DeployTarget, 'problem'>): string | null =>
  target.problem === null || target.problem === 'recipeNotApproved'
    ? null
    : `deploy.off.target.${target.problem}`;

const LEG_TONES: Readonly<Record<DeployRunServerState, Tone>> = {
  pending: 'neutral',
  preparing: 'warning',
  prepared: 'warning',
  preswitch: 'warning',
  waiting: 'warning',
  switching: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  reverted: 'danger',
};

/** One Server's leg of a run on several Servers (deploy Phase 2 plan §3.7), always with its state in words. */
export const legTone = (state: DeployRunServerState): Tone => LEG_TONES[state];

/**
 * The barrier (§3.7): no Server switches before every Server finished its `preswitch`. While some wait there, the
 * Servers still in `preswitch` are the ones they wait for.
 */
export function barrierWaitingFor(legs: readonly Pick<DeployRunServer, 'serverName' | 'state'>[]): string[] {
  if (!legs.some((leg) => leg.state === 'waiting')) return [];
  return legs.filter((leg) => leg.state === 'preswitch').map((leg) => leg.serverName);
}

export const shortSha = (sha: string | null): string => (sha === null ? '' : sha.slice(0, 7));

/** A duration as whole minutes and two-digit seconds ("1m 12s", "0m 08s"); null without one. */
export function formatDuration(ms: number | null): { m: number; s: string } | null {
  if (ms === null) return null;
  const seconds = Math.max(0, Math.round(ms / 1000));
  return { m: Math.floor(seconds / 60), s: String(seconds % 60).padStart(2, '0') };
}

/**
 * A step's name for the locale (`deploy.step.<key>`): a built-in by its id, a recipe line by its list and number
 * (`build:2` is build 2).
 */
export function stepName(id: string): { key: string; n?: number } {
  const [key = id, n] = id.split(':');
  return n === undefined ? { key } : { key, n: Number(n) };
}

/** A run's step in words: its command line, or the built-in's name. */
export function stepLabel(
  step: Pick<DeployStep, 'id' | 'command'>,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  if (step.command !== null) return step.command;
  const name = stepName(step.id);
  return t(`deploy.step.${name.key}`, { n: name.n ?? 0 });
}

/** What runs after approval, as the plan's "Then:" line: each recipe list once with its count, built-ins by name. */
export function planThen(steps: readonly DeployPlanStep[]): { key: string; n?: number }[] {
  const after = steps.filter((step) => step.stage !== 'prepare');
  const out: { key: string; n?: number }[] = [];
  for (const step of after) {
    const name = stepName(step.id);
    const last = out.at(-1);
    if (name.n === undefined) out.push({ key: name.key });
    else if (last?.key === name.key && last.n !== undefined) last.n += 1;
    else out.push({ key: name.key, n: 1 });
  }
  return out;
}

/** Cancel asks first while `migrate` runs: migrations that ran stay (§3.7). */
export const canCancelQuietly = (steps: readonly Pick<DeployStep, 'id' | 'state'>[]): boolean =>
  !steps.some((step) => step.id === 'migrate' && step.state === 'running');

export interface ShownStatement extends DeployStatement {
  migration: string;
}

/** Every pending statement with its migration's name, the flagged ones first (§3.5), otherwise in run order. */
export function orderedStatements(migrations: DeployMigrations): ShownStatement[] {
  const all = migrations.pending.flatMap((migration) =>
    migration.statements.map((statement) => ({ ...statement, migration: migration.name })),
  );
  return [...all.filter((s) => s.flags.length > 0), ...all.filter((s) => s.flags.length === 0)];
}

/**
 * The plan's warnings as shown. The core also warns `noMigrationPreview` when the preview is off or the recipe is a
 * script, but raises the rung to `typed` only when the preview failed, which is what the warning says.
 */
export const planWarnings = (plan: Pick<DeployPlan, 'warnings' | 'migrations'>): DeployWarning[] =>
  plan.warnings.filter((warning) => warning !== 'noMigrationPreview' || plan.migrations.status === 'failed');

/**
 * The command lines an environment's recipe runs, in run order, its overrides applied: what main's "Run a program?" box
 * approves (review of #147). The core resolves the defaults (a missing `migrate`) itself, so its list can be longer.
 */
export function recipeCommands(section: DeployProjectSection, environmentKey: string): string[] {
  const settings = section.environments[environmentKey];
  if (settings === undefined) return [];
  const { recipe } = section;
  if (recipe.strategy === 'script') return [...recipe.steps];
  const overrides = settings.overrides ?? {};
  return [
    ...(overrides.build ?? recipe.build),
    ...(recipe.migrate ? [recipe.migrate.run] : []),
    ...(overrides.beforeSwitch ?? recipe.beforeSwitch),
    ...(overrides.afterSwitch ?? recipe.afterSwitch),
  ];
}

/** How long ago something happened, in the largest whole unit ("2h"); null without a time. */
export function age(
  iso: string | null,
  now: number,
): { unit: 'minutes' | 'hours' | 'days'; n: number } | null {
  if (iso === null) return null;
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (Number.isNaN(minutes)) return null;
  if (minutes < 60) return { unit: 'minutes', n: minutes };
  if (minutes < 24 * 60) return { unit: 'hours', n: Math.floor(minutes / 60) };
  return { unit: 'days', n: Math.floor(minutes / (24 * 60)) };
}

/** The most Servers named one by one; past it, an environment's Servers are counted. */
export const SERVERS_NAMED = 3;

/** An environment's linked Servers' names, the migrate one first (`servers`; before WP 15.9, the one `server`). */
export function targetServerNames(target: Pick<DeployTarget, 'server' | 'servers'>): string[] {
  if (target.servers.length > 0) return target.servers.map((server) => server.name);
  return target.server === null ? [] : [target.server.name];
}

/**
 * Where an environment deploys to, in words: "servers · path", the servers alone, or that none is linked. Every linked
 * Server is named, or counted past SERVERS_NAMED.
 */
export function targetWhere(
  target: Pick<DeployTarget, 'server' | 'servers' | 'settings'>,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  const names = targetServerNames(target);
  const path = target.settings?.path ?? null;
  if (names.length === 0) return t('deploy.sidebar.noServer');
  const server =
    names.length > SERVERS_NAMED ? t('deploy.toolbar.servers', { count: names.length }) : names.join(', ');
  return path === null ? server : t('deploy.sidebar.where', { server, path });
}

/**
 * An environment's state in the list of environments, in words and its tone (UI design pass, board OrbEnv): no
 * Server linked, something else to set up, the last deploy failed, how long ago the last one went out, a run's state
 * while it hasn't finished, or never deployed.
 */
export function targetState(
  target: Pick<DeployTarget, 'problem' | 'lastRun' | 'server'>,
  t: (key: string, params?: Record<string, unknown>) => string,
  now: number,
): { text: string; tone: Tone } {
  if (target.problem === 'noServer' || target.server === null)
    return { text: t('deploy.sidebar.state.noServer'), tone: 'neutral' };
  if (target.problem !== null) return { text: t('deploy.sidebar.state.setUp'), tone: 'neutral' };
  const last = target.lastRun;
  if (last === null) return { text: t('deploy.sidebar.state.never'), tone: 'neutral' };
  if (last.state === 'failed') return { text: t('deploy.sidebar.state.failed'), tone: 'danger' };
  if (last.state === 'succeeded') {
    const when = age(last.finishedAt, now);
    return when === null
      ? { text: t('deploy.state.succeeded'), tone: 'success' }
      : {
          text: t('deploy.sidebar.state.deployed', { age: t(`deploy.age.${when.unit}`, { n: when.n }) }),
          tone: 'success',
        };
  }
  return { text: t(`deploy.state.${last.state}`), tone: runTone(last.state) };
}

/** A person's initials for their avatar: the first letters of two words, or the first two letters of one. */
export function initialsOf(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '');
  if (words.length === 0) return '?';
  const letters = words.length === 1 ? words[0]!.slice(0, 2) : `${words[0]![0]}${words[1]![0]}`;
  return letters.toUpperCase();
}

/** The project file the recipe lives in, as Save to project file names it (suite integration §3.2). */
export const PROJECT_FILE = `.${brand.executableName}/project.json`;

/** The project file's absolute path, in the Project folder's own separator. */
export function projectFilePath(rootPath: string): string {
  const sep = rootPath.includes('\\') && !rootPath.includes('/') ? '\\' : '/';
  return [rootPath.replace(/[\\/]+$/, ''), ...PROJECT_FILE.split('/')].join(sep);
}
