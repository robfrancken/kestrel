import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { mintEntraToken, type EntraDeps } from '#core/auth/azure-entra';
import { connectionOwner, EGRESS_REASONS } from '#core/egress';

// WP 5.19 PR 8 (plan §4.2): a canary client secret and a canary JWT, through every way Entra sign-in can end, reach no
// sink: no error (message, hint, detail, data), no ledger row, and no serialized token. The token leaves only sealed.

const BIN = path.join(import.meta.dirname, '..', 'tunnels', 'fixtures', 'bin');
const OWNER = connectionOwner('conn-1');
const CANARY_SECRET = 'canary-client-secret-7f3a9c';
const CANARY_JWT = 'eyJjYW5hcnkiOiJoZWFkZXIifQ.eyJjYW5hcnkiOiJwYXlsb2FkIn0.Y2FuYXJ5LXNpZ25hdHVyZQ';

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-entra-leaks-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

function setup(program = path.join(BIN, 'az'), env: Record<string, string> = {}, loginOrigin?: string) {
  const sink = memoryLedgerSink();
  const gate = createEgressGate({ sink, loopback: 'listed' });
  const deps: EntraDeps = {
    signal: new AbortController().signal,
    az: () => Promise.resolve({ tool: 'az', program, prefixArgs: [], configured: false }),
    secret: () => Promise.resolve(CANARY_SECRET),
    gate,
    purpose: { applet: 'database', reason: EGRESS_REASONS.signIn, source: OWNER },
    oneShot: {
      env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: temp, ...env },
      home: temp,
    },
    ...(loginOrigin ? { loginOrigin } : {}),
  };
  return { deps, sink, gate };
}

/** Everything a sink could have been given. */
const leaked = (...values: unknown[]): string => JSON.stringify(values);
const outcome = (promise: Promise<unknown>): Promise<unknown> => promise.catch((error: unknown) => error);

describe('Entra sign-in leaks nothing', () => {
  it('az’s token, also echoed to stderr, leaves only sealed', async () => {
    const { deps, sink } = setup(undefined, { FAKE_CLOUD_TOKEN: CANARY_JWT, FAKE_CLOUD_ECHO: '1' });
    const token = await mintEntraToken(
      { kind: 'azureEntra', tenantId: null, clientId: null, method: 'default' },
      deps,
    );
    expect(leaked(token, sink.rows())).not.toContain(CANARY_JWT);
  });

  it('a failing az that prints the token on stderr: the error holds no JWT', async () => {
    const script = path.join(temp, 'az');
    writeFileSync(
      script,
      `#!/usr/bin/env node\nprocess.stderr.write("ERROR: AADSTS7000215 bad secret ${CANARY_JWT} Authorization: Bearer ${CANARY_JWT}\\n");\nprocess.exit(1);\n`,
    );
    chmodSync(script, 0o755);
    const { deps, sink } = setup(script);
    const error = await outcome(
      mintEntraToken({ kind: 'azureEntra', tenantId: null, clientId: null, method: 'default' }, deps),
    );
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { reason: 'denied' } });
    expect(leaked(error, sink.rows())).not.toContain(CANARY_JWT);
    expect(leaked(error)).not.toContain('Y2FuYXJ5LXNpZ25hdHVyZQ');
  });

  it('Entra’s answers, success or failure, carry neither the secret nor the token anywhere but the sealed value', async () => {
    let reply: { status: number; json: unknown } = { status: 200, json: {} };
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.json));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const { deps, sink, gate } = setup(undefined, {}, `http://127.0.0.1:${port}`);
      gate.allowFor(OWNER, [{ host: '127.0.0.1', port, protocol: 'https' }], {
        applet: 'database',
        reason: 'database',
      });
      const auth = {
        kind: 'azureEntra' as const,
        tenantId: '11111111-2222-3333-4444-555555555555',
        clientId: '99999999-8888-7777-6666-555555555555',
        method: 'clientSecret' as const,
      };
      reply = { status: 200, json: { access_token: CANARY_JWT, expires_in: 3599, token_type: 'Bearer' } };
      const token = await mintEntraToken(auth, deps);
      reply = {
        status: 401,
        json: {
          error: 'invalid_client',
          error_description: `AADSTS7000215: Invalid client secret ${CANARY_SECRET}. Trace ${CANARY_JWT}`,
        },
      };
      const failed = await outcome(mintEntraToken(auth, deps));
      reply = { status: 200, json: { access_token: `${CANARY_SECRET} ${CANARY_JWT}`, expires_in: 'soon' } };
      const odd = await outcome(mintEntraToken(auth, deps));
      expect(failed).toMatchObject({ code: 'TOOL_FAILED' });
      expect(odd).toMatchObject({ code: 'TOOL_FAILED', data: { reason: 'badOutput' } });
      const everything = leaked(token, failed, odd, sink.rows());
      expect(everything).not.toContain(CANARY_SECRET);
      expect(everything).not.toContain(CANARY_JWT);
    } finally {
      server.close();
    }
  });
});
