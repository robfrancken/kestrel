import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { EgressSource, LedgerEntry } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { createMainClient, createMainServer, createMemoryPair } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pathGrantsOf } from '#core/files';
import { createRuntime } from '#core/runtime';
import { collectHandlers, loadHandlerModules, type HandlerContext } from '#core/server/handlers';
import { createDriverRegistry } from '#core/server/drivers';
import type { CoreServices } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
import { connectionConfig, fakeSsh, recordingEvents, recordingLogger, windowA } from '../runtime/fakes';

// egress.ledger and egress.export (suite principles §3.4): the core's rows named after their owners and allowed while
// the owner's configuration still needs the host, merged with the main process's rows; the export holds host and
// port only, never a user or password.

const HANDLERS = collectHandlers(loadHandlerModules());
const call = <T>(
  method: 'egress.ledger' | 'egress.export',
  params: unknown,
  ctx: HandlerContext,
): Promise<T> =>
  (HANDLERS.get(method)?.handler as (p: unknown, c: HandlerContext) => Promise<T>)(params, ctx);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'suite-egress-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const updateRow: LedgerEntry = {
  host: 'github.com',
  port: 443,
  protocol: 'https',
  applet: 'shell',
  reason: 'update',
  source: { kind: 'update' },
  sourceName: null,
  firstSeen: '2026-10-14T09:00:00.000Z',
  lastUsed: '2026-10-14T09:00:00.000Z',
  count: 1,
  blocked: 0,
  allowed: true,
};

function setup(main: 'answers' | 'unsupported' | 'hangs' = 'answers') {
  const store = createMemoryStore();
  // Not hex, so a random id in the export can't spell it by chance (an 'ada' once matched a server's UUID).
  store.connections.save(connectionConfig({ id: 'conn-1', name: 'shop-prod', user: 'lovelace' }));
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:hunter2', backend: 'keychain' });
  const server = store.servers.insert({
    name: 'web-1',
    host: 'web-1.example.com',
    port: 22,
    user: 'deploy',
    auth: 'agent',
    keyPath: null,
    jumpHosts: [],
    environment: 'production',
    color: null,
    secretPolicy: 'store',
  });
  const use = (
    host: string,
    source: EgressSource,
    extra: { port?: number; protocol?: LedgerEntry['protocol']; applet?: string; blocked?: boolean } = {},
  ) =>
    store.egressLedger.record({
      host,
      port: extra.port ?? 5432,
      protocol: extra.protocol ?? 'tcp',
      purpose: { applet: extra.applet ?? 'database', reason: 'database', source },
      at: '2026-10-14T10:00:00.000Z',
      outcome: extra.blocked ? 'blocked' : 'connected',
    });
  use('db.internal', { kind: 'connection', id: 'conn-1' });
  use('replica.internal', { kind: 'connection', id: 'conn-1' }, { blocked: true });
  use('gone.internal', { kind: 'connection', id: 'deleted' });
  use('web-1.example.com', { kind: 'server', id: server.id }, { port: 22, protocol: 'ssh', applet: 'shell' });

  const [mainSide, coreSide] = createMemoryPair();
  createMainServer({
    handlers:
      main === 'answers'
        ? { 'main.egress.ledger': () => [updateRow] }
        : main === 'hangs'
          ? { 'main.egress.ledger': () => new Promise<never>(() => undefined) }
          : {},
  }).connect(coreSide);
  const deps = {
    store,
    main: createMainClient(mainSide),
    drivers: createDriverRegistry([createFakeDriver().descriptor]),
    events: recordingEvents(),
    logger: recordingLogger(),
    paths: {
      dataDir: path.join(dir, 'data'),
      tempDir: path.join(dir, 'tmp'),
      logsDir: path.join(dir, 'logs'),
    },
  };
  const services = { ...deps, ...createRuntime(deps, { ssh: fakeSsh() }) } as unknown as CoreServices;
  const ctx: HandlerContext = { services, origin: windowA, signal: new AbortController().signal };
  return { store, ctx };
}

/** A path the user chose in the save dialog (ROB-99). */
async function chosen(ctx: HandlerContext, file: string): Promise<string> {
  await pathGrantsOf(ctx.services).grant('write', [file]);
  return file;
}

const summary = (rows: LedgerEntry[]) => rows.map((row) => [row.host, row.sourceName, row.allowed]);

describe('egress.ledger', () => {
  it('names each row after its owner, allows what the owner still needs, and adds the main process’s rows', async () => {
    const { ctx } = setup();
    expect(summary(await call('egress.ledger', {}, ctx))).toEqual([
      ['db.internal', 'shop-prod', true],
      ['gone.internal', null, false],
      // Refused: not a host shop-prod is configured for.
      ['replica.internal', 'shop-prod', false],
      ['web-1.example.com', 'web-1', true],
      ['github.com', null, true],
    ]);
  });

  it('stops allowing a connection’s old host once the connection points elsewhere', async () => {
    const { ctx, store } = setup();
    store.connections.save(connectionConfig({ id: 'conn-1', name: 'shop-prod', host: 'new.internal' }));
    const rows = await call<LedgerEntry[]>('egress.ledger', {}, ctx);
    expect(rows.find((row) => row.host === 'db.internal')).toMatchObject({
      allowed: false,
      sourceName: 'shop-prod',
    });
  });

  it('names a code-host sign-in and allows its hosts while it exists (review design §3.12)', async () => {
    const { store, ctx } = setup();
    store.accounts.put({
      id: 'acct-1',
      kind: 'github',
      host: 'github.com',
      login: 'ana',
      name: null,
      auth: 'app',
      clientId: 'Iv1.x',
      accessExpiresAt: null,
      refreshExpiresAt: null,
      state: 'ok',
      createdAt: '2026-10-14T10:00:00.000Z',
    });
    const signIn = (host: string, id: string) =>
      store.egressLedger.record({
        host,
        port: 443,
        protocol: 'https',
        purpose: { applet: 'core', reason: 'api', source: { kind: 'account', id } },
        at: '2026-10-14T10:00:00.000Z',
        outcome: 'connected',
      });
    signIn('api.github.com', 'acct-1');
    signIn('github.example.org', 'acct-gone');
    const rows = summary(await call<LedgerEntry[]>('egress.ledger', {}, ctx));
    expect(rows).toContainEqual(['api.github.com', 'GitHub (ana)', true]);
    expect(rows).toContainEqual(['github.example.org', null, false]);
  });

  it('names a GitLab sign-in GitLab, with its host when it isn’t gitlab.com (review Phase 3 plan §3.3.1)', async () => {
    const { store, ctx } = setup();
    for (const [id, host] of [
      ['acct-gl', 'gitlab.com'],
      ['acct-own', 'gitlab.acme.dev'],
    ] as const) {
      store.accounts.put({
        id,
        kind: 'gitlab',
        host,
        login: 'ana',
        name: null,
        auth: 'token',
        clientId: null,
        accessExpiresAt: null,
        refreshExpiresAt: null,
        state: 'ok',
        createdAt: '2026-10-14T10:00:00.000Z',
      });
      store.egressLedger.record({
        host,
        port: 443,
        protocol: 'https',
        purpose: { applet: 'core', reason: 'api', source: { kind: 'account', id } },
        at: '2026-10-14T10:00:00.000Z',
        outcome: 'connected',
      });
    }
    const rows = summary(await call<LedgerEntry[]>('egress.ledger', {}, ctx));
    expect(rows).toContainEqual(['gitlab.com', 'GitLab (ana)', true]);
    expect(rows).toContainEqual(['gitlab.acme.dev', 'GitLab gitlab.acme.dev (ana)', true]);
  });

  it('names a site’s git fetch after the site, never allowed afterwards (local sites design §4.8)', async () => {
    const { store, ctx } = setup();
    const site = store.sites.insert({
      name: 'feature-x',
      slug: 'feature-x-shop',
      rootPath: '/Users/me/Code/shop.worktrees/feature-x',
      projectId: null,
      environmentKey: null,
      phpSetting: '',
      processes: {},
      branch: null,
    });
    const fetched = (id: string) =>
      store.egressLedger.record({
        host: `${id}.example.com`,
        port: 443,
        protocol: 'https',
        purpose: { applet: 'sites', reason: 'git', source: { kind: 'site', id } },
        at: '2026-10-21T10:00:00.000Z',
        outcome: 'connected',
      });
    fetched(site.id);
    fetched('site-gone');
    const rows = summary(await call<LedgerEntry[]>('egress.ledger', {}, ctx));
    expect(rows).toContainEqual([`${site.id}.example.com`, 'feature-x', false]);
    expect(rows).toContainEqual(['site-gone.example.com', null, false]);
  });

  it('lists only the core’s rows when main has none to give', async () => {
    const { ctx } = setup('unsupported');
    expect((await call<LedgerEntry[]>('egress.ledger', {}, ctx)).map((row) => row.host)).toEqual([
      'db.internal',
      'gone.internal',
      'replica.internal',
      'web-1.example.com',
    ]);
  });

  it('does not wait long for a main process that does not answer', async () => {
    const { ctx } = setup('hangs');
    const started = performance.now();
    expect(await call('egress.ledger', {}, ctx)).toHaveLength(4);
    expect(performance.now() - started).toBeLessThan(4_000);
  }, 10_000);
});

describe('egress.export', () => {
  it('writes the ledger as JSON with the app version, and reports the count', async () => {
    const { ctx } = setup();
    const filePath = await chosen(ctx, path.join(dir, 'ledger.json'));
    expect(await call('egress.export', { filePath }, ctx)).toEqual({ count: 5 });
    const written = JSON.parse(readFileSync(filePath, 'utf8')) as {
      exportedAt: string;
      appVersion: string;
      entries: LedgerEntry[];
    };
    expect(written.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(typeof written.appVersion).toBe('string');
    expect(written.entries).toEqual(await call('egress.ledger', {}, ctx));
  });

  it('holds no user name, password or other connection field', async () => {
    const { ctx } = setup();
    const filePath = await chosen(ctx, path.join(dir, 'ledger.json'));
    await call('egress.export', { filePath }, ctx);
    const text = readFileSync(filePath, 'utf8');
    for (const secret of ['lovelace', 'hunter2', 'password', '"user"', 'enc:'])
      expect(text).not.toContain(secret);
  });

  it('reports a folder it cannot write to as IO_ERROR', async () => {
    const { ctx } = setup();
    await expect(
      call('egress.export', { filePath: await chosen(ctx, path.join(dir, 'missing', 'ledger.json')) }, ctx),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
  });

  it('refuses a path the user never chose in the save dialog, and writes nothing', async () => {
    const { ctx } = setup();
    const filePath = path.join(dir, 'ledger.json');
    await pathGrantsOf(ctx.services).grant('read', [filePath]);
    await expect(call('egress.export', { filePath }, ctx)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    expect(existsSync(filePath)).toBe(false);
  });
});
