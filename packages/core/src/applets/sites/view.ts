import { homedir } from 'node:os';

import {
  suiteError,
  type NodeRuntime,
  type PhpRuntime,
  type Site,
  type SiteProblem,
  type SiteProcess,
  type SiteProcessRuntime,
  type SiteRuntime,
  type SitesReason,
  type SuiteErrorCode,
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
import { GUI_EXTRA_DIRS, realFileSystem, which } from '#core/util/which';
import { fillArgv } from './argv';
import { detectSite, processTemplates, type ProcessTemplate, type SiteFacts } from './detect';
import { siteState } from './machine';
import type { LaunchPlan } from './supervisor';

// Local sites design §4.2, §5.1 and §6.2: a site as the contract shows it, built from its record (the user's choices),
// its folder (detected again on every read) and the runtimes on this machine; and how each of its processes launches.

export const sitesError = (code: SuiteErrorCode, message: string, reason: SitesReason, hint?: string) =>
  suiteError(code, message, { data: { reason }, ...(hint === undefined ? {} : { hint }) });

/** What one read of a site's folder gives: everything its view, its checks and its launch plans need. */
export interface SiteContext {
  record: SiteRecord;
  facts: SiteFacts;
  templates: ProcessTemplate[];
  php: Site['php'];
  node: Site['node'];
  missing: boolean;
}

export interface ContextDeps {
  runtimes: () => Promise<DiscoveredRuntimes>;
  /** A PHP binary the user picked and approved (§6.2), or null. */
  picked: (binary: string) => Promise<PhpRuntime | null>;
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
  const runtime = runtimes.php.find((php) => php.binary === setting) ?? (await picked(setting));
  if (runtime === null) return { setting, runtime: null, problem: 'phpNotFound' };
  const problem: SiteProblem | null = !runtime.usable
    ? 'phpWrapper'
    : phpSatisfies(runtime.version, constraint)
      ? null
      : 'phpMismatch';
  return { setting, runtime, problem };
}

export async function siteContext(record: SiteRecord, deps: ContextDeps): Promise<SiteContext> {
  const [facts, exists, runtimes] = await Promise.all([
    detectSite(record.rootPath),
    isFolder(record.rootPath),
    deps.runtimes(),
  ]);
  const templates = processTemplates(facts, deps.platform);
  const usesNode = templates.some((template) => template.argv[0] === '{pm}');
  const node = usesNode ? pickNode(runtimes.node, facts.nodeConstraint) : null;
  return {
    record,
    facts,
    templates,
    php: await phpOf(record.phpSetting, facts.phpConstraint, runtimes, deps.picked),
    node: node && { runtime: node.runtime, problem: node.problem },
    missing: !exists,
  };
}

/** The site's processes: detected, with the record's switches and preferred ports. */
export function processesOf(context: SiteContext): SiteProcess[] {
  const { record, facts, templates, php } = context;
  return templates.map((template) => {
    const saved = record.processes[template.key];
    return {
      key: template.key,
      argv: fillArgv(template.argv, { php: php.runtime?.binary ?? 'php', pm: facts.packageManager ?? 'npm' }),
      enabled: saved?.enabled ?? template.enabled,
      preferredPort: template.takesPort ? (saved?.preferredPort ?? null) : null,
      origin: 'detected',
      readiness: template.readiness,
    };
  });
}

/** The processes whose port is the site's URL (§7.1): Laravel's and plain PHP's web, a Node folder's dev. */
const URL_PROCESSES = ['web', 'dev'];

export function siteView(context: SiteContext, runtimeOf: (key: string) => SiteProcessRuntime): Site {
  const { record } = context;
  const processes = processesOf(context);
  const runtime = siteRuntime(processes, runtimeOf);
  const served = URL_PROCESSES.map((key) => runtime.processes[key]).find(
    (process) => process?.state === 'running' && process.port !== null,
  );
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
    url: served ? `http://127.0.0.1:${served.port}` : null,
    missing: context.missing,
    runtime,
  };
}

export function siteRuntime(
  processes: readonly SiteProcess[],
  runtimeOf: (key: string) => SiteProcessRuntime,
): SiteRuntime {
  const runtimes = Object.fromEntries(processes.map((process) => [process.key, runtimeOf(process.key)]));
  return {
    state: siteState(
      processes.map((process) => ({ enabled: process.enabled, state: runtimes[process.key]!.state })),
    ),
    processes: runtimes,
  };
}

/** The PATH entry of an environment, whatever its case on Windows. */
const pathEnv = (env: NodeJS.ProcessEnv): string | undefined =>
  Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1];

/** How `key` launches now (§5.1): its runtime resolved, `{php}` and `{pm}` filled; refused with a reason otherwise. */
export function launchPlan(context: SiteContext, key: string, platform: NodeJS.Platform): LaunchPlan {
  const template = context.templates.find((candidate) => candidate.key === key);
  if (!template) throw suiteError('NOT_FOUND', `${context.record.name} has no process ${key}`);
  const binaries: string[] = [];
  let label: string | null = null;
  let php: string | undefined;
  if (template.argv.includes('{php}')) {
    const runtime = context.php.runtime;
    if (runtime === null || !runtime.usable)
      throw sitesError(
        'TOOL_NOT_FOUND',
        runtime === null
          ? 'No PHP that can serve this site was found'
          : `${runtime.binary} runs PHP in a container`,
        'phpNotFound',
        'Install PHP, or pick a PHP binary in the site’s settings.',
      );
    php = runtime.binary;
    binaries.push(php);
    label = `PHP ${runtime.version}`;
  }
  let pm: string | undefined;
  const node: NodeRuntime | null = context.node?.runtime ?? null;
  if (template.argv[0] === '{pm}') {
    if (node === null)
      throw sitesError('TOOL_NOT_FOUND', 'No Node.js was found', 'nodeNotFound', 'Install Node.js.');
    binaries.push(node.binary);
    label ??= `Node ${node.version}`;
  }
  const env = withRuntimePath(childEnv(), binaries, platform);
  if (template.argv[0] === '{pm}') {
    const name = context.facts.packageManager ?? 'npm';
    const windows = platform === 'win32';
    const found = which(name, {
      pathEnv: pathEnv(env),
      platform,
      fs: realFileSystem,
      ...(windows ? { extensions: ['.cmd', '.exe'] } : { extraDirs: GUI_EXTRA_DIRS(homedir()) }),
    });
    if (found === null)
      throw sitesError('TOOL_NOT_FOUND', `${name} was not found`, 'pmNotFound', `Install ${name}.`);
    pm = found;
  }
  const preferredPort = template.takesPort ? (context.record.processes[key]?.preferredPort ?? null) : null;
  return {
    argv: fillArgv(template.argv, { php, pm }),
    baseEnv: env,
    env: template.env,
    cwd: context.record.rootPath,
    preferredPort,
    readiness: preferredPort === null ? 'spawned' : template.readiness,
    readyWithinMs: template.readyWithinMs,
    runtime: label,
  };
}
