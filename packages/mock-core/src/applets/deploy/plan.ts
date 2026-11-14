import {
  DEPLOY_PLAN_COMMITS_MAX,
  DEPLOY_PLAN_STEPS_MAX,
  DEPLOY_SERVER_REACHES_MAX,
  PREVIEW_TTL_MS,
  type DeployCommit,
  type DeployMigrations,
  type DeployPlan,
  type DeployPlanStep,
  type DeployStage,
  type DeployStep,
  type DeployWarning,
} from '@suite/contracts';

import { sha256Hex } from '#mock-core/runtime/hash';
import type { FakeDeployFolder, ResolvedRecipe } from './store';

// Steps and plans (deploy applet design §3.4–§3.6): the steps each stage runs, the plan that gets approved, its hash
// and the facts-only approval summary.

const builtIn = (id: string, stage: DeployStage, command: string | null = null): DeployPlanStep => ({
  id,
  stage,
  command,
});

const lines = (list: string, commands: readonly string[], stage: DeployStage): DeployPlanStep[] =>
  commands.map((command, index) => builtIn(`${list}:${index + 1}`, stage, command));

/** `releases` only; changes nothing live. */
export function prepareSteps(recipe: ResolvedRecipe): DeployPlanStep[] {
  return [
    builtIn('lock', 'prepare'),
    builtIn('fetch', 'prepare'),
    builtIn('checkout', 'prepare'),
    builtIn('shared', 'prepare'),
    ...lines('build', recipe.build, 'prepare'),
    // Every preview kind (Laravel's, Doctrine's, Prisma's: 2.65.0) runs as the pretend step.
    ...(recipe.migrate && recipe.migrate.preview !== 'none' ? [builtIn('pretend', 'prepare')] : []),
  ];
}

export function activateSteps(recipe: ResolvedRecipe): DeployPlanStep[] {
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

export function rollbackSteps(recipe: ResolvedRecipe): DeployPlanStep[] {
  return [
    builtIn('lock', 'rollback'),
    builtIn('switch', 'rollback'),
    ...lines('afterSwitch', recipe.afterSwitch, 'rollback'),
    ...(recipe.healthCheck ? [builtIn('health', 'rollback')] : []),
    builtIn('unlock', 'rollback'),
  ];
}

export function scriptSteps(recipe: ResolvedRecipe): DeployPlanStep[] {
  return [builtIn('lock', 'script'), ...lines('steps', recipe.steps, 'script'), builtIn('unlock', 'script')];
}

export const pendingStep = (step: DeployPlanStep): DeployStep => ({
  ...step,
  state: 'pending',
  startedAt: null,
  durationMs: null,
  exitCode: null,
});

const pad = (n: number): string => String(n).padStart(2, '0');

/** UTC time and the short SHA (§3.3); a second later while that name is taken. */
export function releaseIdFor(folder: FakeDeployFolder, now: number, sha: string): string {
  for (let at = now; ; at += 1000) {
    const d = new Date(at);
    const id =
      `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-` +
      `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${sha.slice(0, 7)}`;
    if (!folder.releases.some((release) => release.releaseId === id)) return id;
  }
}

/** The commits since the live release (newest first, at most DEPLOY_PLAN_COMMITS_MAX). */
export function commitsSince(
  commits: readonly DeployCommit[],
  liveSha: string | null,
): { commits: DeployCommit[]; moreCommits: number } {
  const live = liveSha === null ? -1 : commits.findIndex((commit) => commit.sha === liveSha);
  const since = live === -1 ? [...commits] : commits.slice(0, live);
  return {
    commits: since.slice(0, DEPLOY_PLAN_COMMITS_MAX),
    moreCommits: Math.max(0, since.length - DEPLOY_PLAN_COMMITS_MAX),
  };
}

/** The hosts the server itself contacts for this recipe: the repository's, Packagist and npm. */
export function serverReaches(recipe: ResolvedRecipe): string[] {
  const reaches: string[] = [];
  const repository = recipe.repository ?? '';
  const scp = /^[^@]+@([^:]+):/.exec(repository);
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

/** A line diff of the recipe against this machine's last deploy, or null when it didn't change. */
export function recipeChanged(before: string | undefined, after: string): { diff: string } | null {
  if (before === undefined || before === after) return null;
  const old = before.split('\n');
  const next = after.split('\n');
  const diff = [
    '--- last deploy',
    '+++ this deploy',
    ...old.filter((line) => !next.includes(line)).map((line) => `-${line}`),
    ...next.filter((line) => !old.includes(line)).map((line) => `+${line}`),
  ];
  return { diff: diff.join('\n') };
}

export interface PlanInput extends Omit<DeployPlan, 'createdAt' | 'expiresAt' | 'warnings' | 'hash'> {
  warnings: (DeployWarning | false)[];
}

/** What the plan is bound to besides its own facts: where it runs, and the recipe as it will run. */
export interface PlanBinding {
  serverId: string;
  path: string;
  recipe: ResolvedRecipe;
  /** Unique per plan the mock builds, so deploy.refreshPlan always makes a new hash. */
  revision: string;
}

/**
 * The plan, valid PREVIEW_TTL_MS from `now`, with its hash (§3.6): SHA-256 over the target, the ref and commit, the
 * release, every step with its command, the migration statements with their bindings, and the recipe; with several
 * Servers, every Server's release (deploy Phase 2 plan §3.7).
 */
export async function finishPlan(input: PlanInput, binding: PlanBinding, now: number): Promise<DeployPlan> {
  const facts = {
    ...input,
    steps: input.steps.slice(0, DEPLOY_PLAN_STEPS_MAX),
    serverReaches: input.serverReaches.slice(0, DEPLOY_SERVER_REACHES_MAX),
    warnings: input.warnings.filter((warning): warning is DeployWarning => warning !== false),
  };
  const hash = await sha256Hex(
    JSON.stringify({
      applet: 'deploy',
      kind: facts.kind,
      target: { serverId: binding.serverId, path: binding.path },
      ref: facts.ref,
      commit: facts.commit?.sha ?? null,
      releaseId: facts.releaseId,
      servers: facts.servers.map((server) => [server.serverId, server.releaseId]),
      steps: facts.steps.map((step) => [step.id, step.command]),
      statements: facts.migrations.pending.map((m) => [m.name, m.statements.map((s) => [s.sql, s.bindings])]),
      recipe: binding.recipe,
      revision: binding.revision,
    }),
  );
  return {
    ...facts,
    hash,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + PREVIEW_TTL_MS).toISOString(),
  };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Facts only, as the code applet's (§3.6): `deploy main@a1b2c3d · 3 commits · migrations 2 (drop 1) · web-1:/var/www/shop`. */
export function approvalSummary(plan: DeployPlan, target: string): string {
  const head =
    plan.kind === 'rollback'
      ? `rollback to ${plan.releaseId}`
      : plan.commit === null
        ? `deploy ${plan.ref} (script)`
        : `deploy ${plan.ref}@${plan.commit.sha.slice(0, 7)}`;
  const parts = [head];
  if (plan.kind === 'deploy') parts.push(plural(plan.commits.length + plan.moreCommits, 'commit'));
  const migrations: DeployMigrations = plan.migrations;
  if (migrations.status === 'pending') {
    const flags = new Map<string, number>();
    for (const statement of migrations.pending.flatMap((m) => m.statements))
      for (const flag of statement.flags) flags.set(flag, (flags.get(flag) ?? 0) + 1);
    const flagged = [...flags].map(([flag, n]) => `${flag} ${n}`).join(', ');
    parts.push(`migrations ${migrations.pending.length}${flagged === '' ? '' : ` (${flagged})`}`);
  }
  parts.push(target);
  return parts.join(' · ');
}
