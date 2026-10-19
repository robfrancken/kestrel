import type { QueryEvent } from '../stores/runs';
import type { TargetChoice } from '../stores/targets';

// Opening a query's origin in the user's editor (query-lens design §3.1 "Origin chip", suite principles §5.3). The
// origin comes from the app's own code, so it is trusted no further than the run's Project or folder.

const absolute = (path: string): boolean => /^(?:[A-Za-z]:)?[\\/]/.test(path);

/**
 * What shell.openInEditor gets for an origin, or null when it can't be opened safely (the chip then copies it). A
 * relative origin in a Project environment goes as it is, with the Project: the core maps it onto the Project folder
 * and refuses one that leaves it. In a picked folder it is joined to that folder, unless a `..` segment would climb out.
 */
export function editorArgs(
  origin: NonNullable<QueryEvent['origin']>,
  target: TargetChoice,
): { projectId?: string; payload: { path: string; line: number } } | null {
  const { file, line } = origin;
  if (target.kind === 'environment') return { projectId: target.projectId, payload: { path: file, line } };
  if (absolute(file)) return { payload: { path: file, line } };
  if (target.kind !== 'folder' || file.split(/[\\/]/).includes('..')) return null;
  return { payload: { path: `${target.path.replace(/[\\/]+$/, '')}/${file}`, line } };
}
