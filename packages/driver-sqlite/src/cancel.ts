import { suiteError } from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';

import { SqliteSession } from './session';

// `DriverDescriptor.cancel` for SQLite (01 §4.2, WP 1.3 item 4): no auxiliary session, the target's worker is
// terminated and the next call on the session starts a new one.

export function cancelSqlite(target: DriverSession): Promise<void> {
  if (!(target instanceof SqliteSession))
    return Promise.reject(suiteError('INVALID_INPUT', 'Not a SQLite session'));
  target.cancel();
  return Promise.resolve();
}
