import { suiteError } from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';

import { SqlserverSession } from './session';

// `DriverDescriptor.cancel` for SQL Server (WP 5.3 plan §2.5): a TDS attention on the session's own socket, so no
// auxiliary session and no new connection. The batch ends CANCELLED; an open transaction stays open.

export function cancelSqlserver(target: DriverSession): Promise<void> {
  if (!(target instanceof SqlserverSession))
    return Promise.reject(suiteError('INVALID_INPUT', 'Not a SQL Server session'));
  target.cancel();
  return Promise.resolve();
}
