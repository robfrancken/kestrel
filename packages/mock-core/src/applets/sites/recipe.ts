import {
  ProjectFileSchema,
  suiteError,
  type RecipeSource,
  type Site,
  type SitesProjectSection,
  type SitesRecipeProcess,
  type SitesRecipeState,
  type SitesRecipeSuggestion,
} from '@suite/contracts';

import { invalidInput } from '#mock-core/runtime/timeline';
import { projectFileAt, projectRecord, projectView } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { detectedProcesses } from './detect';
import { FAKE_COMPOSE } from './fixtures';
import { assignPorts } from './sites';
import {
  broadcastChanged,
  folderOf,
  mainOf,
  recipeLines,
  recipeOf,
  recipeSummary,
  siteRecord,
  sitesError,
  siteView,
} from './store';

// The project file's `sites` section in the mock (local sites design §4.3, §10.1, §10.2): read from the main site's
// Project file, suggested from the fake folder's files (nothing is written until the user saves), and saved with every
// other key kept. Approval is the start's (supervise.ts).

/** sites.recipe.get: the section, and what the next start would ask. */
export function recipeState(mock: MockState, siteId: string): SitesRecipeState {
  const record = siteRecord(mock, siteId);
  const read = recipeOf(mock, record);
  return {
    ...read,
    approval: recipeSummary(mock, record).approval,
    commands: recipeLines(mock, record),
  };
}

const entryOf = (argv: readonly string[], port: boolean, enabled: boolean): SitesRecipeProcess => ({
  run: [...argv],
  ...(port ? { port: true } : {}),
  ...(enabled ? {} : { start: 'manual' as const }),
});

/** sites.recipe.suggest: detection, the user's own processes, composer.json's dev script and the compose file. */
export function suggestRecipe(mock: MockState, siteId: string): SitesRecipeSuggestion {
  const record = siteRecord(mock, siteId);
  const main = mainOf(mock, record);
  const folder = folderOf(mock, record);
  const processes: Record<string, SitesRecipeProcess> = {};
  const sources: RecipeSource[] = [];
  const detected = detectedProcesses(folder, '{php}', () => 0);
  for (const process of detected)
    processes[process.key] = entryOf(
      process.argv.map((token) => (token === folder?.packageManager ? '{pm}' : token)),
      process.readiness === 'port',
      process.enabled,
    );
  if (detected.length > 0)
    sources.push({
      kind: 'detected',
      file: null,
      used: detected.map((p) => `processes.${p.key}`),
      skipped: [],
    });
  const own = Object.entries(record.processes).filter(([, saved]) => saved.run);
  for (const [key, saved] of own)
    processes[key] = entryOf(saved.run ?? [], saved.port === true, saved.enabled);
  if (own.length > 0)
    sources.push({ kind: 'personal', file: null, used: own.map(([key]) => `processes.${key}`), skipped: [] });
  if (folder?.kind === 'laravel')
    sources.push({
      kind: 'composer',
      file: 'composer.json',
      used: ['processes.web', 'processes.queue', ...(folder.vite ? ['processes.vite'] : [])],
      skipped: ['scripts.dev.pail: appLog'],
    });
  const compose = FAKE_COMPOSE[main.rootPath];
  const section: SitesProjectSection = {
    ...(folder?.phpConstraint ? { php: folder.phpConstraint } : {}),
    processes,
    ...(compose
      ? { services: { compose: compose.file, start: compose.services.map((service) => service.name) } }
      : {}),
  };
  if (compose)
    sources.push({
      kind: compose.sail ? 'sail' : 'detected',
      file: compose.file,
      used: ['services.compose', 'services.start'],
      skipped: [],
    });
  return { section, sources };
}

/**
 * sites.recipe.save: writes the `sites` key of the main site's Project file and keeps every other one; drops the user's
 * own commands the file now holds. A site without a Project → INVALID_INPUT `noProject`; no project file →
 * `noProjectFile`; an invalid one → PROJECT_FILE_INVALID.
 */
export function saveRecipe(mock: MockState, siteId: string, section: SitesProjectSection): Site {
  const record = siteRecord(mock, siteId);
  const main = mainOf(mock, record);
  if (main.projectId === null)
    throw sitesError('INVALID_INPUT', `${main.name} has no Project to save a recipe in`, 'noProject');
  const project = projectView(mock, projectRecord(mock, main.projectId));
  const file = projectFileAt(mock, project.rootPath);
  if (file.state === 'invalid')
    throw suiteError('PROJECT_FILE_INVALID', file.message, {
      hint: 'Fix the project file first, so your edits don’t replace it.',
      data: { line: file.line },
    });
  if (project.missing || file.state !== 'ok')
    throw sitesError(
      'INVALID_INPUT',
      `${project.name} has no readable project file`,
      'noProjectFile',
      'Write the project file first.',
    );
  const next = { ...file.file, sites: structuredClone(section) };
  const checked = ProjectFileSchema.safeParse(next);
  if (!checked.success) throw invalidInput('the project file', checked.error);
  mock.projectFiles.set(project.rootPath, next);
  mock.persist('projects');
  mock.events.broadcast('projects.changed', { projectId: project.id, reason: 'file' });
  for (const [key, saved] of Object.entries(main.processes)) {
    const entry = section.processes?.[key];
    if (saved.run && entry && JSON.stringify(entry.run) === JSON.stringify(saved.run)) {
      delete saved.run;
      delete saved.port;
    }
  }
  assignPorts(mock, main);
  broadcastChanged(mock, main.id, 'updated');
  return siteView(mock, record);
}
