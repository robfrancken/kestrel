import { createEgressGate, type EgressGate } from '@suite/egress';

import type { Logger } from '../services';
import type { AppStore } from '../store/types';
import { storeLedgerSink } from './sink';

// The core's egress gate (suite principles §3.2): one per core, created at start-up (it opens nothing until asked),
// recording into the app store's egress_ledger table.

export * from './owners';
export { REVIEW_WINDOW_BLOCKED_ROWS } from './sink';

/**
 * The gate every connection, SSH hop and Server connects through. A refusal is logged at error level, with host,
 * port and purpose but never a credential: the core can't tell a development build from a packaged one, and a
 * refusal means code reached for a host nothing configured. A review window's page is the exception: it may try any
 * host, so its refusals are logged at debug level, saying nothing about the request (review Phase 3 plan §3.1.4).
 */
export function createCoreEgress(deps: {
  store: Pick<AppStore, 'egressLedger'>;
  logger: Logger;
}): EgressGate {
  return createEgressGate({
    sink: storeLedgerSink(deps.store),
    onDenied: ({ host, port, applet, reason, purpose }) =>
      purpose.source.kind === 'reviewWindow'
        ? deps.logger.debug('Egress refused a review window’s page', { applet, reason })
        : deps.logger.error('Egress refused: nothing configured needs this host', {
            host,
            port,
            applet,
            reason,
            source: purpose.source.kind,
          }),
  });
}
