import type { EgressSource } from '@suite/contracts';
import type { LedgerRow } from '@suite/egress';

import type { AppStore } from '../types';
import type { RepoContext } from './context';

interface Row {
  host: string;
  port: number;
  protocol: LedgerRow['protocol'];
  applet: string;
  source_kind: string;
  source_id: string;
  reason: string;
  first_seen: string;
  last_used: string;
  count: number;
  blocked: number;
}

/** The source as two columns: its kind, and its id (a download's job id, '' for the update check). */
function sourceColumns(source: EgressSource): [string, string] {
  switch (source.kind) {
    case 'download':
      return [source.kind, source.jobId];
    case 'update':
      return [source.kind, ''];
    default:
      return [source.kind, source.id];
  }
}

function sourceOf(kind: string, id: string): EgressSource | null {
  switch (kind) {
    case 'download':
      return { kind, jobId: id };
    case 'update':
      return { kind };
    case 'connection':
    case 'server':
    case 'account':
    case 'provider':
    case 'tunnel':
    case 'site':
      return { kind, id };
    default:
      return null;
  }
}

/** Suite principles §3.4: the Network ledger. A row of a source kind this version doesn't know is left out. */
export function createEgressLedgerRepo({ db, open }: RepoContext): AppStore['egressLedger'] {
  const upsert = db.prepare<
    [string, number, string, string, string, string, string, string, string, number, number]
  >(
    `INSERT INTO egress_ledger
       (host, port, protocol, applet, source_kind, source_id, reason, first_seen, last_used, count, blocked)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (host, port, protocol, applet, source_kind, source_id) DO UPDATE SET
       reason = excluded.reason,
       last_used = excluded.last_used,
       count = count + excluded.count,
       blocked = blocked + excluded.blocked`,
  );
  const all = db.prepare<[], Row>(
    'SELECT * FROM egress_ledger ORDER BY applet, host, port, protocol, source_kind, source_id',
  );

  return {
    record(use) {
      open();
      const [kind, id] = sourceColumns(use.purpose.source);
      const connected = use.outcome === 'connected' ? 1 : 0;
      upsert.run(
        use.host,
        use.port,
        use.protocol,
        use.purpose.applet,
        kind,
        id,
        use.purpose.reason,
        use.at,
        use.at,
        connected,
        1 - connected,
      );
    },
    list() {
      open();
      return all.all().flatMap((row) => {
        const source = sourceOf(row.source_kind, row.source_id);
        if (source === null) return [];
        return [
          {
            host: row.host,
            port: row.port,
            protocol: row.protocol,
            applet: row.applet,
            reason: row.reason,
            source,
            firstSeen: row.first_seen,
            lastUsed: row.last_used,
            count: row.count,
            blocked: row.blocked,
          },
        ];
      });
    },
  };
}
