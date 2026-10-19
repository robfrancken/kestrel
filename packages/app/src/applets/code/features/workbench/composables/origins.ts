import type { QueryEvent } from '../stores/runs';
import type { TargetChoice } from '../stores/targets';

// Opening a query's origin in the user's editor (query-lens design §3.1 "Origin chip", suite principles §5.3). The
// origin comes from the app's own code, so it is trusted no further than the run's Project or folder.

const absolute = (path: string): boolean => /^(?:[A-Za-z]:)?[\\/]/.test(path);
const climbs = (path: string): boolean => path.split(/[\\/]+/).includes('..');

/**
 * An absolute `file` inside the folder `root`: a prefix of whole segments, with no `..` and not a network or device
 * path (`\\host\share`, `//host`, `\\?\`).
 */
function insideFolder(file: string, root: string): boolean {
  if (/^[\\/]{2}/.test(file) || climbs(file)) return false;
  const base = root.replace(/[\\/]+$/, '');
  return file.startsWith(base) && /^[\\/]./.test(file.slice(base.length));
}

/**
 * What shell.openInEditor gets for an origin, or null when it can't be opened safely (the chip then copies it). A
 * relative origin in a Project environment goes as it is, with the Project: the core maps it onto the Project folder
 * and refuses one that leaves it. In a picked folder it is joined to that folder, unless a `..` segment would climb out.
 * An absolute origin is outside the run's root (spec §3.2), and on a server or in Docker it's that machine's path: it
 * opens only when it lies inside a picked local folder. Anything else would let the app's code make the editor (and,
 * on the way, the file system) reach a path of its choosing, a network share included.
 */
export function editorArgs(
  origin: NonNullable<QueryEvent['origin']>,
  target: TargetChoice,
): { projectId?: string; payload: { path: string; line: number } } | null {
  const { file, line } = origin;
  if (absolute(file))
    return target.kind === 'folder' && insideFolder(file, target.path)
      ? { payload: { path: file, line } }
      : null;
  if (target.kind === 'environment') return { projectId: target.projectId, payload: { path: file, line } };
  if (target.kind !== 'folder' || climbs(file)) return null;
  return { payload: { path: `${target.path.replace(/[\\/]+$/, '')}/${file}`, line } };
}
