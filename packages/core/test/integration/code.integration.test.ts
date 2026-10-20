import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  CodeRunEvent,
  CodeRunLevel,
  CodeRunOutcome,
  CodeWrite,
  PromptRequest,
  ServerDraft,
} from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCodeRuns } from '#core/applets/code/runs';
import { dockerRunner } from '#core/applets/code/runners/docker';
import { localRunner } from '#core/applets/code/runners/local';
import { createServerRunner } from '#core/applets/code/runners/server';
import { shellQuote } from '#core/applets/code/runners/types';
import type { RunPlan } from '#core/applets/code/targets';
import { savedGrantsOf } from '#core/files';
import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices, OriginPort } from '#core/services';
import { putProjectFile } from '../code/projects';
import { useCore, type TestCore, type Window } from '../code/core';
import { credential, liveDatabase, server, type Engine } from './live';

// Code runs against the test environment's php-app container (run-code design §7): the server target over SSH,
// directly and through bastion-a, and the docker target through `docker compose exec`; cancel and timeout leave no
// php behind on either. Query-lens design §3.6 and §5.12: query facts, Read-only, the Dry run guards and Apply against
// Postgres, MySQL and MariaDB, through connections the scratchpads define at run time.

const GENERATED_DIR = process.env['SUITE_TEST_ENV_HOME']?.trim() || path.join(homedir(), '.suite-test-env');
const ENV_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../test/env');
const KEY = path.join(GENERATED_DIR, 'ssh', 'id_ed25519');
const APP = '/var/www/app';
const SSH_USER = credential('SUITE_SSH_USER');

const start = useCore();

const phpApp = (extra: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'php-app',
  host: '127.0.0.1',
  port: 22023,
  user: SSH_USER,
  auth: 'key',
  keyPath: KEY,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'ask',
  ...extra,
});

const viaBastion = phpApp({
  name: 'php-app via bastion-a',
  host: 'php-app',
  port: 22,
  jumpHosts: [{ alias: null, host: '127.0.0.1', port: 22022, user: SSH_USER, auth: 'key', keyFile: KEY }],
});

/** Saves host keys and confirms protected runs, as a person would (typing the name when asked). */
function answerPrompts(window: Window): void {
  window.client.on('prompt.request', (request: PromptRequest) => {
    const response =
      request.kind === 'hostKey'
        ? ({ kind: 'hostKey', decision: 'acceptAndSave' } as const)
        : request.kind === 'confirm'
          ? ({ kind: 'confirm', confirmed: true, typedText: request.typed?.expected ?? '' } as const)
          : null;
    if (response) void window.client.prompts.respond({ promptId: request.promptId, response });
  });
}

/** A core with a Project whose production environment runs on `phpServer`, in `path`. */
async function serverProject(
  phpServer: ServerDraft,
  path = APP,
): Promise<TestCore & Window & { projectId: string; serverId: string }> {
  const t = start();
  answerPrompts(t);
  const root = t.folder();
  putProjectFile(root, { code: { environments: { production: { target: 'server', path } } } });
  const { id: projectId } = await t.client.projects.create({ rootPath: root });
  // The key the user chose in the Server form's file picker, which main grants to the core as `key` (ROB-121).
  await savedGrantsOf(t.core.services).grant('key', [KEY]);
  const { id: serverId } = t.store.servers.insert(phpServer);
  await t.client.projects.link({
    projectId,
    environmentKey: 'production',
    applet: 'shared',
    kind: 'server',
    targetId: serverId,
  });
  return { ...t, projectId, serverId };
}

/** Runs `code` on production, Read-only unless asked (a direct Write there needs a dry run first). */
async function runOn(
  t: TestCore & Window & { projectId: string },
  code: string,
  opts: { level?: CodeRunLevel; cancelAfterStart?: boolean } = {},
): Promise<{ runId: string; events: CodeRunEvent[]; outcome: CodeRunOutcome }> {
  return finishOf(
    t,
    await t.client.code.run({
      code,
      projectId: t.projectId,
      environmentKey: 'production',
      level: opts.level ?? 'readOnly',
    }),
    opts.cancelAfterStart ?? false,
  );
}

/** Waits for the run to finish (cancelling it once it started, if asked). */
async function finishOf(
  t: TestCore & Window,
  { runId }: { runId: string },
  cancelAfterStart = false,
): Promise<{ runId: string; events: CodeRunEvent[]; outcome: CodeRunOutcome }> {
  const done = () => t.of('code.run.finished').some((f) => f.runId === runId);
  const mine = () =>
    t
      .of('code.run.event')
      .filter((e) => e.runId === runId)
      .map((e) => e.event);
  if (cancelAfterStart) {
    await vi.waitFor(
      () => expect(mine().some((e) => e.type === 'status' && e.code === 'started')).toBe(true),
      {
        timeout: 20_000,
      },
    );
    const cancelled = Date.now();
    await t.client.code.cancel({ runId });
    await vi.waitFor(() => expect(done()).toBe(true), { timeout: 3000 });
    expect(Date.now() - cancelled).toBeLessThan(3000);
  }
  await vi.waitFor(() => expect(done()).toBe(true), { timeout: 30_000 });
  const finished = t.of('code.run.finished').find((f) => f.runId === runId);
  return { runId, events: mine(), outcome: finished?.outcome ?? 'failed' };
}

const resultOf = (events: CodeRunEvent[]) => events.find((e) => e.type === 'result');

/** php processes of the ssh user on php-app, asked over SSH. */
async function remotePhp(t: TestCore & { serverId: string }): Promise<string> {
  const session = await runtimeInternals(t.core.services).servers.open(t.serverId, {
    id: -1,
  } as unknown as OriginPort);
  try {
    return (await session.exec(`pgrep -u ${shellQuote(SSH_USER)} -x php || true`)).stdout.trim();
  } finally {
    await session.close();
  }
}

describe('code runs on a Server', () => {
  it('runs User::count() over SSH after confirming production', async () => {
    const t = await serverProject(phpApp());
    const { events, outcome } = await runOn(t, 'User::count()');
    expect(outcome).toBe('ok');
    expect(t.of('prompt.request').some((r) => r.kind === 'confirm')).toBe(true);
    expect(events[0]).toMatchObject({
      type: 'status',
      code: 'started',
      detail: expect.stringMatching(/^8\.3/) as string,
    });
    expect(resultOf(events)).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
  });

  it('runs through bastion-a as a jump host', async () => {
    const t = await serverProject(viaBastion);
    const { events, outcome } = await runOn(t, 'User::count()');
    expect(outcome).toBe('ok');
    expect(resultOf(events)).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
  });

  it('rolls back database writes', async () => {
    const t = await serverProject(phpApp());
    const deleted = await runOn(t, 'User::query()->delete(); return User::count();', { level: 'dryRun' });
    expect(resultOf(deleted.events)).toEqual({ type: 'result', node: { type: 'int', value: '0' } });
    expect(deleted.events).toContainEqual({ type: 'status', code: 'rolledBack' });
    expect(resultOf((await runOn(t, 'User::count()')).events)).toEqual({
      type: 'result',
      node: { type: 'int', value: '3' },
    });
  });

  it('cancels a run and leaves no php behind', async () => {
    const t = await serverProject(phpApp());
    const { outcome } = await runOn(t, 'sleep(60);', { cancelAfterStart: true });
    expect(outcome).toBe('cancelled');
    await vi.waitFor(async () => expect(await remotePhp(t)).toBe(''), { timeout: 5000 });
  });

  it('times out and leaves no php behind', async () => {
    const t = await serverProject(phpApp());
    t.store.settings.set('code.timeoutSeconds', 2);
    expect((await runOn(t, 'sleep(60);')).outcome).toBe('timeout');
    await vi.waitFor(async () => expect(await remotePhp(t)).toBe(''), { timeout: 5000 });
  });
});

/** The test databases as the php-app container reaches them: Compose service names, standard ports. */
const ENGINES: Array<{ engine: Engine; service: string; driver: string; name: string }> = [
  { engine: 'postgres', service: 'pg18', driver: 'pgsql', name: 'pg' },
  { engine: 'mysql', service: 'mysql84', driver: 'mysql', name: 'my' },
  { engine: 'mariadb', service: 'mariadb118', driver: 'mariadb', name: 'maria' },
];

const phpString = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * A fresh test database on `engine` with `items (id, label)` holding a, b and c, and the scratchpad prelude that
 * defines connection `<name>` to it at run time. The prelude's first line is a comment, so approval summaries show
 * that instead of the credentials.
 */
async function itemsDatabase(target: (typeof ENGINES)[number]) {
  const live = await liveDatabase(server(target.service));
  const session = await live.internals.connections.session('db', 'tab:setup');
  const sql = (statement: string) =>
    session.execute(statement, {
      origin: 'editor',
      signal: new AbortController().signal,
      batchSize: 100,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
  await sql(
    target.engine === 'postgres'
      ? 'CREATE TABLE items (id serial PRIMARY KEY, label text NOT NULL)'
      : 'CREATE TABLE items (id int AUTO_INCREMENT PRIMARY KEY, label varchar(100) NOT NULL)',
  );
  await sql("INSERT INTO items (label) VALUES ('a'), ('b'), ('c')");
  const postgres = target.engine === 'postgres';
  const config = [
    `'driver' => '${target.driver}'`,
    `'host' => '${target.service}'`,
    `'port' => ${postgres ? 5432 : 3306}`,
    `'database' => ${phpString(live.database)}`,
    `'username' => '${postgres ? 'postgres' : 'root'}'`,
    `'password' => ${phpString(credential(postgres ? 'SUITE_PG_PASSWORD' : 'SUITE_MYSQL_PASSWORD'))}`,
    postgres ? `'sslmode' => 'disable'` : `'charset' => 'utf8mb4'`,
  ].join(', ');
  const prelude = `// query-lens integration\nconfig(['database.connections.${target.name}' => [${config}]]);\n`;
  const table = `DB::connection('${target.name}')->table('items')`;
  return { live, sql, prelude, table, database: live.database };
}

const writeOf = (name: string, operation: CodeWrite['operation'], rows: number | null): CodeWrite => ({
  connection: name,
  operation,
  table: 'items',
  statements: 1,
  rows,
});
const statusesOf = (events: CodeRunEvent[]) => events.flatMap((e) => (e.type === 'status' ? [e] : []));
const queriesOf = (events: CodeRunEvent[]) => events.flatMap((e) => (e.type === 'query' ? [e] : []));

describe('query facts on a Server', () => {
  it.each([APP, '/var/www/current'])('reports origins relative to %s', async (path) => {
    const t = await serverProject(phpApp(), path);
    const { events, outcome } = await runOn(t, "DB::select('select 1');\nReports::activeUsers();");
    expect(outcome).toBe('ok');
    expect(queriesOf(events).map((query) => [query.origin, query.scratchpadLine])).toEqual([
      [{ file: 'code://scratchpad', line: 1 }, 1],
      [{ file: 'app/Support/Reports.php', line: 12 }, 2],
    ]);
  });

  it.each(ENGINES)('names the driver and database of a $service connection', async (target) => {
    const db = await itemsDatabase(target);
    try {
      const t = await serverProject(phpApp());
      const { events, outcome } = await runOn(t, `${db.prelude}${db.table}->count();`);
      expect(outcome).toBe('ok');
      expect(queriesOf(events)).toEqual([
        expect.objectContaining({ connection: target.name, driver: target.driver, database: db.database }),
      ]);
    } finally {
      await db.live.cleanup();
    }
  });
});

describe.each(ENGINES)('safety levels on $service', (target) => {
  async function setup() {
    const db = await itemsDatabase(target);
    const t = await serverProject(phpApp());
    const count = async () =>
      (await runOn(t, `${db.prelude}return ${db.table}->count();`)).events.find((e) => e.type === 'result');
    return { db, t, count };
  }

  it('Read-only: the database refuses a write (readOnlyBlocked)', async () => {
    const { db, t } = await setup();
    try {
      const { events } = await runOn(t, `${db.prelude}${db.table}->insert(['label' => 'x']);`);
      expect(statusesOf(events)).toContainEqual({
        type: 'status',
        code: 'readOnlyBlocked',
        detail: target.name,
      });
      expect(events.find((e) => e.type === 'exception')).toMatchObject({
        class: 'Illuminate\\Database\\QueryException',
      });
    } finally {
      await db.live.cleanup();
    }
  });

  it('Dry run: update and delete report their rows, and are rolled back', async () => {
    const { db, t, count } = await setup();
    try {
      const { events } = await runOn(
        t,
        `${db.prelude}${db.table}->where('id', '<=', 2)->update(['label' => 'y']);\n${db.table}->where('id', 3)->delete();`,
        { level: 'dryRun' },
      );
      expect(queriesOf(events).map((query) => query.rows)).toEqual([2, 1]);
      expect(events).toContainEqual({
        type: 'writes',
        items: [writeOf(target.name, 'update', 2), writeOf(target.name, 'delete', 1)],
      });
      expect(statusesOf(events)).toContainEqual({ type: 'status', code: 'rolledBack' });
      expect(await count()).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
    } finally {
      await db.live.cleanup();
    }
  });

  if (target.engine !== 'postgres')
    it('Dry run: refuses CREATE TABLE before it runs, so the earlier insert is rolled back', async () => {
      const { db, t, count } = await setup();
      try {
        const { events } = await runOn(
          t,
          `${db.prelude}${db.table}->insert(['label' => 'd']);\nDB::connection('${target.name}')->statement('CREATE TABLE other (a int)');`,
          { level: 'dryRun' },
        );
        expect(statusesOf(events)).toContainEqual({
          type: 'status',
          code: 'statementBlocked',
          detail: 'CREATE TABLE',
        });
        expect(events.find((e) => e.type === 'exception')).toMatchObject({
          class: 'SuiteCode\\ProtectionException',
        });
        expect(await count()).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
      } finally {
        await db.live.cleanup();
      }
    });

  if (target.engine !== 'postgres')
    it('Dry run: refuses an executable comment, and a COMMIT after another statement', async () => {
      const { db, t, count } = await setup();
      try {
        const cases = [
          ['/*!40101 SET NAMES utf8mb4 */', '/*!', "can't contain executable comments"],
          ['DELETE FROM items WHERE 1 = 0; COMMIT', 'COMMIT', "doesn't allow COMMIT"],
        ] as const;
        for (const [sql, detail, message] of cases) {
          const { events } = await runOn(
            t,
            `${db.prelude}${db.table}->insert(['label' => 'd']);\nDB::connection('${target.name}')->unprepared('${sql}');`,
            { level: 'dryRun' },
          );
          expect(statusesOf(events)).toContainEqual({ type: 'status', code: 'statementBlocked', detail });
          expect(events.find((e) => e.type === 'exception')).toMatchObject({
            class: 'SuiteCode\\ProtectionException',
            message: expect.stringContaining(message) as string,
          });
          expect(await count()).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
        }
      } finally {
        await db.live.cleanup();
      }
    });

  // Each SQL text (a PHP double-quoted string) commits on this server when the guard reads it differently.
  const SERVER_READINGS: Record<Engine, Array<[method: string, sql: string, detail: string]>> = {
    // Postgres ends a -- comment at a carriage return.
    postgres: [['select', '--\\rCOMMIT', 'COMMIT']],
    // MySQL and MariaDB start a -- comment before DEL.
    mysql: [['select', '--\\x7f\\nCOMMIT', 'COMMIT']],
    // MariaDB runs a compound statement outside a routine as one statement.
    mariadb: [
      ['select', '--\\x7f\\nCOMMIT', 'COMMIT'],
      ['unprepared', 'REPEAT COMMIT; UNTIL 1 END REPEAT', 'REPEAT'],
    ],
  };

  it('Dry run: refuses a COMMIT the server reads past a comment or inside a compound statement', async () => {
    const { db, t, count } = await setup();
    try {
      for (const [method, sql, detail] of SERVER_READINGS[target.engine]) {
        const { events } = await runOn(
          t,
          `${db.prelude}${db.table}->insert(['label' => 'd']);\nDB::connection('${target.name}')->${method}("${sql}");`,
          { level: 'dryRun' },
        );
        expect(statusesOf(events)).toContainEqual({ type: 'status', code: 'statementBlocked', detail });
        expect(events.find((e) => e.type === 'exception')).toMatchObject({
          class: 'SuiteCode\\ProtectionException',
        });
        expect(await count()).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
      }
    } finally {
      await db.live.cleanup();
    }
  });

  it('Apply commits a reviewed dry run, and refuses when another connection inserted a matching row', async () => {
    const { db, t, count } = await setup();
    try {
      const dry = await runOn(t, `${db.prelude}${db.table}->where('label', 'b')->delete();`, {
        level: 'dryRun',
      });
      expect(dry.events).toContainEqual({ type: 'writes', items: [writeOf(target.name, 'delete', 1)] });
      const applied = await finishOf(t, await t.client.code.apply({ runId: dry.runId }));
      expect(applied.outcome).toBe('ok');
      expect(statusesOf(applied.events)).toContainEqual({
        type: 'status',
        code: 'applied',
        detail: target.name,
      });
      expect(await count()).toEqual({ type: 'result', node: { type: 'int', value: '2' } });

      const drifted = await runOn(t, `${db.prelude}${db.table}->where('label', 'c')->delete();`, {
        level: 'dryRun',
      });
      await db.sql("INSERT INTO items (label) VALUES ('c')");
      const refused = await finishOf(t, await t.client.code.apply({ runId: drifted.runId }));
      expect(refused.outcome).toBe('failed');
      expect(statusesOf(refused.events)).toContainEqual({ type: 'status', code: 'applyMismatch' });
      expect(await count()).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
    } finally {
      await db.live.cleanup();
    }
  });
});

describe('code runs in Docker', () => {
  const previous = process.env['SUITE_GENERATED_DIR'];
  afterEach(() => {
    if (previous === undefined) delete process.env['SUITE_GENERATED_DIR'];
    else process.env['SUITE_GENERATED_DIR'] = previous;
  });

  /** A run manager whose plan is the php-app service of test/env (its compose file needs SUITE_GENERATED_DIR). */
  function dockerRuns(services: CoreServices) {
    process.env['SUITE_GENERATED_DIR'] = GENERATED_DIR;
    const sent: Array<{
      event: string;
      payload: { runId: string; event?: CodeRunEvent; outcome?: CodeRunOutcome };
    }> = [];
    const plan: RunPlan = {
      target: { kind: 'docker', projectPath: ENV_DIR, composeFile: null, service: 'php-app', path: APP },
      root: APP,
      protection: null,
      label: 'docker',
      scratchpadName: 'scratchpad',
      php: null,
    };
    const runs = createCodeRuns({
      services: {
        ...services,
        events: {
          broadcast: () => undefined,
          toOrigin: (_o, event, payload) => sent.push({ event, payload: payload as never }),
        },
      },
      protection: {
        requireApproval: () => Promise.resolve({ approvalId: 'apr_1' }),
        registerPreview: () => ({ previewId: 'prv_1' }),
        effective: () => Promise.reject(new Error('unused')),
      },
      runners: {
        docker: dockerRunner,
        local: localRunner,
        server: createServerRunner(() => Promise.reject(new Error('unused'))),
      },
      plan: () => Promise.resolve(plan),
    });
    const finished = async (runId: string) => {
      await vi.waitFor(
        () =>
          expect(sent.some((s) => s.event === 'code.run.finished' && s.payload.runId === runId)).toBe(true),
        {
          timeout: 30_000,
        },
      );
      return {
        outcome: sent.find((s) => s.event === 'code.run.finished' && s.payload.runId === runId)?.payload
          .outcome,
        events: sent
          .filter((s) => s.event === 'code.run.event' && s.payload.runId === runId)
          .map((s) => s.payload.event as CodeRunEvent),
      };
    };
    return { runs, finished };
  }

  const inContainer = (script: string): string =>
    execFileSync('docker', ['compose', 'exec', '-T', 'php-app', 'sh', '-c', script], {
      cwd: ENV_DIR,
      encoding: 'utf8',
      env: { ...process.env, SUITE_GENERATED_DIR: GENERATED_DIR },
    }).trim();

  /**
   * What the test's runs leave in the container: the pid files and php processes that weren't there at this call.
   * The container is shared, so a run elsewhere (or a cancel that timed out under load) may have left its own.
   */
  function leftovers(): () => { pidFiles: string[]; php: string[] } {
    const list = (script: string) => inContainer(script).split('\n').filter(Boolean);
    const pidFiles = () => list('ls /tmp | grep suite-code || true');
    const php = () => list('pgrep -x php || true');
    const before = new Set([...pidFiles(), ...php()]);
    return () => ({
      pidFiles: pidFiles().filter((file) => !before.has(file)),
      php: php().filter((pid) => !before.has(pid)),
    });
  }

  const origin = { id: 1 } as unknown as OriginPort;
  const signal = new AbortController().signal;

  it('runs User::count() with docker compose exec', async () => {
    const { runs, finished } = dockerRuns(start().core.services);
    const left = leftovers();
    const { runId } = await runs.start({ code: 'User::count()', rollback: true }, origin, signal);
    const { outcome, events } = await finished(runId);
    expect(outcome).toBe('ok');
    expect(resultOf(events)).toEqual({ type: 'result', node: { type: 'int', value: '3' } });
    // The runner removes the pid file after the exit, in the background, within its 5 s exec timeout.
    await vi.waitFor(() => expect(left().pidFiles).toEqual([]), { timeout: 10_000 });
  });

  it('cancels a run: the process in the container and its pid file are gone', async () => {
    const { runs, finished } = dockerRuns(start().core.services);
    const left = leftovers();
    const { runId } = await runs.start({ code: 'sleep(60);', rollback: false }, origin, signal);
    await vi.waitFor(() => expect(left().pidFiles).not.toEqual([]), {
      timeout: 20_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const cancelled = Date.now();
    await runs.cancel(runId, origin);
    expect((await finished(runId)).outcome).toBe('cancelled');
    expect(Date.now() - cancelled).toBeLessThan(3000);
    expect(left()).toEqual({ pidFiles: [], php: [] });
  });

  it('times out: nothing keeps running in the container', async () => {
    const t = start();
    t.store.settings.set('code.timeoutSeconds', 2);
    const { runs, finished } = dockerRuns(t.core.services);
    const left = leftovers();
    const { runId } = await runs.start({ code: 'sleep(60);', rollback: false }, origin, signal);
    expect((await finished(runId)).outcome).toBe('timeout');
    expect(left()).toEqual({ pidFiles: [], php: [] });
  });
});
