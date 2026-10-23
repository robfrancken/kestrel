import type { DeployRun } from '@suite/contracts';

// The failed tail's PHP stack frames (deploy Phase 2 plan §3.8, §4.1 row 7): each becomes a link that opens the file in
// the user's editor, mapped from the release folder onto the Project's (shell.openInEditor's remoteRoot). The tail is
// the server's text, so a frame is matched by a strict pattern and linked only under the run's own release folder;
// everything else stays text, and the parts keep every character in order.

export interface Frame {
  path: string; // the server's absolute path
  line: number;
  root: string; // the release folder it sits under
}

export type TailPart = { text: string; frame: null } | { text: string; frame: Frame };

// An absolute path ending in .php, then ":42", " line 42" (Laravel and Symfony) or " on line 42" (PHP's own errors).
// It starts only where a path starts, so a long run of path characters is scanned once.
const FRAME =
  /(?<![A-Za-z0-9._@+/-])(\/[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*\.php)(?::(\d{1,9})| (?:on )?line (\d{1,9}))/g;

const hasDotSegment = (path: string): boolean =>
  path.split('/').some((segment) => segment === '.' || segment === '..');

/**
 * The folders a run's code lives in on its Servers: each release it made (`<path>/releases/<id>`), or the deploy path
 * itself for the script strategy, which deploys in place.
 */
export function releaseRoots(run: Pick<DeployRun, 'strategy' | 'path' | 'releaseId' | 'servers'>): string[] {
  const path = run.path.replace(/\/+$/, '');
  if (run.strategy === 'script') return [path];
  const ids = [run.releaseId, ...run.servers.map((leg) => leg.releaseId)];
  return [...new Set(ids.filter((id): id is string => id !== null))].map((id) => `${path}/releases/${id}`);
}

/** The frame a match names, when it is under one of `roots`. */
function frameOf(path: string, line: number, roots: readonly string[]): Frame | null {
  if (line < 1 || hasDotSegment(path)) return null;
  const root = roots.find((candidate) => path.startsWith(`${candidate}/`));
  return root === undefined ? null : { path, line, root };
}

/** The tail as text and frames, in order. */
export function tailParts(tail: string, roots: readonly string[]): TailPart[] {
  const parts: TailPart[] = [];
  let at = 0;
  const text = (end: number) => {
    if (end > at) parts.push({ text: tail.slice(at, end), frame: null });
  };
  if (roots.length > 0)
    for (const match of tail.matchAll(FRAME)) {
      const [whole, path = '', colon, line] = match;
      const frame = frameOf(path, Number(colon ?? line), roots);
      if (frame === null) continue;
      text(match.index);
      parts.push({ text: whole, frame });
      at = match.index + whole.length;
    }
  text(tail.length);
  return parts;
}
