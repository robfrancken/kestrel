import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import {
  suiteError,
  type NodeRuntime,
  type PackageManager,
  type PhpRuntime,
  type Site,
  type SiteProblem,
  type SiteRecipeSummary,
  type SiteProcess,
  type SiteProcessRuntime,
  type SiteRuntime,
  type SitesReason,
  type SuiteErrorCode,
  toolData,
} from '@suite/contracts';

import { isFolder } from '#core/projects/service';
import {
  childEnv,
  phpSatisfies,
  pickNode,
  pickPhp,
  withRuntimePath,
  type DiscoveredRuntimes,
} from '#core/runtimes';
import type { SiteRecord } from '#core/store/types';
import { composerMissing, findComposer } from '#core/runtimes/composer';
import { programFile, realRuntimeFileSystem } from '#core/runtimes/wrappers';
import { GUI_EXTRA_DIRS, realFileSystem, which } from '#core/util/which';
import { fillArgv } from './argv';
import { detectSite, processTemplates, type SiteFacts } from './detect';
import type { WakePhase } from './idle';
import { siteState } from './machine';
import { recipeLines, type RecipeKey } from './recipe/approval';
import { layeredTemplates, recipeFacts, type LayeredTemplate } from './recipe/layers';
import { docrootInside, type SectionRead } from './recipe/section';
import type { LaunchPlan } from './supervisor';

// Local sites design §4.2, §5.1 and §6.2: a site as the contract shows it, built from its record (the user's choices),
// its folder (detected again on every read) and the runtimes on this machine; and how each of its processes launches.

export const sitesError = (
  code: SuiteErrorCode,
  message: string,
  reason: SitesReason,
  hint?: string,
  data: object = {},
) => suiteError(code, message, { data: { ...data, reason }, ...(hint === undefined ? {} : { hint }) });

/** The project file's recipe for a site (§4.3), with the approval its commands need (§10.1). */
export interface SiteRecipe {
  read: Omit<SectionRead, 'state'> & { state: SiteRecipeSummary['state'] };
  /** Main's box's lines for the site's recipe and personal processes; [] when there are none. */
  lines: string[];
  key: RecipeKey;
  approval: SiteRecipeSummary['approval'];
}

/** What one read of a site's folder gives: everything its view, its checks and its launch plans need. */
export interface SiteContext {
  record: SiteRecord;
  /** Detection's, with the recipe's PHP and Node constraints and docroot over them. */
  facts: SiteFacts;
  templates: LayeredTemplate[];
  recipe: SiteRecipe;
  php: Site['php'];
  node: Site['node'];
  missing: boolean;
}

export interface ContextDeps {
  runtimes: () => Promise<DiscoveredRuntimes>;
  /** A PHP binary the user picked and approved (§6.2), or null. */
  picked: (binary: string) => Promise<PhpRuntime | null>;
  /** The `sites` section of the main site's Project file, and whose list its commands are (§10.1). */
  recipe: (record: SiteRecord) => Promise<{ read: SiteRecipe['read']; key: RecipeKey }>;
  approval: (lines: readonly string[], key: RecipeKey) => SiteRecipeSummary['approval'];
  platform: NodeJS.Platform;
}

/** The PHP a site uses: automatic (`''`), a detected runtime, or a binary the user picked. */
async function phpOf(
  setting: string,
  constraint: string | null,
  runtimes: DiscoveredRuntimes,
  picked: ContextDeps['picked'],
): Promise<Site['php']> {
  if (setting === '') {
    // phpMismatch runs the closest runtime, flagged (the checks warn); the user can pick another.
    const pick = pickPhp(runtimes.php, constraint);
    return { setting, runtime: pick.runtime ?? pick.closest, problem: pick.problem };
  }
  // A path the list shows under another (Homebrew's keg, listed as its bin link: hunt 7 S9) is that same PHP.
  const program = programFile(setting, realRuntimeFileSystem);
  const runtime =
    runtimes.php.find((php) => php.binary === setting) ??
    runtimes.php.find((php) => programFile(php.binary, realRuntimeFileSystem) === program) ??
    (await picked(setting));
  if (runtime === null) return { setting, runtime: null, problem: 'phpNotFound' };
  const problem: SiteProblem | null = !runtime.usable
    ? 'phpWrapper'
    : phpSatisfies(runtime.version, constraint)
      ? null
      : 'phpMismatch';
  return { setting, runtime, problem };
}

export async function siteContext(record: SiteRecord, deps: ContextDeps): Promise<SiteContext> {
  const [detected, exists, runtimes, recipe] = await Promise.all([
    detectSite(record.rootPath),
    isFolder(record.rootPath),
    deps.runtimes(),
    deps.recipe(record),
  ]);
  let read = recipe.read;
  const wanted = read.section?.docroot;
  if (wanted !== undefined && !(await docrootInside(record.rootPath, wanted)))
    // -t <docroot> serves what it holds: a docroot a link takes out of the folder makes the recipe unusable.
    read = {
      state: 'invalid',
      section: null,
      error: { path: 'sites.docroot', message: 'Must be a folder inside the site folder' },
    };
  const facts = recipeFacts(detected, read.section, read.section?.docroot ?? null);
  const templates = layeredTemplates(processTemplates(facts, deps.platform), read.section, record.processes);
  const lines = recipeLines(templates, read.section);
  const usesNode = templates.some((template) => template.argv[0] === '{pm}');
  const node = usesNode ? pickNode(runtimes.node, facts.nodeConstraint) : null;
  return {
    record,
    facts,
    templates,
    recipe: { read, lines, key: recipe.key, approval: deps.approval(lines, recipe.key) },
    php: await phpOf(record.phpSetting, facts.phpConstraint, runtimes, deps.picked),
    node: node && { runtime: node.runtime, problem: node.problem },
    missing: !exists,
  };
}

/** The site's processes: detected, the recipe's and the user's own, with the record's switches and preferred ports. */
export function processesOf(context: SiteContext): SiteProcess[] {
  const { record, facts, templates, php } = context;
  return templates.map((template) => {
    const saved = record.processes[template.key];
    return {
      key: template.key,
      argv: fillArgv(template.argv, { php: php.runtime?.binary ?? 'php', pm: facts.packageManager ?? 'npm' }),
      enabled: saved?.enabled ?? template.enabled,
      preferredPort: template.takesPort ? (saved?.preferredPort ?? null) : null,
      origin: template.origin,
      readiness: template.readiness,
    };
  });
}

/** The processes whose port is the site's URL (§7.1): Laravel's and plain PHP's web, a Node folder's dev. */
const URL_PROCESSES = ['web', 'dev'];

/** The port the site's URL process serves on while it runs, else null. */
export function servedPort(processOf: (key: string) => SiteProcessRuntime | undefined): number | null {
  const served = URL_PROCESSES.map(processOf).find(
    (process) => process?.state === 'running' && process.port !== null,
  );
  return served?.port ?? null;
}

/** Where the site's URL process is, for a woken site's route (idle.ts): serving, still coming up, or down. */
export function urlPhase(processOf: (key: string) => SiteProcessRuntime | undefined): WakePhase {
  if (servedPort(processOf) !== null) return 'serving';
  const coming = URL_PROCESSES.map(processOf).some(
    (process) => process?.state === 'starting' || process?.state === 'restarting',
  );
  return coming ? 'starting' : 'down';
}

/**
 * The site as the renderer sees it. `routed` is the router's URL for it while the router listens (sites Phase 2 plan,
 * builder's choice 6): its `url` while it serves, and `directUrl` stays the loopback one. `tasks` are the fix tasks
 * that ran under this core (§10.4).
 */
export function siteView(
  context: SiteContext,
  runtimeOf: (key: string) => SiteProcessRuntime,
  routed: string | null = null,
  tasks: readonly string[] = [],
  share: Site['share'] = null,
  suspended = false,
  /** An image site's container runs (images/service.ts `alive`): its site runs with no process of its own. */
  imageRunning = false,
): Site {
  const { record } = context;
  // An image site (2.73.0) runs its container, never the folder's processes: its port is the container's.
  const image = record.image ?? null;
  const processes = image ? [] : processesOf(context);
  const runtime: SiteRuntime = image
    ? { state: imageRunning ? 'running' : 'stopped', processes: {} }
    : siteRuntime(processes, runtimeOf, tasks, suspended);
  const port = image
    ? imageRunning && image.hostPort > 0
      ? image.hostPort
      : null
    : servedPort((key) => runtime.processes[key]);
  const direct = port === null ? null : `http://127.0.0.1:${port}`;
  return {
    id: record.id,
    name: record.name,
    slug: record.slug,
    rootPath: record.rootPath,
    projectId: record.projectId,
    environmentKey: record.environmentKey,
    kind: context.facts.kind,
    docroot: context.facts.docroot,
    php: context.php,
    node: context.node,
    processes,
    branch: record.branch,
    url: direct === null ? null : (routed ?? direct),
    directUrl: direct,
    missing: image ? false : context.missing,
    runtime,
    recipe: { state: context.recipe.read.state, approval: context.recipe.approval },
    share,
    image: image && {
      reference: image.reference,
      digest: image.digest,
      pulledAt: image.pulledAt,
      pullRequest: image.pullRequest,
    },
  };
}

/**
 * The site's runtime: its processes', and beside them the fix tasks that ran under this core (§10.4), which never
 * count in its state.
 */
export function siteRuntime(
  processes: readonly SiteProcess[],
  runtimeOf: (key: string) => SiteProcessRuntime,
  tasks: readonly string[] = [],
  suspended = false,
): SiteRuntime {
  const runtimes = Object.fromEntries(processes.map((process) => [process.key, runtimeOf(process.key)]));
  const state = siteState(
    processes.map((process) => ({ enabled: process.enabled, state: runtimes[process.key]!.state })),
  );
  for (const task of tasks) runtimes[task] = runtimeOf(task);
  // Phase 3 (plan §3.6): stopped by the idle watch, and waiting for a request to wake it.
  return { state, processes: runtimes, ...(suspended && state === 'stopped' ? { suspended: true } : {}) };
}

/** The PATH entry of an environment, whatever its case on Windows. */
const pathEnv = (env: NodeJS.ProcessEnv): string | undefined =>
  Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1];

export interface SiteTools {
  /** The PHP binary for `{php}`, the package manager for `{pm}`, the Composer file for `{composer}`: set when argv names them. */
  php: string | undefined;
  pm: string | undefined;
  composer: string | undefined;
  /** The core's environment with the site's runtimes first on PATH. */
  env: NodeJS.ProcessEnv;
  /** "PHP 8.4.3", "Node 22.1.0": what the start marker names. */
  label: string | null;
}

/**
 * The runtimes `argv` needs (§5.1 step 1), refused with a reason when one is missing. Their folders go first on PATH,
 * so `php` inside composer or artisan scripts is the site's. `everyRuntime` puts the site's PHP and Node there even
 * when argv doesn't name them (a branch run's `composer install`); `pm` names the package manager instead of the
 * folder's detection (a branch run uses its plan's).
 */
export function siteTools(
  context: SiteContext,
  argv: readonly string[],
  platform: NodeJS.Platform,
  options: { everyRuntime?: boolean; pm?: PackageManager } = {},
): SiteTools {
  const everyRuntime = options.everyRuntime ?? false;
  const binaries: string[] = [];
  let label: string | null = null;
  let php: string | undefined;
  const usablePhp = context.php.runtime?.usable ? context.php.runtime : null;
  if (argv.includes('{php}')) {
    const runtime = context.php.runtime;
    if (runtime === null || !runtime.usable)
      throw sitesError(
        'TOOL_NOT_FOUND',
        runtime === null
          ? 'No PHP that can serve this site was found'
          : `${runtime.binary} runs PHP in a container`,
        'phpNotFound',
        'Install PHP, or pick a PHP binary in the site’s settings.',
        toolData('php'),
      );
    php = runtime.binary;
    binaries.push(php);
    label = `PHP ${runtime.version}`;
  } else if (everyRuntime && usablePhp) binaries.push(usablePhp.binary);
  const usesPm = argv.includes('{pm}');
  const node: NodeRuntime | null = context.node?.runtime ?? null;
  if (usesPm) {
    if (node === null)
      throw sitesError(
        'TOOL_NOT_FOUND',
        'No Node.js was found',
        'nodeNotFound',
        'Install Node.js.',
        toolData('node'),
      );
    binaries.push(node.binary);
    label ??= `Node ${node.version}`;
  } else if (everyRuntime && node !== null) binaries.push(node.binary);
  const env = withRuntimePath(childEnv(), binaries, platform);
  let pm: string | undefined;
  if (usesPm) {
    const name = options.pm ?? context.facts.packageManager ?? 'npm';
    const found = findProgram(name, env, platform);
    if (found === null)
      throw sitesError(
        'TOOL_NOT_FOUND',
        `${name} was not found`,
        'pmNotFound',
        `Install ${name}.`,
        toolData(name),
      );
    pm = found;
  }
  // Composer runs with the site's PHP, `{php} {composer}`: a container tool's shim on PATH is passed over (#911's note).
  let composer: string | undefined;
  if (argv.includes('{composer}')) {
    const found = findComposer({ ...programDirs(env, platform), fs: realRuntimeFileSystem });
    if (found.file === null) {
      const { message, hint } = composerMissing(found.wrapper);
      throw suiteError('TOOL_NOT_FOUND', message, { hint, data: { ...toolData('composer') } });
    }
    composer = found.file;
  }
  return { php, pm, composer, env, label };
}

/** Where a site's programs are looked for: the environment's PATH, then the install folders a GUI app's short PATH misses. */
const programDirs = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => ({
  pathEnv: pathEnv(env),
  platform,
  ...(platform === 'win32' ? {} : { extraDirs: GUI_EXTRA_DIRS(homedir()) }),
});

/** A program on the environment's PATH, then the usual install folders a GUI app's short PATH misses. */
export function findProgram(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  return which(name, {
    ...programDirs(env, platform),
    fs: realFileSystem,
    ...(platform === 'win32' ? { extensions: ['.cmd', '.exe', '.bat'] } : {}),
  });
}

const notFound = (program: string) =>
  suiteError('TOOL_NOT_FOUND', `${program} was not found`, {
    hint: `Install ${program}.`,
    data: { ...toolData(program) },
  });

/**
 * A relative program's real path (plan §4 row 2, review of #260): the folder is the repository's, so a committed link
 * (`vendor/bin/x` → anywhere) must not run a program outside it. The real path runs, so a link swapped afterwards
 * changes nothing.
 */
function programInside(root: string, relative: string): string {
  let real: string;
  let base: string;
  try {
    real = realpathSync(path.join(root, relative));
    base = realpathSync(root);
  } catch {
    throw notFound(relative);
  }
  if (!real.startsWith(base + path.sep))
    throw sitesError(
      'INVALID_INPUT',
      `${relative} leads outside the site folder`,
      'unsafeArgument',
      'A recipe runs only programs inside the site folder, or on PATH.',
    );
  return real;
}

/**
 * A command's program as it runs (§10.1): `{php}` and `{pm}` as filled; a relative path inside the folder, as its real
 * path; else the program found on PATH and the usual install folders. TOOL_NOT_FOUND when it is nowhere.
 */
export function programFor(
  written: string,
  filled: string,
  root: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string {
  if (written === '{php}' || written === '{pm}') return filled;
  if (filled.includes('/')) return programInside(root, filled);
  const found = findProgram(filled, env, platform);
  if (found === null) throw notFound(filled);
  return found;
}

/**
 * How a command of the site's runs (§5.1): its runtimes resolved, `{php}` and `{pm}` filled (`{port}` left) and its
 * program found; refused with a reason otherwise. `everyRuntime` puts the site's PHP and Node first on PATH whatever
 * program it names.
 */
export function commandPlan(
  context: SiteContext,
  argv: readonly string[],
  platform: NodeJS.Platform,
  everyRuntime: boolean,
): Pick<LaunchPlan, 'argv' | 'baseEnv' | 'runtime'> {
  const tools = siteTools(context, argv, platform, { everyRuntime });
  const [program = '', ...rest] = fillArgv(argv, { php: tools.php, pm: tools.pm, composer: tools.composer });
  return {
    argv: [programFor(argv[0] ?? '', program, context.record.rootPath, tools.env, platform), ...rest],
    baseEnv: tools.env,
    runtime: tools.label,
  };
}

/** How `key` launches now (§5.1): its runtime resolved, `{php}` and `{pm}` filled; refused with a reason otherwise. */
export function launchPlan(context: SiteContext, key: string, platform: NodeJS.Platform): LaunchPlan {
  const template = context.templates.find((candidate) => candidate.key === key);
  if (!template) throw suiteError('NOT_FOUND', `${context.record.name} has no process ${key}`);
  const preferredPort = template.takesPort ? (context.record.processes[key]?.preferredPort ?? null) : null;
  return {
    // A recipe's or the user's command gets the site's PHP and Node first on PATH, whatever program it names.
    ...commandPlan(context, template.argv, platform, template.origin !== 'detected'),
    env: template.env,
    cwd: context.record.rootPath,
    preferredPort,
    readiness: preferredPort === null ? 'spawned' : template.readiness,
    readyWithinMs: template.readyWithinMs,
  };
}

/**
 * launchPlan for a spawn (review of #260). Every start, restart, crash restart, re-adopted process's restart and
 * branch launch spawns through here, rebuilt from a fresh read of the file and the record: a command from the recipe or
 * the user's own settings runs only while the list that same read gives is approved. A command changed since its box
 * was answered (a pull, a sites.update, a file rewritten while the box was open) is refused (PROMPT_CANCELLED), never
 * run; the site's recipe.approval says 'needed' until a start asks again.
 */
export function approvedLaunchPlan(context: SiteContext, key: string, platform: NodeJS.Platform): LaunchPlan {
  const template = context.templates.find((candidate) => candidate.key === key);
  if (template !== undefined && template.origin !== 'detected' && context.recipe.approval !== 'approved')
    throw suiteError(
      'PROMPT_CANCELLED',
      `The commands of ${context.record.name} changed since they were approved`,
      {
        hint: 'Start the site again to review them.',
      },
    );
  return launchPlan(context, key, platform);
}
