import { suiteError } from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';

import { DuckdbSession } from './session';

// `DriverDescriptor.cancel` for DuckDB (WP 5.4 plan §2.7): interrupt the target's connection; nothing restarts.

export function cancelDuckdb(target: DriverSession): Promise<void> {
  if (!(target instanceof DuckdbSession))
    return Promise.reject(suiteError('INVALID_INPUT', 'Not a DuckDB session'));
  target.interrupt();
  return Promise.resolve();
}
