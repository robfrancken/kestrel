import { createHash } from 'node:crypto';

import {
  DEPLOY_MIGRATIONS_ERROR_MAX_BYTES,
  DEPLOY_PLAN_COMMITS_MAX,
  DEPLOY_PLAN_STEPS_MAX,
  DEPLOY_SERVER_REACHES_MAX,
  DeployMigrationsSchema,
  PREVIEW_TTL_MS,
  type DeployCommit,
  type DeployMigrations,
  type DeployPlan,
  type DeployPlanStep,
  type DeployStage,
  type DeployStep,
  type DeployWarning,
  type SafetyReason,
} from '@suite/contracts';
import { classify, splitStatements, type SqlDialect } from '@suite/sql-tools';

import { redact } from '#core/server/logger';
import { lineDiff } from '#core/util/line-diff';
import type { ResolvedDeployRecipe } from './recipe';
import type { StageMigrations } from './runner/types';
import { cutUtf8 } from './text';

// Steps and plans (deploy applet design §3.4–§3.6): the steps each stage runs, the migrations the plan shows with the
// SQL safety classifier's flags, the plan's hash, and the facts-only approval summary.

const builtIn = (id: string, stage: DeployStage, command: string | null = null): DeployPlanStep => ({
  id,
  stage,
  command,
});

const lines = (list: string, commands: readonly string[], stage: DeployStage): DeployPlanStep[] =>
  commands.map((command, index) => builtIn(`${list}:${index + 1}`, stage, command));

/** `releases` only; changes nothing live. An upload unpacks what this machine sent instead of fetching (PR 18). */
export function prepareSteps(recipe: ResolvedDeployRecipe): DeployPlanStep[] {
  return [
    builtIn('lock', 'prepare'),
    ...(recipe.uploadFrom === undefined
      ? [builtIn('fetch', 'prepare'), builtIn('checkout', 'prepare')]
      : [builtIn('upload', 'prepare')]),
    builtIn('shared', 'prepare'),
    ...lines('build', recipe.build, 'prepare'),
    ...(recipe.migrate && recipe.migrate.preview !== 'none' ? [builtIn('pretend', 'prepare')] : []),
  ];
}

export function activateSteps(recipe: ResolvedDeployRecipe): DeployPlanStep[] {
  return [
    ...(recipe.migrate ? [builtIn('migrate', 'activate', recipe.migrate.run)] : []),
    ...lines('beforeSwitch', recipe.beforeSwitch, 'activate'),
    builtIn('switch', 'activate'),
    ...lines('afterSwitch', recipe.afterSwitch, 'activate'),
    ...(recipe.healthCheck ? [builtIn('health', 'activate')] : []),
    builtIn('prune', 'activate'),
    builtIn('unlock', 'activate'),
  ];
}

export function rollbackSteps(recipe: ResolvedDeployRecipe): DeployPlanStep[] {
  return [
    builtIn('lock', 'rollback'),
    builtIn('switch', 'rollback'),
    ...lines('afterSwitch', recipe.afterSwitch, 'rollback'),
    ...(recipe.healthCheck ? [builtIn('health', 'rollback')] : []),
    builtIn('unlock', 'rollback'),
  ];
}

export function scriptSteps(recipe: ResolvedDeployRecipe): DeployPlanStep[] {
  return [builtIn('lock', 'script'), ...lines('steps', recipe.steps, 'script'), builtIn('unlock', 'script')];
}

export const pendingStep = (step: DeployPlanStep): DeployStep => ({
  ...step,
  state: 'pending',
  startedAt: null,
  durationMs: null,
  exitCode: null,
});

/** The classifier's reasons a plan flags: what makes a migration destructive (§3.5). */
const FLAGS: ReadonlySet<SafetyReason> = new Set([
  'drop',
  'alterDrop',
  'truncate',
  'deleteAll',
  'missingWhere',
]);

/** The previews' driver names (Laravel's, which Doctrine's, Prisma's and Rails' helpers report too), as the SQL tools' dialects. */
const DIALECTS: Record<string, SqlDialect> = {
  mysql: 'mysql',
  mariadb: 'mariadb',
  pgsql: 'postgres',
  sqlite: 'sqlite',
};

/**
 * A preview's statement as the plan shows it: a SQL file that holds several (Prisma's migration.sql) split by the SQL
 * tools' own splitter; one statement, or one with bindings, exactly as the preview sent it.
 */
function statementsOf(
  statement: StageMigrations['pending'][number]['statements'][number],
  dialect: SqlDialect,
) {
  const parts = statement.bindings.length === 0 ? splitStatements(statement.sql, dialect) : [];
  return parts.length > 1 ? parts.map((part) => ({ sql: part.text, bindings: [] })) : [statement];
}

const unpreviewed = (status: DeployMigrations['status']): DeployMigrations => ({
  status,
  driver: null,
  pending: [],
  tableMissing: false,
  error: null,
});

const failedPreview = (driver: string | null, error: string): DeployMigrations => ({
  ...unpreviewed('failed'),
  driver,
  error: cutUtf8(redact(error) as string, DEPLOY_MIGRATIONS_ERROR_MAX_BYTES),
});

/**
 * The migrations a deploy's plan shows (§3.5), from the prepare stage's `migrations` event. A preview that failed, or
 * is larger than the plan can carry, is `failed`: the plan warns, and the approval asks at `typed` at least.
 */
export function planMigrations(
  recipe: ResolvedDeployRecipe,
  kind: 'deploy' | 'rollback',
  stage: StageMigrations | null,
): DeployMigrations {
  if (kind === 'rollback') return unpreviewed('none');
  if (recipe.strategy === 'script') return unpreviewed('notPreviewed');
  if (recipe.migrate === null) return unpreviewed('none');
  if (recipe.migrate.preview === 'none') return unpreviewed('notPreviewed');
  if (stage === null) return failedPreview(null, 'The migration preview reported nothing.');
  if (stage.error !== null) return failedPreview(stage.driver, stage.error);
  if (stage.pending.length === 0)
    return { ...unpreviewed('none'), driver: stage.driver, tableMissing: stage.tableMissing };
  const dialect = DIALECTS[stage.driver ?? ''] ?? 'generic';
  const migrations: DeployMigrations = {
    status: 'pending',
    driver: stage.driver,
    pending: stage.pending.map((migration) => ({
      name: migration.name,
      statements: migration.statements
        .flatMap((sent) => statementsOf(sent, dialect))
        .map((statement) => ({
          sql: statement.sql,
          bindings: statement.bindings,
          flags: classify(statement.sql, dialect).reasons.filter((reason) => FLAGS.has(reason)),
        })),
    })),
    tableMissing: stage.tableMissing,
    error: null,
  };
  return DeployMigrationsSchema.safeParse(migrations).success
    ? migrations
    : failedPreview(stage.driver, 'The migration preview is too large to show.');
}

/**
 * The hosts the server itself contacts for this recipe: the repository's, Packagist and npm (§3.11). The script
 * strategy and an upload fetch no repository there.
 */
export function serverReaches(recipe: ResolvedDeployRecipe): string[] {
  const reaches: string[] = [];
  const fetches = recipe.strategy === 'releases' && recipe.uploadFrom === undefined;
  const repository = fetches ? (recipe.repository ?? '') : '';
  const scp = /^[^@/]+@([^:]+):/.exec(repository);
  if (scp?.[1]) reaches.push(`${scp[1]}:22`);
  else if (/^(?:ssh|https):\/\//.test(repository)) {
    const url = new URL(repository);
    reaches.push(url.protocol === 'ssh:' ? `${url.hostname}:${url.port || '22'}` : url.hostname);
  }
  const commands = [...recipe.build, ...recipe.beforeSwitch, ...recipe.afterSwitch, ...recipe.steps];
  if (commands.some((command) => command.includes('composer'))) reaches.push('repo.packagist.org');
  if (commands.some((command) => command.includes('npm'))) reaches.push('registry.npmjs.org');
  return reaches;
}

/** The recipe as the plan compares it: one field per line, so the diff names what changed. */
export const recipeText = (recipe: ResolvedDeployRecipe): string => JSON.stringify(recipe, null, 2);

/** A line diff of the recipe against this machine's last deploy, or null when it didn't change. */
export function recipeChanged(before: string | null, after: string): { diff: string } | null {
  if (before === null || before === after) return null;
  // recipeText ends without a newline on both sides: give each one, so the last line isn't marked.
  const diff = lineDiff(`${before}\n`, `${after}\n`, { from: 'last deploy', to: 'this deploy' });
  return { diff: cutUtf8(diff, 64 * 1024) };
}

/** The commits since the live release, newest first, at most DEPLOY_PLAN_COMMITS_MAX. */
export function commitsShown(
  commits: readonly DeployCommit[],
  more: number,
): { commits: DeployCommit[]; moreCommits: number } {
  return {
    commits: commits.slice(0, DEPLOY_PLAN_COMMITS_MAX),
    moreCommits: more + Math.max(0, commits.length - DEPLOY_PLAN_COMMITS_MAX),
  };
}

export interface PlanInput extends Omit<DeployPlan, 'createdAt' | 'expiresAt' | 'warnings' | 'hash'> {
  warnings: (DeployWarning | false)[];
}

/** What the plan is bound to besides its own facts: where it runs, the recipe, and the script that will run. */
export interface PlanBinding {
  serverId: string;
  path: string;
  recipe: ResolvedDeployRecipe;
  /** The text of the stage the approval starts (activate, rollback or script), built before the approval. */
  script: string;
  /**
   * Several Servers (deploy Phase 2 plan §3.7): each Server's path and release, and the text of the stages the approval
   * starts there (preswitch and switch, or a rollback); [] for one Server.
   */
  servers: { serverId: string; path: string; releaseId: string | null; scripts: string[] }[];
  /** The upload source (PR 18): the archive each Server received, as this machine counted it; [] when they fetch. */
  uploads: { serverId: string; bytes: number; sha256: string }[];
}

/**
 * The plan, valid PREVIEW_TTL_MS from `now`, with its hash (§3.6): SHA-256 over the target, the ref, commit and
 * release, the script that will run, every Server's release and stages on several, the archive an upload sent to each
 * (its size and SHA-256, so the hash covers what went up, not only its commit), every step with its command, the
 * migration statements with their bindings, the recipe and the plan's own `createdAt`, so every plan, a refreshed one
 * too, has its own.
 */
export function finishPlan(input: PlanInput, binding: PlanBinding, now: number): DeployPlan {
  const facts = {
    ...input,
    steps: input.steps.slice(0, DEPLOY_PLAN_STEPS_MAX),
    serverReaches: input.serverReaches.slice(0, DEPLOY_SERVER_REACHES_MAX),
    warnings: [...new Set(input.warnings.filter((warning): warning is DeployWarning => warning !== false))],
  };
  const createdAt = new Date(now).toISOString();
  const hash = createHash('sha256')
    .update(
      JSON.stringify({
        applet: 'deploy',
        kind: facts.kind,
        target: { serverId: binding.serverId, path: binding.path },
        ref: facts.ref,
        commit: facts.commit?.sha ?? null,
        releaseId: facts.releaseId,
        script: binding.script,
        servers: binding.servers,
        uploads: binding.uploads,
        steps: facts.steps.map((step) => [step.id, step.command]),
        statements: facts.migrations.pending.map((m) => [
          m.name,
          m.statements.map((s) => [s.sql, s.bindings]),
        ]),
        recipe: binding.recipe,
        createdAt,
      }),
      'utf8',
    )
    .digest('hex');
  return { ...facts, hash, createdAt, expiresAt: new Date(now + PREVIEW_TTL_MS).toISOString() };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Facts only, as the code applet's (§3.6): `deploy main@a1b2c3d · 3 commits · migrations 2 (drop 1) ·
 * web-1:/var/www/shop`.
 */
export function approvalSummary(plan: DeployPlan, target: string): string {
  const head =
    plan.kind === 'rollback'
      ? `rollback to ${plan.releaseId ?? '?'}`
      : plan.commit === null
        ? `deploy ${plan.ref} (script)`
        : `deploy ${plan.ref}@${plan.commit.sha.slice(0, 7)}`;
  const parts = [head];
  if (plan.kind === 'deploy' && plan.commit !== null)
    parts.push(plural(plan.commits.length + plan.moreCommits, 'commit'));
  const { migrations } = plan;
  if (migrations.status === 'pending') {
    const flags = new Map<string, number>();
    for (const statement of migrations.pending.flatMap((m) => m.statements))
      for (const flag of statement.flags) flags.set(flag, (flags.get(flag) ?? 0) + 1);
    const flagged = [...flags].map(([flag, n]) => `${flag} ${n}`).join(', ');
    parts.push(`migrations ${migrations.pending.length}${flagged === '' ? '' : ` (${flagged})`}`);
  } else if (migrations.status === 'failed') parts.push('migrations not previewed');
  parts.push(target);
  return Array.from(parts.join(' · ')).slice(0, 4000).join('');
}
