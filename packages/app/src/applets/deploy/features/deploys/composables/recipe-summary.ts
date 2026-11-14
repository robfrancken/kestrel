import type { DeployEnvironmentSettings, DeployProjectSection } from '@suite/contracts';

// The Recipe tab's read-only summary (UI design pass v2, board OrbRecipe): the saved recipe as groups of rows (Getting
// the code, Building, Going live), each row a label with its value as chips and at most one badge, then what folds
// under More. Plain data with locale keys, so the component only renders it.

/** A value chip: a command, path or version is set in mono. */
export interface SummaryValue {
  text: string;
  mono: boolean;
}

export type SummaryRowKind =
  | 'strategy'
  | 'source'
  | 'repository'
  | 'branch'
  | 'path'
  | 'php'
  | 'step'
  | 'noSteps'
  | 'timeout'
  | 'migrate'
  | 'keepReleases'
  | 'health'
  | 'smoke'
  | 'shared'
  | 'beforeSwitch'
  | 'afterSwitch'
  | 'overrides';

export interface SummaryRow {
  /** Unique within the summary: the row's test id suffix. */
  id: string;
  kind: SummaryRowKind;
  label: string;
  values: SummaryValue[];
  badge?: 'flagged' | 'rollsBack';
}

export interface SummaryGroup {
  id: 'code' | 'build' | 'live';
  rows: SummaryRow[];
}

type T = (key: string, params?: Record<string, unknown>, plural?: number) => string;

/** What the summary reads besides the section: the shown environment and what the Project detected. */
export interface SummaryContext {
  environment: { key: string; name: string } | null;
  gitRemote: string;
  defaultBranch: string;
}

const mono = (text: string): SummaryValue => ({ text, mono: true });
const plain = (text: string): SummaryValue => ({ text, mono: false });

function codeRows(
  t: T,
  section: DeployProjectSection,
  env: DeployEnvironmentSettings | undefined,
  ctx: SummaryContext,
): SummaryRow[] {
  const { recipe } = section;
  const rows: SummaryRow[] = [
    {
      id: 'strategy',
      kind: 'strategy',
      label: t('deploy.recipe.strategy'),
      values: [plain(t(`deploy.recipe.strategyName.${recipe.strategy}`))],
    },
  ];
  if (recipe.strategy === 'releases' && recipe.source === 'upload')
    rows.push({
      id: 'source',
      kind: 'source',
      label: t('deploy.recipe.source'),
      values: [plain(t('deploy.recipe.sourceName.upload'))],
    });
  else if (recipe.strategy === 'releases') {
    const repository = recipe.repository ?? ctx.gitRemote;
    rows.push({
      id: 'repository',
      kind: 'repository',
      label: t('deploy.recipe.repository'),
      values: [repository ? mono(repository) : plain(t('deploy.recipe.summary.projectRemote'))],
    });
  }
  if (ctx.environment !== null) {
    const branch = env?.branch ?? ctx.defaultBranch;
    if (branch)
      rows.push({
        id: 'branch',
        kind: 'branch',
        label: t('deploy.recipe.summary.branchFor', { environment: ctx.environment.name }),
        values: [mono(branch)],
      });
    if (env?.path)
      rows.push({ id: 'path', kind: 'path', label: t('deploy.recipe.path'), values: [mono(env.path)] });
  }
  if (recipe.php)
    rows.push({ id: 'php', kind: 'php', label: t('deploy.recipe.php'), values: [mono(recipe.php)] });
  return rows;
}

function buildRows(t: T, section: DeployProjectSection): SummaryRow[] {
  const { recipe } = section;
  const commands = recipe.strategy === 'releases' ? recipe.build : recipe.steps;
  const rows: SummaryRow[] =
    commands.length > 0
      ? commands.map((command, index) => ({
          id: `step.${index}`,
          kind: 'step',
          label: t('deploy.recipe.summary.step', { n: index + 1 }),
          values: [mono(command)],
        }))
      : [{ id: 'noSteps', kind: 'noSteps', label: t('deploy.recipe.summary.noSteps'), values: [] }];
  rows.push({
    id: 'timeout',
    kind: 'timeout',
    label: t('deploy.recipe.summary.timeout'),
    values: [plain(t('deploy.recipe.summary.minutes', { n: recipe.timeoutMinutes }))],
  });
  return rows;
}

function liveRows(t: T, section: DeployProjectSection): SummaryRow[] {
  const { recipe } = section;
  const rows: SummaryRow[] = [];
  if (recipe.strategy === 'releases') {
    const migrate = recipe.migrate ?? null;
    rows.push(
      {
        id: 'migrate',
        kind: 'migrate',
        label: t('deploy.recipe.summary.migrate'),
        values: [migrate ? mono(migrate.run) : plain(t('deploy.recipe.summary.off'))],
        // Every preview (Laravel's, Doctrine's, Prisma's: 2.66.0; Rails': 2.81.0) shows its SQL, flagged, in the plan.
        ...(migrate && migrate.preview !== 'none' ? { badge: 'flagged' as const } : {}),
      },
      {
        id: 'keepReleases',
        kind: 'keepReleases',
        label: t('deploy.recipe.summary.keepReleases'),
        values: [plain(t('deploy.recipe.summary.theLast', { n: recipe.keepReleases }))],
      },
      {
        id: 'health',
        kind: 'health',
        label: t('deploy.recipe.summary.health'),
        values: [recipe.healthCheck ? mono(recipe.healthCheck.url) : plain(t('deploy.recipe.summary.off'))],
        ...(recipe.healthCheck ? { badge: 'rollsBack' as const } : {}),
      },
    );
  }
  const smoke = recipe.smoke?.checks.length ?? 0;
  if (smoke > 0)
    rows.push({
      id: 'smoke',
      kind: 'smoke',
      label: t('deploy.recipe.summary.smoke'),
      values: [plain(t('deploy.recipe.summary.checks', { n: smoke }, smoke))],
    });
  return rows;
}

/** The summary's groups, each with at least one row. */
export function recipeSummary(t: T, section: DeployProjectSection, ctx: SummaryContext): SummaryGroup[] {
  const env = ctx.environment === null ? undefined : section.environments[ctx.environment.key];
  const groups: SummaryGroup[] = [
    { id: 'code', rows: codeRows(t, section, env, ctx) },
    { id: 'build', rows: buildRows(t, section) },
    { id: 'live', rows: liveRows(t, section) },
  ];
  return groups.filter((group) => group.rows.length > 0);
}

/** The overrides an environment sets, by their form labels' keys. */
function overridden(env: DeployEnvironmentSettings): string[] {
  const { overrides } = env;
  if (!overrides) return [];
  const keys: string[] = [];
  if (overrides.build) keys.push('deploy.recipe.build');
  if (overrides.beforeSwitch) keys.push('deploy.recipe.beforeSwitch');
  if (overrides.afterSwitch) keys.push('deploy.recipe.afterSwitch');
  if (overrides.healthCheck !== undefined) keys.push('deploy.recipe.health');
  return keys;
}

/**
 * What folds under More: the shared paths and the commands before and after the switch (zero-downtime only), and each
 * environment's overrides, named by the environments the Project has.
 */
export function recipeMore(
  t: T,
  section: DeployProjectSection,
  environments: readonly { key: string; name: string }[],
): SummaryRow[] {
  const { recipe } = section;
  const rows: SummaryRow[] = [];
  if (recipe.strategy === 'releases') {
    rows.push({
      id: 'shared',
      kind: 'shared',
      label: t('deploy.recipe.shared'),
      values: recipe.shared.map(mono),
    });
    for (const list of ['beforeSwitch', 'afterSwitch'] as const)
      if (recipe[list].length > 0)
        rows.push({
          id: list,
          kind: list,
          label: t(`deploy.recipe.${list}`),
          values: recipe[list].map(mono),
        });
  }
  for (const environment of environments) {
    const env = section.environments[environment.key];
    const keys = env === undefined ? [] : overridden(env);
    if (keys.length > 0)
      rows.push({
        id: `overrides.${environment.key}`,
        kind: 'overrides',
        label: t('deploy.recipe.overrides', { environment: environment.name }),
        values: keys.map((key) => plain(t(key))),
      });
  }
  return rows;
}
