import type { EgressPurpose } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createCoreEgress, REVIEW_WINDOW_BLOCKED_ROWS } from '#core/egress';
import { createMemoryStore } from '#core/store/memory';
import { recordingLogger } from '../runtime/fakes';

// The core's egress gate (suite principles §3.2): refusals are logged and listed in the Network ledger, except that a
// review window's page, which can try any host it likes, neither names its hosts in the log nor grows the ledger
// without limit (review Phase 3 plan §3.1.4, security review of #585 and #586).

const window = (id: string): EgressPurpose => ({
  applet: 'review',
  reason: 'browse',
  source: { kind: 'reviewWindow', id },
});

function setup() {
  const store = createMemoryStore();
  const logger = recordingLogger();
  const gate = createCoreEgress({ store, logger });
  const refuse = (host: string, purpose: EgressPurpose, port = 443) =>
    expect(() => gate.checkOwn({ host, port, protocol: 'https' }, purpose)).toThrow();
  return { store, logger, refuse };
}

describe('createCoreEgress', () => {
  it('logs a refusal at error level, with its host', () => {
    const { logger, refuse } = setup();
    refuse('db.example.com', {
      applet: 'database',
      reason: 'database',
      source: { kind: 'connection', id: 'c1' },
    });
    expect(logger.lines).toHaveLength(1);
    expect(JSON.parse(logger.lines[0] ?? '{}')).toMatchObject({
      level: 'error',
      fields: { host: 'db.example.com', port: 443 },
    });
  });

  it('logs a review window page’s refusal at debug level, without its host or port', () => {
    const { logger, refuse } = setup();
    refuse('tracker.example.net', window('w1'), 8443);
    expect(logger.lines).toHaveLength(1);
    expect(JSON.parse(logger.lines[0] ?? '{}')).toMatchObject({ level: 'debug' });
    expect(logger.lines[0]).not.toContain('tracker.example.net');
    expect(logger.lines[0]).not.toContain('8443');
  });

  it(`lists at most ${REVIEW_WINDOW_BLOCKED_ROWS} refused hosts per review window, still counting those listed`, () => {
    const { store, refuse } = setup();
    for (let i = 0; i < REVIEW_WINDOW_BLOCKED_ROWS + 30; i++) refuse(`h${i}.example.net`, window('w1'));
    refuse('h0.example.net', window('w1'));
    refuse('other.example.net', window('w2'));
    const rows = store.egressLedger.list();
    const ofWindow = (id: string) =>
      rows.filter((row) => row.source.kind === 'reviewWindow' && row.source.id === id);
    expect(ofWindow('w1')).toHaveLength(REVIEW_WINDOW_BLOCKED_ROWS);
    expect(ofWindow('w1').find((row) => row.host === 'h0.example.net')?.blocked).toBe(2);
    expect(ofWindow('w2').map((row) => row.host)).toEqual(['other.example.net']);
  });

  it('lists every refusal of anything else', () => {
    const { store, refuse } = setup();
    const purpose: EgressPurpose = {
      applet: 'database',
      reason: 'database',
      source: { kind: 'connection', id: 'c1' },
    };
    for (let i = 0; i < REVIEW_WINDOW_BLOCKED_ROWS + 5; i++) refuse(`h${i}.example.net`, purpose);
    expect(store.egressLedger.list()).toHaveLength(REVIEW_WINDOW_BLOCKED_ROWS + 5);
  });
});
