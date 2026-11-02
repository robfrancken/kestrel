import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createEgressGate, memoryLedgerSink, type EgressGate } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { entraEgressRules, entraTenant, mintEntraToken, type EntraDeps } from '#core/auth/azure-entra';
import { connectionOwner, EGRESS_REASONS } from '#core/egress';
import { unseal } from '#core/runtime/sealed';

// WP 5.19 PR 8 (plan §3.5, §3.9; approval changes 1 and 5): Azure Entra ID sign-in. `default` asks the user's `az` for
// an oss-rdbms token; `clientSecret` posts the connection's client secret to Entra through the egress gate, with no
// redirect and only the connection's own rules. The tenant is lowercased, then checked, before it reaches a URL or argv.

const BIN = path.join(import.meta.dirname, '..', 'tunnels', 'fixtures', 'bin');
const AZ = { tool: 'az' as const, program: path.join(BIN, 'az'), prefixArgs: [], configured: false };
const OWNER = connectionOwner('conn-1');
const SECRET = 'entra-client-secret-0123456789';

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-entra-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const DEFAULT = { kind: 'azureEntra' as const, tenantId: null, clientId: null, method: 'default' as const };
const CLIENT = {
  kind: 'azureEntra' as const,
  tenantId: '11111111-2222-3333-4444-555555555555',
  clientId: '99999999-8888-7777-6666-555555555555',
  method: 'clientSecret' as const,
};

function setup(env: Record<string, string> = {}, gate?: EgressGate, loginOrigin?: string) {
  const sink = memoryLedgerSink();
  const used = gate ?? createEgressGate({ sink, loopback: 'listed' });
  let azAsked = 0;
  const deps: EntraDeps = {
    signal: new AbortController().signal,
    az: () => (azAsked++, Promise.resolve(AZ)),
    secret: () => Promise.resolve(SECRET),
    gate: used,
    purpose: { applet: 'database', reason: EGRESS_REASONS.signIn, source: OWNER },
    oneShot: {
      env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: temp, ...env },
      home: temp,
    },
    ...(loginOrigin ? { loginOrigin } : {}),
  };
  return { deps, sink, gate: used, azAsked: () => azAsked };
}

/** A loopback stand-in for Entra's token endpoint, recording each request and its body. */
async function tokenServer(
  answer: (body: string) => { status: number; json?: unknown; headers?: Record<string, string> },
) {
  const requests: { url: string; body: string; contentType: string | undefined }[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      requests.push({ url: req.url ?? '', body, contentType: req.headers['content-type'] });
      const reply = answer(body);
      res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
      res.end(reply.json === undefined ? '' : JSON.stringify(reply.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { port, origin: `http://127.0.0.1:${port}`, requests, close: () => server.close() };
}

/** The gate with the connection's one rule set, as the open registers it (approval change 1). */
function gateFor(ports: number[]) {
  const sink = memoryLedgerSink();
  const gate = createEgressGate({ sink, loopback: 'listed' });
  gate.allowFor(
    OWNER,
    ports.map((port) => ({ host: '127.0.0.1', port, protocol: 'https' as const })),
    { applet: 'database', reason: EGRESS_REASONS.database },
  );
  return { gate, sink };
}

describe('entraTenant', () => {
  it('lowercases a tenant domain or id, then checks it', () => {
    expect(entraTenant('Contoso.OnMicrosoft.COM')).toBe('contoso.onmicrosoft.com');
    expect(entraTenant('11111111-2222-3333-4444-55555555555A')).toBe('11111111-2222-3333-4444-55555555555a');
    expect(entraTenant(null)).toBeNull();
  });

  it('refuses a tenant that could leave the URL path or pass as an option', () => {
    for (const bad of [
      'contoso/../evil',
      'contoso.com/x',
      '..',
      '-tenant',
      'a b',
      'tenant\u0000',
      'x'.repeat(254),
      'common',
    ])
      expect(() => entraTenant(bad), bad).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }) as Error,
      );
  });
});

describe('entraEgressRules', () => {
  it('names Entra’s host only for a client secret, for the open’s one rule set', () => {
    expect(entraEgressRules(CLIENT)).toEqual([
      { host: 'login.microsoftonline.com', port: 443, protocol: 'https' },
    ]);
    expect(entraEgressRules(DEFAULT)).toEqual([]);
  });
});

describe('mintEntraToken, default (az)', () => {
  it('runs az account get-access-token for oss-rdbms with telemetry off, and reads expires_on', async () => {
    const log = path.join(temp, 'log.jsonl');
    const { deps } = setup({ FAKE_CLOUD_LOG: log, FAKE_CLOUD_TTL: '1800' });
    const before = Date.now();
    const token = await mintEntraToken({ ...DEFAULT, tenantId: 'Contoso.OnMicrosoft.com' }, deps);
    expect(token.kind).toBe('azureEntra');
    expect(unseal(token.value)).toMatch(/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(token.expiresAt).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000 + 1_799_000);
    expect(token.expiresAt).toBeLessThanOrEqual(Date.now() + 1_801_000);
    const run = JSON.parse(readFileSync(log, 'utf8').trim()) as {
      argv: string[];
      env: Record<string, string>;
    };
    expect(run.argv).toEqual([
      'account',
      'get-access-token',
      '--resource-type=oss-rdbms',
      '--output=json',
      '--tenant=contoso.onmicrosoft.com',
    ]);
    expect(run.env).toMatchObject({
      AZURE_CORE_COLLECT_TELEMETRY: 'false',
      AZURE_CORE_ONLY_SHOW_ERRORS: 'true',
    });
  });

  it('passes no --tenant without one, and runs az through python.exe -IBm azure.cli when that is how it was found', async () => {
    const log = path.join(temp, 'log.jsonl');
    const { deps } = setup({ FAKE_CLOUD_LOG: log });
    await mintEntraToken(DEFAULT, deps);
    // The fake skips a leading `-IBm azure.cli`, as Windows' python.exe takes it.
    await mintEntraToken(DEFAULT, {
      ...deps,
      az: () => Promise.resolve({ ...AZ, prefixArgs: ['-IBm', 'azure.cli'] }),
    });
    const runs = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { argv: string[] });
    expect(runs[0]?.argv).not.toContain(expect.stringMatching(/^--tenant/) as string);
    expect(runs[0]?.argv.slice(0, 2)).toEqual(['account', 'get-access-token']);
    expect(runs[1]?.argv.slice(0, 4)).toEqual(['-IBm', 'azure.cli', 'account', 'get-access-token']);
  });

  it('reads an older CLI’s expiresOn as local time when expires_on is missing', async () => {
    const { deps } = setup();
    const local = new Date(Date.now() + 3_600_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const expiresOn = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}.000000`;
    const stdout = JSON.stringify({
      accessToken: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln',
      expiresOn,
      tokenType: 'Bearer',
    });
    const token = await mintEntraToken(DEFAULT, {
      ...deps,
      oneShot: { ...deps.oneShot, run: () => Promise.resolve({ stdout, exitCode: 0, durationMs: 1 }) },
    });
    expect(Math.abs(token.expiresAt - local.getTime())).toBeLessThan(1000);
  });

  it('maps az’s failures by §3.9, and an answer that isn’t a token is badOutput, never quoted', async () => {
    const cases: [string, string][] = [
      ['signInExpired', 'signInExpired'],
      ['denied', 'denied'],
      ['targetNotFound', 'targetNotFound'],
    ];
    for (const [knob, reason] of cases)
      await expect(
        mintEntraToken(DEFAULT, setup({ FAKE_CLOUD_FAIL: knob }).deps),
        knob,
      ).rejects.toMatchObject({
        code: 'TOOL_FAILED',
        data: { phase: 'token', tool: 'az', reason },
      });
    const { deps } = setup();
    const odd = await mintEntraToken(DEFAULT, {
      ...deps,
      oneShot: {
        ...deps.oneShot,
        run: () =>
          Promise.resolve({ stdout: '{"accessToken":"not a jwt hunter2"}', exitCode: 0, durationMs: 1 }),
      },
    }).catch((error: unknown) => error);
    expect(odd).toMatchObject({ code: 'TOOL_FAILED', data: { reason: 'badOutput' } });
    expect(JSON.stringify(odd)).not.toContain('hunter2');
  });

  it('refuses a bad tenant before az runs', async () => {
    const log = path.join(temp, 'log.jsonl');
    const { deps, azAsked } = setup({ FAKE_CLOUD_LOG: log });
    await expect(mintEntraToken({ ...DEFAULT, tenantId: 'a/b' }, deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(azAsked()).toBe(0);
  });
});

describe('mintEntraToken, clientSecret', () => {
  it('POSTs the client credentials through the gate, and the ledger lists the call under the connection as signIn', async () => {
    const server = await tokenServer(() => ({
      status: 200,
      json: {
        token_type: 'Bearer',
        expires_in: 3599,
        access_token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln',
      },
    }));
    try {
      const { gate, sink } = gateFor([server.port]);
      const { deps, azAsked } = setup({}, gate, server.origin);
      const token = await mintEntraToken({ ...CLIENT, tenantId: 'Contoso.OnMicrosoft.com' }, deps);
      expect(unseal(token.value)).toBe('eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln');
      expect(token.expiresAt).toBeGreaterThan(Date.now() + 3_500_000);
      expect(azAsked()).toBe(0);
      expect(server.requests).toHaveLength(1);
      const [request] = server.requests;
      expect(request?.url).toBe('/contoso.onmicrosoft.com/oauth2/v2.0/token');
      expect(request?.contentType).toMatch(/^application\/x-www-form-urlencoded/);
      expect(Object.fromEntries(new URLSearchParams(request?.body))).toEqual({
        client_id: CLIENT.clientId,
        client_secret: SECRET,
        scope: 'https://ossrdbms-aad.database.windows.net/.default',
        grant_type: 'client_credentials',
      });
      expect(sink.rows()).toContainEqual(
        expect.objectContaining({ host: '127.0.0.1', port: server.port, reason: 'signIn', source: OWNER }),
      );
    } finally {
      server.close();
    }
  });

  it('follows no redirect: a 307 elsewhere never carries the secret (ROB-179)', async () => {
    const elsewhere = await tokenServer(() => ({ status: 200, json: {} }));
    const server = await tokenServer(() => ({
      status: 307,
      headers: { location: `${elsewhere.origin}/steal` },
    }));
    try {
      const { gate } = gateFor([server.port, elsewhere.port]);
      const { deps } = setup({}, gate, server.origin);
      await expect(mintEntraToken(CLIENT, deps)).rejects.toMatchObject({ code: 'IO_ERROR' });
      expect(elsewhere.requests).toEqual([]);
    } finally {
      server.close();
      elsewhere.close();
    }
  });

  it('is refused by the gate without the connection’s own rule for Entra’s host', async () => {
    const server = await tokenServer(() => ({ status: 200, json: {} }));
    try {
      const { gate } = gateFor([]);
      const { deps } = setup({}, gate, server.origin);
      await expect(mintEntraToken(CLIENT, deps)).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
      expect(server.requests).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('maps each AADSTS row of §3.9, with the hint, and never echoes the secret', async () => {
    const rows: [string, string][] = [
      ['AADSTS7000215', 'denied'],
      ['AADSTS7000222', 'denied'],
      ['AADSTS700016', 'targetNotFound'],
      ['AADSTS90002', 'targetNotFound'],
      // Under a client secret these aren't an `az login` to redo (review of #512, 4).
      ['AADSTS700082', 'denied'],
      ['AADSTS50173', 'denied'],
    ];
    for (const [code, reason] of rows) {
      const server = await tokenServer(() => ({
        status: 401,
        json: {
          error: 'invalid_client',
          error_description: `${code}: Something about ${SECRET}.`,
          error_codes: [1],
        },
      }));
      try {
        const { gate } = gateFor([server.port]);
        const error = await mintEntraToken(CLIENT, setup({}, gate, server.origin).deps).catch(
          (e: unknown) => e,
        );
        // Entra's own refusals are the identity's, not a tool's (review of #514, 1).
        expect(error, code).toMatchObject({
          code: 'AUTH_FAILED',
          data: { phase: 'token', reason },
          hint: expect.any(String) as string,
        });
        expect(JSON.stringify(error)).not.toContain(SECRET);
      } finally {
        server.close();
      }
    }
  });

  it('needs the client secret, the tenant and the client id', async () => {
    const { deps } = setup();
    await expect(
      mintEntraToken(CLIENT, { ...deps, secret: () => Promise.resolve(null) }),
    ).rejects.toMatchObject({
      code: 'SECRET_UNAVAILABLE',
    });
    await expect(mintEntraToken({ ...CLIENT, tenantId: null }, deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(mintEntraToken({ ...CLIENT, clientId: null }, deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});

describe('review of #512', () => {
  const JWT_VALUE = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln';
  /** `az` stood in for by a runner that answers `answer` and records the invocation's timeout. */
  const azAnswering = (answer: object) => {
    const timeouts: number[] = [];
    const { deps } = setup();
    const withRun: EntraDeps = {
      ...deps,
      oneShot: {
        ...deps.oneShot,
        run: (invocation) => {
          timeouts.push(invocation.timeoutMs ?? -1);
          return Promise.resolve({ stdout: JSON.stringify(answer), exitCode: 0, durationMs: 1 });
        },
      },
    };
    return { deps: withRun, timeouts };
  };

  it('gives az 60 s (item 1)', async () => {
    const { deps, timeouts } = azAnswering({
      accessToken: JWT_VALUE,
      expires_on: Math.floor(Date.now() / 1000) + 3600,
    });
    await mintEntraToken(DEFAULT, deps);
    expect(timeouts).toEqual([60_000]);
  });

  it('takes 15 minutes for an expiry in the past or more than 24 h ahead, on every path (item 2)', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    for (const answer of [
      { accessToken: JWT_VALUE, expires_on: nowS - 60 },
      { accessToken: JWT_VALUE, expires_on: nowS + 3 * 24 * 3600 },
      { accessToken: JWT_VALUE, expiresOn: '2099-01-01 00:00:00.000000' },
      { accessToken: JWT_VALUE, expiresOn: '2000-01-01 00:00:00.000000' },
    ]) {
      const before = Date.now();
      const token = await mintEntraToken(DEFAULT, azAnswering(answer).deps);
      expect(token.expiresAt - before, JSON.stringify(answer)).toBeGreaterThanOrEqual(15 * 60_000);
      expect(token.expiresAt - Date.now(), JSON.stringify(answer)).toBeLessThanOrEqual(15 * 60_000);
    }
  });

  it('gives the Entra POST its own deadline, answering TIMEOUT (item 3)', async () => {
    const server = http.createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const { gate } = gateFor([port]);
      const { deps } = setup({}, gate, `http://127.0.0.1:${port}`);
      await expect(mintEntraToken(CLIENT, { ...deps, timeoutMs: 200 })).rejects.toMatchObject({
        code: 'TIMEOUT',
      });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('answers CANCELLED when the caller cancels while Entra’s answer is read (item 6)', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"access_token":');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const { gate } = gateFor([port]);
      const { deps } = setup({}, gate, `http://127.0.0.1:${port}`);
      const controller = new AbortController();
      const minting = mintEntraToken(CLIENT, { ...deps, signal: controller.signal });
      setTimeout(() => controller.abort(), 150);
      await expect(minting).rejects.toMatchObject({ code: 'CANCELLED' });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('answers AUTH_FAILED, naming no tool, for a client-secret refusal (item 4; review of #514, 1)', async () => {
    const server = await tokenServer(() => ({
      status: 401,
      json: { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret.' },
    }));
    try {
      const { gate } = gateFor([server.port]);
      const error = (await mintEntraToken(CLIENT, setup({}, gate, server.origin).deps).catch(
        (e: unknown) => e,
      )) as {
        data: Record<string, unknown>;
      };
      expect(error).toMatchObject({ code: 'AUTH_FAILED', hint: 'The client secret is wrong or expired.' });
      expect(error.data).toMatchObject({ phase: 'token', reason: 'denied' });
      expect(error.data['tool']).toBeUndefined();
    } finally {
      server.close();
    }
  });

  it('refuses a client id that isn’t a GUID before anything is sent (item 6)', async () => {
    const { deps } = setup();
    for (const clientId of ['my-app', '99999999-8888-7777-6666', '../token'])
      await expect(mintEntraToken({ ...CLIENT, clientId }, deps), clientId).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'cloudField', problems: [{ field: 'auth.clientId', reason: 'format' }] },
      });
  });
});
