import { suiteError, type ConnectionDraft } from '@suite/contracts';
import { startupProblems } from '@suite/sql-tools';

import type { CoreServices } from '../services';
import { refuseCloudProblems } from '../tunnels/validate';
import { refuseCloudConflict } from './connection-manager';
import { preConnectProblems } from './pre-connect';
import { engineDialect } from './safety';
import { refuseSshRouteConflict } from './server-route';

// The checks a connection must pass before it is stored (database 1.x §7.3; WP 5.19's cloud checks): connections.save
// runs them on a draft, and sync (WP 5.20 plan §3.5) on each version it would apply, so the folder can't store what a
// window couldn't.

/**
 * Refuses its own SSH hops with a saved Server (2.55.0), startup SQL that does more than change session settings or
 * read, and a pre-connect command that breaks the rules (database 1.x §7.3), before anything is encrypted or stored.
 */
export function validateRunnable(services: Pick<CoreServices, 'drivers'>, draft: ConnectionDraft): void {
  refuseSshRouteConflict(draft);
  refuseCloudConflict(draft);
  refuseCloudProblems(draft);
  if (draft.startupSql?.trim()) {
    const problems = startupProblems(draft.startupSql, engineDialect(services.drivers, draft.engine));
    if (problems.length > 0)
      throw suiteError('INVALID_INPUT', 'Startup SQL may only change session settings or read', {
        data: { field: 'startupSql', problems },
      });
  }
  if (draft.preConnect) {
    const problems = preConnectProblems(draft.preConnect, process.platform);
    const first = problems[0];
    if (first)
      throw suiteError(
        'INVALID_INPUT',
        `The pre-connect command isn't valid (${first.field}: ${first.reason})`,
        {
          data: { field: first.field, problems },
        },
      );
  }
}
