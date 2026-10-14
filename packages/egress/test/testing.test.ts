import type { EgressPurpose } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { createEgressGate, memoryLedgerSink } from '../src';
import { listLoopbackConnections } from '../src/testing/recorder';

// The test-build switch behind SUITE_EGRESS_LOOPBACK=listed: gates made afterwards list loopback connections.

const purpose: EgressPurpose = {
  applet: 'database',
  reason: 'database',
  source: { kind: 'connection', id: 'c1' },
};
const loopback = { host: '127.0.0.1', port: 5432, protocol: 'tcp' as const };

afterEach(() => listLoopbackConnections(false));

describe('listLoopbackConnections', () => {
  it('makes gates created afterwards list loopback, unless they say otherwise', () => {
    listLoopbackConnections();
    const listed = createEgressGate({ sink: memoryLedgerSink() });
    const exempt = createEgressGate({ sink: memoryLedgerSink(), loopback: 'exempt' });
    listed.noteUse(loopback, purpose);
    exempt.noteUse(loopback, purpose);
    expect(listed.ledger()).toHaveLength(1);
    expect(exempt.ledger()).toEqual([]);
  });

  it('is off unless asked for', () => {
    const gate = createEgressGate({ sink: memoryLedgerSink() });
    gate.noteUse(loopback, purpose);
    expect(gate.ledger()).toEqual([]);
  });
});
