import type { ManagedDrift } from '@suite/contracts';

import { bodyHash, parseManaged } from './header';

// Drift (deploy Phase 2 plan §3.2, DEPLOY-23): how a file at a managed path compares with its own header and with
// what the project file renders there.

/**
 * `live` is the file's text on the Server (null: absent). `rendered` is the body the project file renders at its path:
 * null when the project file expects no file there, undefined when no Project environment says (a Server-level read,
 * which can only tell a hand edit from a file it wrote).
 */
export function driftOf(live: string | null, rendered?: string | null): ManagedDrift {
  if (live === null) return typeof rendered === 'string' ? 'missing' : 'none';
  const managed = parseManaged(live);
  if (managed === null) return 'foreign';
  if (managed.hash !== bodyHash(managed.body)) return 'handEdited';
  if (rendered === undefined) return 'none';
  return rendered === managed.body ? 'none' : 'outOfDate';
}
