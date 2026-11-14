import {
  isLocalSnapshotTarget,
  suiteError,
  type ConnectionConfig,
  type EnvironmentTag,
} from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { configOf } from '#core/transfer/tools/status';

// Where a snapshot may write (capture and snapshot design §12, Q10): only to a connection whose own tag is `local` or
// `development`, and whose every Project link is to a `local` environment. A linked connection's environment is its
// link's (the #352 note), so a linked connection is judged and shown by that tag. The rule is checked when a plan is
// made, again when it is applied, and again just before every DROP DATABASE.

export interface SnapshotTarget {
  config: ConnectionConfig;
  /** The environment it is judged and shown by: its first link's, else its own tag. */
  tag: EnvironmentTag;
  local: boolean;
}

/** The tags of the Project environments the connection is linked to. */
export function linkedTags(services: Pick<CoreServices, 'store'>, connectionId: string): EnvironmentTag[] {
  return services.store.projectLinks.forTarget('database', 'connection', connectionId).flatMap((link) => {
    const found = services.store.projects
      .get(link.projectId)
      ?.data.environments.find((environment) => environment.key === link.environmentKey);
    return found ? [found.tag] : [];
  });
}

export function targetOf(services: CoreServices, connectionId: string): SnapshotTarget {
  const config = configOf(services, connectionId);
  const linked = linkedTags(services, connectionId);
  return {
    config,
    tag: linked[0] ?? config.environment,
    local: isLocalSnapshotTarget({ tag: config.environment, linkedTags: linked }),
  };
}

export const refusal = (reason: string, message: string, hint?: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason }, ...(hint === undefined ? {} : { hint }) });

/** The target, or INVALID_INPUT `targetNotLocal` before anything is planned or run. */
export function requireLocal(services: CoreServices, connectionId: string): SnapshotTarget {
  const target = targetOf(services, connectionId);
  if (!target.local)
    throw refusal(
      'targetNotLocal',
      `${target.config.name} isn’t a local database: snapshots write only to local ones`,
    );
  return target;
}
