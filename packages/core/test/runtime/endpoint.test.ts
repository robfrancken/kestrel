import { SuiteErrorException, suiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { endpointChanged, withEndpoint } from '#core/runtime/endpoint';

// 02 §5.az and the review of #561: a connect's refusal names the saved host and port, unless it went to a socket.

const direct = { host: 'db.internal', port: 5432, socketPath: null };

describe('withEndpoint', () => {
  it('names the saved host and port of a refusal or a timeout, and nothing else', () => {
    for (const code of ['CONNECTION_REFUSED', 'CONNECTION_TIMEOUT'] as const)
      expect(withEndpoint(suiteError(code, 'nope'), direct, false), code).toMatchObject({
        code,
        data: { host: 'db.internal', port: 5432 },
      });
    const tls = suiteError('TLS_ERROR', 'nope');
    expect(withEndpoint(tls, direct, false)).toBe(tls);
  });

  it('names no host and port for a socket, unless a tunnel carried the connect', () => {
    const socket = { host: 'db.internal', port: 5432, socketPath: '/tmp/.s.PGSQL.5432' };
    const refused = suiteError('CONNECTION_REFUSED', 'nope');
    expect(withEndpoint(refused, socket, false)).toBe(refused);
    expect(withEndpoint(refused, socket, true)).toMatchObject({ data: { host: 'db.internal', port: 5432 } });
  });

  it("keeps the original error's cause and stack, for the log", () => {
    const native = new Error('connect ECONNREFUSED 127.0.0.1:5432');
    const refused = new SuiteErrorException({ code: 'CONNECTION_REFUSED', message: 'nope', retryable: true });
    Object.assign(refused, { cause: native });
    const named = withEndpoint(refused, direct, false) as Error;
    expect(named).not.toBe(refused);
    expect(named.cause).toBe(native);
    expect(named.stack).toBe(refused.stack);
  });
});

describe('endpointChanged', () => {
  const saved = { host: 'db.internal', port: 5432, socketPath: null, ssh: null };

  it('sees a connection start or stop going through a saved Server, or change Server (2.55.0)', () => {
    expect(endpointChanged(saved, { ...saved, sshServerId: 's1' })).toBe(true);
    expect(endpointChanged({ ...saved, sshServerId: 's1' }, { ...saved, sshServerId: 's2' })).toBe(true);
    expect(endpointChanged({ ...saved, sshServerId: 's1' }, saved)).toBe(true);
    expect(endpointChanged(saved, { ...saved, sshServerId: null })).toBe(false);
  });
});
