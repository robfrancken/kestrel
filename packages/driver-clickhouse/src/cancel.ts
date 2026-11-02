import { suiteError } from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';

import { ClickhouseSession } from './session';

// DriverDescriptor.cancel for ClickHouse (WP 5.5 plan §2.9): stops whatever the session is running, as the statement's
// own signal does. It needs no auxiliary session: KILL QUERY goes out as one more stateless request.

export function cancelClickhouse(target: DriverSession): Promise<void> {
  if (!(target instanceof ClickhouseSession))
    return Promise.reject(suiteError('INVALID_INPUT', 'Not a ClickHouse session'));
  return target.cancel();
}
