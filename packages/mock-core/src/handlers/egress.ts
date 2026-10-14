import type { LedgerEntry } from '@suite/contracts';

import { cannedLedger } from '../fixtures/egress';
import { defineMockHandlers } from '../runtime/define';
import type { MockState } from '../runtime/state';

// egress.* (suite principles §3.4): the scenario's canned ledger, named after the connections and Servers that still
// exist. As in the core, a row is allowed while its owner still needs that host: a connection's own host (or, over
// SSH, its first hop), a Server, the update check.

function ledger(mock: MockState): LedgerEntry[] {
  return cannedLedger(mock.scenario).map((row) => {
    const { source } = row;
    if (source.kind === 'connection') {
      const connection = mock.connections.get(source.id);
      const needed =
        connection !== undefined &&
        (row.protocol === 'ssh' ? (connection.ssh?.hops.length ?? 0) > 0 : connection.host === row.host);
      return { ...row, sourceName: connection?.name ?? null, allowed: needed };
    }
    if (source.kind === 'server') {
      const server = mock.savedServers.get(source.id);
      return { ...row, sourceName: server?.name ?? null, allowed: server !== undefined };
    }
    return { ...row, sourceName: null, allowed: source.kind === 'update' };
  });
}

export default defineMockHandlers({
  'egress.ledger': (_params, { mock }) => ledger(mock),
  'egress.export': ({ filePath }, { mock }) => {
    const entries = ledger(mock);
    mock.files.set(
      filePath,
      `${JSON.stringify({ exportedAt: mock.now().toISOString(), appVersion: '0.0.0-mock', entries }, null, 2)}\n`,
    );
    return { count: entries.length };
  },
});
