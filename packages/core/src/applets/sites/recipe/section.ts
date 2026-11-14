import { realpath } from 'node:fs/promises';
import path from 'node:path';

import {
  ProjectFileSchema,
  SitesProjectSectionSchema,
  suiteError,
  type Project,
  type ProjectFile,
  type SitesProjectSection,
} from '@suite/contracts';

import { readProjectFile, writeProjectFileSection } from '#core/projects/file';
import type { AppStore } from '#core/store/types';
import { invalidInput } from '#core/util/invalid-input';

// Local sites design §4.3 (WP 13.8): the project file's `sites` section as the core reads it. The file is committed,
// so anyone who can change the repository wrote it: an invalid section names its first problem and is not used (the
// site falls back to what detection and the user's own settings give); it never stops the site.

export interface SectionRead {
  state: 'ok' | 'absent' | 'invalid';
  section: SitesProjectSection | null;
  /** The first problem of an invalid section, by its path in the file (`sites.processes.web.run`). */
  error: { path: string; message: string } | null;
}

export function readSitesSection(file: ProjectFile | null): SectionRead {
  const raw = file?.['sites'];
  if (raw === undefined) return { state: 'absent', section: null, error: null };
  const parsed = SitesProjectSectionSchema.safeParse(raw);
  if (parsed.success) return { state: 'ok', section: parsed.data, error: null };
  const issue = parsed.error.issues[0];
  return {
    state: 'invalid',
    section: null,
    error: { path: ['sites', ...(issue?.path ?? [])].join('.'), message: issue?.message ?? 'Not valid' },
  };
}

/** Whether `docroot` is a folder inside `root` once links are followed: `-t <docroot>` serves what it holds. */
export async function docrootInside(root: string, docroot: string): Promise<boolean> {
  try {
    const [base, target] = await Promise.all([realpath(root), realpath(path.resolve(root, docroot))]);
    return target === base || target.startsWith(base + path.sep);
  } catch {
    return false;
  }
}

/**
 * sites.recipe.save (§3.1.4 of the plan): writes the `sites` key of the Project file with the core's key-preserving
 * rewrite. No project file → INVALID_INPUT `noProjectFile` (projects.writeFile first); an unreadable one →
 * PROJECT_FILE_INVALID, so the edit never replaces it; a section the file may not hold → INVALID_INPUT, nothing written.
 * {brand} never stages or commits.
 */
export async function saveSitesSection(project: Project, section: SitesProjectSection): Promise<void> {
  const read = project.missing ? null : await readProjectFile(project.rootPath);
  if (read?.state === 'invalid')
    throw suiteError('PROJECT_FILE_INVALID', read.message, {
      hint: 'Fix the project file first, so your edits don’t replace it.',
      data: { line: read.line },
    });
  if (read?.state !== 'ok')
    throw suiteError('INVALID_INPUT', `${project.name} has no readable project file`, {
      hint: 'Write the project file first.',
      data: { reason: 'noProjectFile' },
    });
  const checked = ProjectFileSchema.safeParse({ ...read.file, sites: section });
  if (!checked.success) throw invalidInput('the project file', checked.error);
  await writeProjectFileSection(project.rootPath, 'sites', section);
}

/**
 * The Project's `sites` section as its file says now, else as it last parsed; null without a Project or a section, and
 * for an invalid one, which is never used.
 */
export async function projectSitesSection(
  store: Pick<AppStore, 'projects'>,
  projectId: string | null,
): Promise<SitesProjectSection | null> {
  const project = projectId === null ? null : store.projects.get(projectId);
  if (!project) return null;
  const read = await readProjectFile(project.rootPath);
  const parsed = SitesProjectSectionSchema.safeParse(
    (read.state === 'ok' ? read.file : project.data.lastGoodFile)?.['sites'],
  );
  return parsed.success ? parsed.data : null;
}
