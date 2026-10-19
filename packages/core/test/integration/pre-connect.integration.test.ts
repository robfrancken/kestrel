import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CellValue, PreConnectCommand } from '@suite/contracts';
import { mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { createConnectionManager } from '#core/runtime/connection-manager';
import { runtimeInternals } from '#core/runtime/internals';
import type { RuntimeSession } from '#core/runtime/managed-session';
import { RERUN_GUARD_MS } from '#core/runtime/pre-connect';
import { createPromptManager } from '#core/runtime/prompts';
import { createSafetyGate } from '#core/runtime/safety';
import { createSecretBroker } from '#core/runtime/secrets';
import { defaultSshApi } from '#core/runtime/ssh-api';
import { createDriverRegistry } from '#core/server/drivers';
import { fakeMain, recordingEvents, recordingLogger, savedGrants, windowA } from '../runtime/fakes';
import { server, serverConnection, superuserPassword, type Server } from './live';

// The pre-connect command against real servers (database 1.x §7.6 "Integration", CONN-12): a real `node` script,
// approved once through main's confirmation (the fake main answers Run), prints the password of a role made for the
// test, and the connection signs in with it and no stored password. A wrong password fails with AUTH_FAILED after one
// run; a later session's AUTH_FAILED runs it once more, but not within 30 s of the last run (the clock is the
// manager's `preConnect.now` seam). The output never reaches an event or a log line.

/** The command: prints the file named by its first argument, and adds a line to the second for each run. */
const SCRIPT = `import { appendFileSync, readFileSync } from 'node:fs';
const [output, runs] = process.argv.slice(2);
appendFileSync(runs, 'run\\n');
process.stdout.write(readFileSync(output, 'utf8'));
`;

const opts = (rows: CellValue[][] = []) => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: (batch: CellValue[][]) => {
    rows.push(...batch);
    return Promise.resolve();
  },
});

async function scalar(session: RuntimeSession, sql: string): Promise<CellValue> {
  const rows: CellValue[][] = [];
  await session.execute(sql, opts(rows));
  return rows[0]?.[0] ?? null;
}

const secret = (): string => `pc-${randomUUID()}`;

/** SQL for a login role with a password, per engine (role names are safe identifiers, passwords UUID-based). */
const ROLES = {
  postgres: {
    create: (role: string, password: string) => `CREATE ROLE ${role} LOGIN PASSWORD '${password}'`,
    rotate: (role: string, password: string) => `ALTER ROLE ${role} PASSWORD '${password}'`,
    drop: (role: string) => `DROP ROLE IF EXISTS ${role}`,
    whoAmI: 'SELECT current_user',
    signedInAs: (role: string) => role,
  },
  mysql: {
    create: (role: string, password: string) => `CREATE USER '${role}'@'%' IDENTIFIED BY '${password}'`,
    rotate: (role: string, password: string) => `ALTER USER '${role}'@'%' IDENTIFIED BY '${password}'`,
    drop: (role: string) => `DROP USER IF EXISTS '${role}'@'%'`,
    whoAmI: 'SELECT CURRENT_USER()',
    signedInAs: (role: string) => `${role}@%`,
  },
} as const;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * A role on `target` with `password`, made and later dropped through a superuser connection in a runtime of its own,
 * so its statements (passwords included) never reach the events the tests scan.
 */
async function liveRole(target: Server, password: string) {
  const sql = ROLES[target.engine as keyof typeof ROLES];
  const role = `suite_pc_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const root = mkdtempSync(path.join(tmpdir(), 'suite-core-preconnect-admin-'));
  const store = createMemoryStore();
  store.connections.save(serverConnection(target, { id: 'admin', name: 'admin' }));
  store.secrets.set('admin', 'dbPassword', {
    ciphertext: `enc:${superuserPassword(target)}`,
    backend: 'test',
  });
  const runtime = createRuntime({
    store,
    main: fakeMain().main,
    drivers: createDriverRegistry([postgresDescriptor, mysqlDescriptor]),
    events: recordingEvents(),
    logger: silentLogger,
    paths: { dataDir: root, tempDir: path.join(root, 'tmp'), logsDir: path.join(root, 'logs') },
  });
  await runtime.connections.open('admin', windowA);
  const admin = await runtimeInternals(runtime).connections.session('admin', 'tab:admin');
  await admin.execute(sql.create(role, password), opts());
  cleanups.push(async () => {
    await admin.execute(sql.drop(role), opts()).catch(() => undefined);
    await runtime.connections.close('admin', windowA).catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  });
  return {
    role,
    whoAmI: sql.whoAmI,
    signedInAs: sql.signedInAs(role),
    rotate: (next: string) => admin.execute(sql.rotate(role, next), opts()),
  };
}

/**
 * A connection manager over the real drivers whose connection `pc` reaches `target` as `user` with no stored
 * password; its pre-connect command prints the file `output()` writes, with `mode`.
 */
function setup(target: Server, user: string, mode: PreConnectCommand['output']) {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-core-preconnect-'));
  const script = path.join(dir, 'print-output.mjs');
  const outputFile = path.join(dir, 'output.txt');
  const runsFile = path.join(dir, 'runs.txt');
  writeFileSync(script, SCRIPT);
  const store = createMemoryStore();
  const command: PreConnectCommand = {
    command: process.execPath,
    args: [script, outputFile, runsFile],
    env: {},
    cwd: null,
    output: mode,
    timeoutSeconds: 30,
  };
  store.connections.save(serverConnection(target, { id: 'pc', name: 'pc', user, preConnect: command }));
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const drivers = createDriverRegistry([postgresDescriptor, mysqlDescriptor]);
  const fake = fakeMain();
  let offset = 0;
  const manager = createConnectionManager({
    store,
    secrets: createSecretBroker({ store, main: fake.main, prompts, logger, drivers }),
    drivers,
    events,
    logger,
    prompts,
    ssh: defaultSshApi,
    egress: createEgressGate({ sink: memoryLedgerSink() }),
    applicationName: 'suite-integration',
    main: fake.main,
    safety: createSafetyGate({ store }),
    savedGrants: savedGrants(store),
    preConnect: { now: () => Date.now() + offset },
  });
  cleanups.push(async () => {
    await manager.close('pc', windowA).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    manager,
    store,
    command,
    confirmations: fake.confirmations,
    /** What the command prints on its next run. */
    output: (text: string) => writeFileSync(outputFile, text),
    runs: (): number =>
      existsSync(runsFile) ? readFileSync(runsFile, 'utf8').split('\n').filter(Boolean).length : 0,
    advance: (ms: number) => {
      offset += ms;
    },
    /** Fails when any value appears in an event or a log line; there must be some of both. */
    expectNothingLeaked: (values: string[]) => {
      expect(events.sent.length).toBeGreaterThan(0);
      expect(logger.lines.length).toBeGreaterThan(0);
      const recorded = `${JSON.stringify(events.sent)}\n${logger.lines.join('\n')}`;
      for (const value of values) expect(recorded).not.toContain(value);
    },
  };
}

describe.each(['pg18', 'mysql84'])('the pre-connect command on %s (CONN-12)', (service) => {
  const target = server(service);

  it('prints the password the connection signs in with, approved once for every opening', async () => {
    const password = secret();
    const role = await liveRole(target, password);
    const env = setup(target, role.role, 'password');
    env.output(`${password}\n`);

    await env.manager.open('pc', windowA);
    const tab = await env.manager.session('pc', 'tab:t1');
    expect(await scalar(tab, role.whoAmI)).toBe(role.signedInAs);
    expect(env.runs()).toBe(1);
    expect(env.confirmations).toHaveLength(1);
    expect(env.confirmations[0]).toMatchObject({ connectionName: 'pc', args: env.command.args });
    // The stored password was never needed, so never asked for or kept.
    expect(env.store.secrets.get('pc', 'dbPassword')).toBeNull();

    // Each opening runs the command again; the approval stays, so nothing asks.
    await env.manager.close('pc', windowA);
    await env.manager.open('pc', windowA);
    const again = await env.manager.session('pc', 'tab:t1');
    expect(await scalar(again, role.whoAmI)).toBe(role.signedInAs);
    expect(env.runs()).toBe(2);
    expect(env.confirmations).toHaveLength(1);
    env.expectNothingLeaked([password]);
  });

  it('fails an opening whose command prints a wrong password with AUTH_FAILED, after one run', async () => {
    const role = await liveRole(target, secret());
    const env = setup(target, role.role, 'password');
    const wrong = secret();
    env.output(`${wrong}\n`);

    // The opening's own run finished under 30 s ago, so its AUTH_FAILED doesn't run the command again.
    const failure: unknown = await env.manager.open('pc', windowA).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'AUTH_FAILED' });
    expect(JSON.stringify(failure)).not.toContain(wrong);
    expect(String((failure as Error).message)).not.toContain(wrong);
    expect(env.runs()).toBe(1);
    expect(env.confirmations).toHaveLength(1);
    env.expectNothingLeaked([wrong]);
  });

  it("re-runs the command once when a later session's sign-in fails, not within 30 s of the last run", async () => {
    const first = secret();
    const role = await liveRole(target, first);
    const env = setup(target, role.role, 'password');
    env.output(`${first}\n`);
    await env.manager.open('pc', windowA);
    expect(env.runs()).toBe(1);

    // The password rotates, as an expiring token would; the command now prints the new one.
    const second = secret();
    await role.rotate(second);
    env.output(`${second}\n`);

    // Under 30 s after the last run: the new session's AUTH_FAILED stands, and the command doesn't run.
    await expect(env.manager.session('pc', 'tab:t1')).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    expect(env.runs()).toBe(1);

    // Past 30 s: one more run, and the session signs in with what it printed.
    env.advance(RERUN_GUARD_MS + 1_000);
    const tab = await env.manager.session('pc', 'tab:t2');
    expect(await scalar(tab, role.whoAmI)).toBe(role.signedInAs);
    expect(env.runs()).toBe(2);
    // Open sessions keep working (the database checks the password at sign-in only).
    const meta = await env.manager.session('pc', 'meta');
    expect(await scalar(meta, role.whoAmI)).toBe(role.signedInAs);
    // The same invocation: approved once.
    expect(env.confirmations).toHaveLength(1);
    env.expectNothingLeaked([first, second]);
  });

  it("signs in as the user the command's credentials name, for this connection life only", async () => {
    const password = secret();
    const role = await liveRole(target, password);
    const env = setup(target, 'configured_nobody', 'credentials');
    const printed = JSON.stringify({ user: role.role, password });
    env.output(printed);

    await env.manager.open('pc', windowA);
    const tab = await env.manager.session('pc', 'tab:t1');
    expect(await scalar(tab, role.whoAmI)).toBe(role.signedInAs);
    expect(env.runs()).toBe(1);
    // Never saved: the connection keeps its configured user.
    expect(env.store.connections.get('pc')?.user).toBe('configured_nobody');
    env.expectNothingLeaked([password, printed, role.role]);
  });
});
