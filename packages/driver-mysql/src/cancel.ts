import type { DriverSession, ExecuteOptions } from '@suite/driver-api';

import { MysqlSession } from './session';

// `cancel` (WP 1.2 item 7): KILL QUERY <thread id> over a short-lived auxiliary session. KILL QUERY stops the
// statement and keeps the connection (and any open transaction). The target is marked first, so a statement the
// server ends normally (MySQL's interrupted SLEEP) still reports CANCELLED.

const discard: ExecuteOptions = {
  signal: new AbortController().signal,
  batchSize: 1,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
};

export async function cancelMysql(
  target: DriverSession,
  connectAux: () => Promise<DriverSession>,
): Promise<void> {
  const aux = await connectAux();
  try {
    const threadId = Number(target.backendId);
    if (!(target instanceof MysqlSession) || !Number.isSafeInteger(threadId) || !target.requestCancel())
      return;
    await aux.execute(`KILL QUERY ${threadId}`, discard);
  } finally {
    await aux.close();
  }
}
