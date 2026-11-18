import { suiteError, type DeployUnsafeValueData } from '@suite/contracts';

import type { LinkedEnvironment } from './area';
import { parseManaged, type HeaderLabel } from './header';
import type { LiveFile } from './read';

// Whose a managed file is (reviews of #290 and #292): its header names the Project environment that wrote it. Two
// deploy paths can slug to one name (`/var/www/a.b` and `/var/www/a_b`), and a site's or a worker's name can run into
// another's, so the file an area would write or remove may already be another environment's. No area changes one.

/** The Project environment a live managed file's header names; null without a header. */
export function claimOf(file: LiveFile | undefined): HeaderLabel | null {
  return file?.kind === 'file' ? (parseManaged(file.text)?.label ?? null) : null;
}

export const isOurs = (claim: HeaderLabel, environment: LinkedEnvironment): boolean =>
  claim.project === environment.project.name && claim.environmentKey === environment.environment.key;

/**
 * INVALID_INPUT `unsafeValue` naming `field`, saying why the value can't go on this Server: another environment holds
 * it. (A reason of its own would need a contract change.)
 */
export const refusedValue = (field: string, message: string, hint: string) =>
  suiteError('INVALID_INPUT', message, {
    hint,
    data: { reason: 'unsafeValue', field } satisfies DeployUnsafeValueData,
  });

/** Refuses when the live file at `path` is another Project environment's: `<path> is <project> · <env>'s <what>`. */
export function refuseClaimed(
  path: string,
  live: ReadonlyMap<string, LiveFile>,
  environment: LinkedEnvironment,
  refusal: { field: string; what: string; hint: string },
): void {
  const claim = claimOf(live.get(path));
  if (claim !== null && !isOurs(claim, environment))
    throw refusedValue(
      refusal.field,
      `${path} is ${claim.project} · ${claim.environmentKey}’s ${refusal.what}`,
      refusal.hint,
    );
}
