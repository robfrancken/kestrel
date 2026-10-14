import {
  CodeProjectSectionSchema,
  suiteError,
  type CodeEnvironmentInfo,
  type CodeEnvironmentSettings,
  type CodeProjectSection,
  type Project,
} from '@suite/contracts';

import { projectFileAt, projectRecord, projectView } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';

// Environment targets (run-code design §3.3): the `code` section of a Project's (fake) project file, and why an
// environment can't run (the same problems as the core's).

const LOCAL: CodeEnvironmentSettings = { target: 'local' };

/** The project file's code section: undefined without a readable file, null when the section is invalid. */
function section(mock: MockState, project: Project): CodeProjectSection | null | undefined {
  const file = projectFileAt(mock, project.rootPath);
  if (file.state !== 'ok') return undefined;
  const parsed = CodeProjectSectionSchema.safeParse(file.file['code'] ?? {});
  return parsed.success ? parsed.data : null;
}

/** The saved Servers linked to an environment. */
function linkedServers(mock: MockState, projectId: string, environmentKey: string) {
  return mock.projectLinks.flatMap((link) => {
    const server =
      link.projectId === projectId &&
      link.environmentKey === environmentKey &&
      link.applet === 'shared' &&
      link.kind === 'server'
        ? mock.savedServers.get(link.targetId)
        : undefined;
    return server ? [server] : [];
  });
}

function info(
  mock: MockState,
  project: Project,
  code: CodeProjectSection | null | undefined,
  environmentKey: string,
): CodeEnvironmentInfo {
  const saved = code?.environments[environmentKey];
  const settings = structuredClone(saved ?? LOCAL);
  const servers = settings.target === 'server' ? linkedServers(mock, project.id, environmentKey) : [];
  const problem = project.missing
    ? 'folderMissing'
    : code === null
      ? 'invalidSection'
      : settings.target === 'sites'
        ? 'unsupportedTarget'
        : settings.target === 'server' && servers.length === 0
          ? 'noServer'
          : servers.length > 1
            ? 'severalServers'
            : null;
  return {
    environmentKey,
    settings,
    source: saved ? 'file' : 'default',
    serverName: servers.length === 1 ? servers[0]!.name : null,
    problem,
  };
}

export function environmentInfos(mock: MockState, projectId: string): CodeEnvironmentInfo[] {
  const project = projectView(mock, projectRecord(mock, projectId));
  const code = section(mock, project);
  return project.environments.map((e) => info(mock, project, code, e.key));
}

/** One environment's target; NOT_FOUND for an unknown Project or environment. */
export function environmentTarget(
  mock: MockState,
  projectId: string,
  environmentKey: string,
): { project: Project; environment: Project['environments'][number]; info: CodeEnvironmentInfo } {
  const project = projectView(mock, projectRecord(mock, projectId));
  const environment = project.environments.find((e) => e.key === environmentKey);
  if (!environment)
    throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
  return { project, environment, info: info(mock, project, section(mock, project), environmentKey) };
}

/** Writes one entry of the project file's code.environments (null removes it); the Project needs a readable file. */
export function saveEnvironment(
  mock: MockState,
  projectId: string,
  environmentKey: string,
  settings: CodeEnvironmentSettings | null,
): void {
  const { project } = environmentTarget(mock, projectId, environmentKey);
  const file = projectFileAt(mock, project.rootPath);
  if (project.missing || file.state !== 'ok')
    throw suiteError('INVALID_INPUT', `${project.name} has no readable project file`, {
      hint: 'Write the project file first.',
    });
  const parsed = CodeProjectSectionSchema.safeParse(file.file['code'] ?? {});
  if (!parsed.success)
    throw suiteError('PROJECT_FILE_INVALID', 'The project file’s code section is invalid', {
      hint: 'Fix the project file first, so your edits don’t replace it.',
    });
  const environments = { ...parsed.data.environments };
  if (settings === null) delete environments[environmentKey];
  else environments[environmentKey] = structuredClone(settings);
  mock.projectFiles.set(project.rootPath, { ...file.file, code: { ...parsed.data, environments } });
  mock.persist('projects');
  mock.events.broadcast('projects.changed', { projectId, reason: 'file' });
}
