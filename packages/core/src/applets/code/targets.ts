import { mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  CodeProjectSectionSchema,
  isSuiteError,
  suiteError,
  type CORE_METHODS,
  type ParsedParamsOf,
  type CodeEnvironmentProblem,
  type CodeEnvironmentSettings,
  type CodeStatusCode,
  type Project,
  type ProjectEnvironment,
} from '@suite/contracts';
import type { z } from 'zod';

import { savedGrantsOf } from '#core/files';
import { programApprover, type ProgramContext } from '#core/programs/approve';
import { projectSection } from '#core/projects/file';
import { isFolder } from '#core/projects/service';
import { runtimeInternals } from '#core/runtime/internals';
import {
  findPhp,
  isInsideDir,
  phpVersionId,
  resolveSiteTarget,
  type PhpBinary,
  type SiteTarget,
} from '#core/runtimes';
import type { CoreServices } from '#core/services';
import { projectRecord } from './project';
import type { ResolvedTarget } from './runners/types';

// Run-code design §3.3 and §10: where a run happens. An environment's target comes from the `code` section of the
// project file (the last good file when the current one is invalid; { target: 'local' } when absent); a server
// target needs exactly one linked Server, and a `sites` target the site linked to the environment (local sites design
// §6.3), which the sites applet's resolver answers with the site's folder, PHP and environment. B9: the PHP setting may
// name Lerd's wrapper, which runs the run in its container, in the same folder: home is shared at its own path.

export type CodeRunParams = ParsedParamsOf<typeof CORE_METHODS, 'code.run'>;

/** The oldest PHP the loader runs on. */
const MIN_PHP = 801;

export interface EnvironmentTarget {
  project: Project;
  environment: ProjectEnvironment;
  settings: CodeEnvironmentSettings;
  source: 'file' | 'default';
  server: { id: string; name: string } | null;
  /** A `sites` target's site, as its resolver answers; null for any other target or when none knows the site. */
  site: SiteTarget | null;
  problem: CodeEnvironmentProblem | null;
}

/** A run that can't start: the status it finishes 'failed' with. */
export interface FailedTarget {
  kind: 'failed';
  status: CodeStatusCode;
  detail?: string;
}

export interface RunPlan {
  target: ResolvedTarget | FailedTarget;
  /** The loader's root: the local folder (null for a global run), or the server or container path. */
  root: string | null;
  protection: { projectId: string; environmentKey: string } | null;
  /** The confirm prompt's target, e.g. "shop · Production (server shop-prod:/var/www/shop/current)". */
  label: string;
  /** For code:// traces: the scratchpad's name, or a shared file's without `.php`; 'scratchpad' when none. */
  scratchpadName: string;
  /** The local php's version, when the plan found it. */
  php: { version: string } | null;
}

/** The project file's `code` section as the core sees it now; 'invalid' when it fails the schema. */
async function codeSection(
  services: CoreServices,
  project: Project,
): Promise<z.output<typeof CodeProjectSectionSchema> | 'invalid' | null> {
  const raw = await projectSection(services.store, project, 'code');
  if (raw === undefined) return null;
  const parsed = CodeProjectSectionSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'invalid';
}

/** An environment's code target and what would stop it running. NOT_FOUND for an unknown Project or environment. */
export async function environmentTarget(
  services: CoreServices,
  projectId: string,
  environmentKey: string,
): Promise<EnvironmentTarget> {
  const { project, environment, links } = await runtimeInternals(services).projects.resolve(
    projectId,
    environmentKey,
  );
  const section = await codeSection(services, project);
  const entry = section === 'invalid' || section === null ? undefined : section.environments[environmentKey];
  const settings: CodeEnvironmentSettings = entry ?? { target: 'local' };
  const servers = links.filter((link) => link.applet === 'shared' && link.kind === 'server');
  const server =
    servers.length === 1 && servers[0] ? { id: servers[0].targetId, name: servers[0].name } : null;
  const site =
    settings.target === 'sites' && section !== 'invalid'
      ? await resolveSiteTarget({ projectId, environmentKey })
      : null;
  const problem: CodeEnvironmentProblem | null = project.missing
    ? 'folderMissing'
    : section === 'invalid'
      ? 'invalidSection'
      : settings.target === 'sites'
        ? site === null
          ? 'noSite'
          : null
        : settings.target === 'server'
          ? servers.length === 0
            ? 'noServer'
            : servers.length > 1
              ? 'severalServers'
              : null
          : null;
  return { project, environment, settings, source: entry ? 'file' : 'default', server, site, problem };
}

/** What planRun needs: the core's services, and the asking window for the PHP setting's "Run a program?" box. */
export interface PlanDeps extends ProgramContext {
  services: CoreServices;
  /** Test seam: the home folder, which Lerd shares with its container (os.homedir()). */
  home?: string;
}

/**
 * The local php, or why a local run can't start. The PHP setting runs only once the user approved it (ROB-121): a
 * refusal rejects, so the run isn't created, rather than planning one that fails.
 */
async function localTarget(
  deps: PlanDeps,
  cwd: string,
): Promise<{ target: ResolvedTarget | FailedTarget; php: { version: string } | null }> {
  const { services, ...context } = deps;
  let php: PhpBinary | null;
  try {
    php = await findPhp(services.store.settings.get()['code.phpBinary'], programApprover(context, services));
  } catch (error) {
    if (!isSuiteError(error) || error.code !== 'TOOL_NOT_FOUND') throw error;
    return { target: { kind: 'failed', status: 'phpNotFound', detail: error.message }, php: null };
  }
  if (php === null) return { target: { kind: 'failed', status: 'phpNotFound' }, php: null };
  const planned = withPhp(php, cwd);
  if (php.wrapper !== 'lerd' || planned.target.kind !== 'local') return planned;
  const home = deps.home ?? os.homedir();
  const shared = cwd === home || isInsideDir(home, cwd);
  return { ...planned, target: { ...planned.target, lerd: { shared } } };
}

/** A local target with `php` in `cwd` (and the site's environment), or phpTooOld for one the loader can't run on. */
function withPhp(
  php: PhpBinary,
  cwd: string,
  env?: Record<string, string>,
): { target: ResolvedTarget | FailedTarget; php: { version: string } } {
  if (phpVersionId(php.version) < MIN_PHP)
    return {
      target: { kind: 'failed', status: 'phpTooOld', detail: php.version },
      php: { version: php.version },
    };
  return {
    target: { kind: 'local', binary: php.binary, cwd, ...(env === undefined ? {} : { env }) },
    php: { version: php.version },
  };
}

/** A site's run: in its folder, with its PHP (detected or approved by the sites applet) and its environment. */
const siteRun = (site: SiteTarget) => ({ root: site.cwd, ...withPhp(site.php, site.cwd, site.env) });

const invalid = (detail: CodeEnvironmentProblem): FailedTarget => ({
  kind: 'failed',
  status: 'targetInvalid',
  detail,
});

export async function planRun(params: CodeRunParams, deps: PlanDeps): Promise<RunPlan> {
  const { services } = deps;
  let scratchpadName = 'scratchpad';
  if (params.scratchpadId !== undefined) {
    const pad = services.store.codeScratchpads.get(params.scratchpadId);
    if (!pad) throw suiteError('NOT_FOUND', `Scratchpad ${params.scratchpadId} not found`);
    scratchpadName = pad.name;
  }
  if (params.sharedFileName !== undefined) scratchpadName = params.sharedFileName.replace(/\.php$/, '');
  if (params.projectId !== undefined) projectRecord(services.store, params.projectId);

  // "Local folder…": runs there, with or without a Project, but never in place of an environment's protection.
  if (params.target !== undefined && params.environmentKey !== undefined)
    throw suiteError('INVALID_INPUT', 'A code run names an environment or a local folder, not both');
  // Local sites design §6.3: a site by its id (a branch site's "Tinker here"), from the sites applet's resolver. A link
  // may name it, so it is only an id: a site the resolver doesn't know is noSite.
  if (params.target?.kind === 'site') {
    const site = await resolveSiteTarget({ siteId: params.target.siteId });
    if (site === null)
      return {
        root: null,
        protection: null,
        label: `site ${params.target.siteId}`,
        scratchpadName,
        target: invalid('noSite'),
        php: null,
      };
    return { protection: null, label: `site ${site.cwd}`, scratchpadName, ...siteRun(site) };
  }
  if (params.target !== undefined) {
    const folder = path.resolve(params.target.path);
    // ROB-121: the user chose this folder for a code run ("Local folder…"). Checked at every plan, so Apply's re-plan too.
    await savedGrantsOf(services).require('project', folder);
    const base = { root: folder, protection: null, label: `local ${folder}`, scratchpadName };
    if (!(await isFolder(folder))) return { ...base, target: invalid('folderMissing'), php: null };
    return { ...base, ...(await localTarget(deps, folder)) };
  }

  // A global scratchpad: a folder of the core's own, no autoload.
  if (params.projectId === undefined || params.environmentKey === undefined) {
    const folder = path.join(services.paths.tempDir, 'code-global');
    await mkdir(folder, { recursive: true });
    return {
      root: null,
      protection: null,
      label: 'local',
      scratchpadName,
      ...(await localTarget(deps, folder)),
    };
  }

  const env = await environmentTarget(services, params.projectId, params.environmentKey);
  const { project, environment, settings } = env;
  const where =
    settings.target === 'server'
      ? `server ${env.server?.name ?? '?'}:${settings.path}`
      : settings.target === 'docker'
        ? `docker ${settings.service}:${settings.path}`
        : settings.target === 'local'
          ? `local ${project.rootPath}`
          : `site ${env.site?.cwd ?? '?'}`;
  const base = {
    protection: { projectId: project.id, environmentKey: environment.key },
    label: `${project.name} · ${environment.name} (${where})`,
    scratchpadName,
    php: null,
  };
  if (env.problem !== null) return { ...base, root: null, target: invalid(env.problem) };
  switch (settings.target) {
    case 'server':
      return {
        ...base,
        root: settings.path,
        target: { kind: 'server', serverId: env.server?.id ?? '', path: settings.path },
      };
    case 'docker':
      return {
        ...base,
        root: settings.path,
        target: {
          kind: 'docker',
          projectPath: project.rootPath,
          composeFile: settings.composeFile ?? null,
          service: settings.service,
          path: settings.path,
        },
      };
    case 'local':
      return { ...base, root: project.rootPath, ...(await localTarget(deps, project.rootPath)) };
    case 'sites':
      return env.site === null
        ? { ...base, root: null, target: invalid('noSite') }
        : { ...base, ...siteRun(env.site) };
    default:
      return { ...base, root: null, target: invalid('unsupportedTarget') };
  }
}

/** Stable text naming where a run executes: equal for equal targets, never holding secrets. Null for a failed plan. */
export function targetIdentity(plan: RunPlan): string | null {
  const { target } = plan;
  switch (target.kind) {
    case 'local':
      return JSON.stringify(['local', target.cwd]);
    case 'server':
      return JSON.stringify(['server', target.serverId, target.path]);
    case 'docker':
      return JSON.stringify(['docker', target.projectPath, target.composeFile, target.service, target.path]);
    case 'failed':
      return null;
  }
}
