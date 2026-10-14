import {
  CodeProjectSectionSchema,
  suiteError,
  type CodeEnvironmentInfo,
  type CodeEnvironmentSettings,
} from '@suite/contracts';

import { readProjectFile, writeProjectFileSection } from '#core/projects/file';
import type { ProjectsService } from '#core/projects/service';
import type { CoreServices } from '#core/services';
import { environmentTarget } from './targets';

// code.environments.* (run-code design §3.3, §10): each environment's target as planRun sees it, and edits to one
// entry of the project file's code.environments (every other key of the code section is kept).

export interface EnvironmentService {
  list(projectId: string): Promise<CodeEnvironmentInfo[]>;
  save(projectId: string, environmentKey: string, settings: CodeEnvironmentSettings | null): Promise<void>;
}

const SECTION = 'code';

export function createEnvironmentService(deps: {
  services: CoreServices;
  projects: ProjectsService;
}): EnvironmentService {
  const { services, projects } = deps;
  return {
    async list(projectId) {
      const project = await projects.get(projectId);
      return Promise.all(
        project.environments.map(async (environment) => {
          const target = await environmentTarget(services, projectId, environment.key);
          return {
            environmentKey: environment.key,
            settings: target.settings,
            source: target.source,
            serverName: target.settings.target === 'server' ? (target.server?.name ?? null) : null,
            problem: target.problem,
          };
        }),
      );
    },

    async save(projectId, environmentKey, settings) {
      const project = await projects.get(projectId);
      if (!project.environments.some((e) => e.key === environmentKey))
        throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
      const file = project.missing ? null : await readProjectFile(project.rootPath);
      if (file?.state !== 'ok')
        throw suiteError('INVALID_INPUT', `${project.name} has no readable project file`, {
          hint: 'Save the Project to the repository first.',
        });
      const raw = (file.file as Record<string, unknown>)[SECTION];
      const parsed = CodeProjectSectionSchema.safeParse(raw ?? {});
      if (!parsed.success)
        throw suiteError('PROJECT_FILE_INVALID', 'The project file’s code section is invalid', {
          hint: 'Fix the project file first, so your edits don’t replace it.',
        });
      // The section as written (not zod's output), so its other keys keep their order and values.
      const section = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      const environments = { ...(section['environments'] as Record<string, unknown> | undefined) };
      if (settings === null) delete environments[environmentKey];
      else environments[environmentKey] = settings;
      await writeProjectFileSection(project.rootPath, SECTION, { ...section, environments });
      services.events.broadcast('projects.changed', { projectId, reason: 'file' });
    },
  };
}
