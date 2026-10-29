import { describe, expect, it } from 'vitest';

import {
  EXTERNAL_DRIVER_PROTOCOL_VERSION,
  negotiateProtocol,
  protocolCompatible,
} from '#driver-api/protocol';

// Protocol version negotiation (WP 5.1 §3.2.1): the driver answers the newest version it speaks that isn't newer
// than the host's.

describe('protocol versions', () => {
  it('is 1.0', () => {
    expect(EXTERNAL_DRIVER_PROTOCOL_VERSION).toBe('1.0');
  });

  it('takes an answer of the host’s major at or below its minor', () => {
    expect(negotiateProtocol('1.0', '1.0')).toBe('1.0');
    expect(negotiateProtocol('1.2', '1.1')).toBe('1.1');
  });

  it('refuses a newer minor, another major, and anything that is not a version', () => {
    expect(negotiateProtocol('1.0', '1.1')).toBeNull();
    expect(negotiateProtocol('1.0', '2.0')).toBeNull();
    expect(negotiateProtocol('1.0', 'x')).toBeNull();
    expect(negotiateProtocol('1.0', '1.0.0')).toBeNull();
    expect(negotiateProtocol('1.0', '01.0')).toBeNull();
  });

  it('lists a manifest of any minor of this major as compatible', () => {
    expect(protocolCompatible('1.0')).toBe(true);
    expect(protocolCompatible('1.7')).toBe(true);
    expect(protocolCompatible('2.0')).toBe(false);
    expect(protocolCompatible('one')).toBe(false);
  });
});
