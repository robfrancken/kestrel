import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CodeRunEventSchema, type CodeRunEvent, type CoreEvents } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, expect } from 'vitest';

import { chosenFolder, contract } from './_harness';
import { sqliteConnection } from './_harness/live';

// code.* (run-code design §5, §10; query-lens design §3.6, §4.6, §5.12, §6.7), against the mock and the core; the run
// cases need php to run against the core. Project folders are temp folders, which the mock takes as empty folders.
// Expectations never depend on canned content beyond what a real PHP run produces identically. Cases the core can't
// meet until C6a (WP 8.6a: levels, lint, apply) are mock-only until then.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-code-'));
  dirs.push(dir);
  return dir;
}

/** The run cases start a real php against the core. */
const NEEDS_PHP = { coreNeeds: 'php' as const };

type Seen =
  | { name: 'event'; runId: string; event: CodeRunEvent }
  | ({ name: 'finished' } & CoreEvents['code.run.finished']);

/** Records a window's code.run.* events in order. */
function watch(core: CoreClient): Seen[] {
  const seen: Seen[] = [];
  core.on('code.run.event', (p) => seen.push({ name: 'event', ...p }));
  core.on('code.run.finished', (p) => seen.push({ name: 'finished', ...p }));
  return seen;
}

const eventsOf = (seen: Seen[]): CodeRunEvent[] => seen.flatMap((s) => (s.name === 'event' ? [s.event] : []));
const finishedOf = (seen: Seen[]) => seen.find((s) => s.name === 'finished');
const statusesOf = (seen: Seen[]): string[] =>
  eventsOf(seen).flatMap((e) => (e.type === 'status' ? [e.code] : []));

/** Resolves once `predicate` holds, running `poll` (if any) before each check. */
async function until(
  predicate: () => boolean,
  timeoutMs = 5000,
  poll: () => Promise<void> = () => Promise.resolve(),
): Promise<void> {
  const started = Date.now();
  for (await poll(); !predicate(); await poll()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

type RunParams = Parameters<CoreClient['code']['run']>[0];

/** Starts a run and waits for code.run.finished. */
async function start(core: CoreClient, params: RunParams): Promise<{ runId: string; seen: Seen[] }> {
  const seen = watch(core);
  const { runId } = await core.code.run(params);
  await until(() => finishedOf(seen) !== undefined);
  return { runId, seen };
}

/** Where a run happens outside a Project: in a fresh local folder, and in no folder (a global run). */
const outsideProjects = async (core: CoreClient): Promise<Array<Pick<RunParams, 'target'>>> => [
  { target: { kind: 'local', path: await chosenFolder(core, folder()) } },
  {},
];

/** Runs `code` in a fresh local folder and waits for code.run.finished. */
const run = async (
  core: CoreClient,
  code: string,
  extra: Partial<RunParams> = { rollback: false },
): Promise<{ runId: string; seen: Seen[] }> =>
  start(core, { code, target: { kind: 'local', path: await chosenFolder(core, folder()) }, ...extra });

const UNTIL_C6A = { mockOnly: '8.6a' };

contract('code', ({ test }) => {
  test('creates, gets, updates and removes a global scratchpad', async ({ core }) => {
    const pad = await core.code.scratchpads.create({
      draft: { name: 'tmp', code: 'return 1;', projectId: null, environmentKey: null },
    });
    expect(pad).toMatchObject({ name: 'tmp', code: 'return 1;', projectId: null, environmentKey: null });
    expect(await core.code.scratchpads.get({ id: pad.id })).toEqual(pad);
    expect((await core.code.scratchpads.list({})).personal.map((s) => s.id)).toContain(pad.id);
    const updated = await core.code.scratchpads.update({ id: pad.id, patch: { code: 'return 2;' } });
    expect(updated).toMatchObject({ id: pad.id, name: 'tmp', code: 'return 2;' });
    await core.code.scratchpads.remove({ id: pad.id });
    await expect(core.code.scratchpads.get({ id: pad.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('keeps a Project scratchpad’s link in step with it', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    await core.projects.update({
      projectId: project.id,
      patch: {
        environments: [
          { key: 'local', name: 'Local', tag: 'local' },
          { key: 'production', name: 'Production', tag: 'production' },
        ],
      },
    });
    const scratchpadLinks = async (environmentKey: string) =>
      (await core.projects.resolve({ projectId: project.id, environmentKey })).links.filter(
        (l) => l.applet === 'code' && l.kind === 'scratchpad',
      );
    const pad = await core.code.scratchpads.create({
      draft: { name: 'users', code: '', projectId: project.id, environmentKey: null },
    });
    expect(await scratchpadLinks('local')).toEqual([
      expect.objectContaining({ targetId: pad.id, name: 'users' }),
    ]);
    await core.code.scratchpads.update({ id: pad.id, patch: { environmentKey: 'production' } });
    expect(await scratchpadLinks('local')).toEqual([]);
    expect((await scratchpadLinks('production')).map((l) => l.targetId)).toEqual([pad.id]);
    await core.code.scratchpads.remove({ id: pad.id });
    expect(await scratchpadLinks('production')).toEqual([]);
  });

  test('saves a scratchpad to the repository, asking before it overwrites', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    const pad = await core.code.scratchpads.create({
      draft: { name: 'Top Users', code: 'return 1;', projectId: project.id, environmentKey: null },
    });
    const written = await core.code.scratchpads.saveToRepository({ id: pad.id });
    expect(written.status).toBe('written');
    expect(written.path.replaceAll('\\', '/')).toMatch(/\/code\/top-users\.php$/);
    expect(await core.code.scratchpads.saveToRepository({ id: pad.id })).toEqual({
      status: 'exists',
      path: written.path,
    });
    expect(await core.code.scratchpads.saveToRepository({ id: pad.id, overwrite: true })).toEqual(written);
    const { shared } = await core.code.scratchpads.list({ projectId: project.id });
    expect(shared).toEqual([
      expect.objectContaining({ projectId: project.id, fileName: 'top-users.php', code: 'return 1;' }),
    ]);
    const global = await core.code.scratchpads.create({
      draft: { name: 'g', code: '', projectId: null, environmentKey: null },
    });
    await expect(core.code.scratchpads.saveToRepository({ id: global.id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('writes a shared scratchpad', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    const written = await core.code.scratchpads.writeShared({
      projectId: project.id,
      fileName: 'report.php',
      code: 'return 3;',
    });
    expect(written).toMatchObject({ projectId: project.id, fileName: 'report.php', code: 'return 3;' });
    expect((await core.code.scratchpads.list({ projectId: project.id })).shared).toEqual([written]);
  });

  test('lists environment targets and saves one once the project file exists', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    expect(await core.code.environments.list({ projectId: project.id })).toEqual([
      {
        environmentKey: 'local',
        settings: { target: 'local' },
        source: 'default',
        serverName: null,
        problem: null,
      },
    ]);
    const save = () =>
      core.code.environments.save({
        projectId: project.id,
        environmentKey: 'local',
        settings: { target: 'docker', service: 'app', path: '/var/www/html' },
      });
    await expect(save()).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await core.projects.writeFile({ projectId: project.id });
    await save();
    expect(await core.code.environments.list({ projectId: project.id })).toEqual([
      expect.objectContaining({
        source: 'file',
        settings: { target: 'docker', service: 'app', path: '/var/www/html' },
      }),
    ]);
  });

  test(
    'runs code locally and streams to the window that started it only',
    async ({ core, openWindow }) => {
      const other = openWindow('other');
      const theirs = watch(other);
      const { runId, seen } = await run(core, 'return 2;');
      const events = eventsOf(seen);
      expect(events[0]).toMatchObject({ type: 'status', code: 'started' });
      expect(events).toContainEqual({ type: 'result', node: { type: 'int', value: '2' } });
      expect(events.at(-1)).toEqual({ type: 'status', code: 'complete' });
      expect(seen.at(-1)).toMatchObject({ name: 'finished', runId, outcome: 'ok' });
      expect(finishedOf(seen)?.php?.version).toEqual(expect.any(String));
      expect(seen.every((s) => s.runId === runId)).toBe(true);
      expect(theirs).toEqual([]);
    },
    NEEDS_PHP,
  );

  test(
    'reports an exception with its line in the scratchpad',
    async ({ core }) => {
      const { seen } = await run(core, "throw new \\RuntimeException('boom');");
      expect(eventsOf(seen).find((e) => e.type === 'exception')).toMatchObject({
        class: 'RuntimeException',
        message: 'boom',
        line: 1,
        file: 'code://scratchpad',
      });
      expect(finishedOf(seen)?.outcome).toBe('exception');
    },
    NEEDS_PHP,
  );

  test(
    'cancels a running run once',
    async ({ core }) => {
      const seen = watch(core);
      const { runId } = await core.code.run({
        code: 'sleep(60);',
        rollback: false,
        target: { kind: 'local', path: await chosenFolder(core, folder()) },
      });
      await until(() => eventsOf(seen).some((e) => e.type === 'status' && e.code === 'started'));
      await core.code.cancel({ runId });
      await until(() => finishedOf(seen) !== undefined, 5000);
      expect(finishedOf(seen)?.outcome).toBe('cancelled');
      expect(seen.at(-1)?.name).toBe('finished');
      await expect(core.code.cancel({ runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    { ...NEEDS_PHP, timeout: 10_000 },
  );

  test(
    'streams echoed output',
    async ({ core }) => {
      const { seen } = await run(core, 'echo "hi";');
      const output = eventsOf(seen).filter((e) => e.type === 'output');
      expect(output.map((e) => e.text).join('')).toContain('hi');
    },
    NEEDS_PHP,
  );

  test('refuses an environment without its Project', async ({ core }) => {
    await expect(
      core.code.run({ code: 'return 1;', environmentKey: 'local', rollback: false }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  test('refuses a run that names both an environment and a local folder', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    await expect(
      core.code.run({
        code: 'return 1;',
        projectId: project.id,
        environmentKey: 'local',
        target: { kind: 'local', path: await chosenFolder(core, folder()) },
        level: 'write',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  // It starts PHP (each detected candidate's version, then the class-name listing) and docker compose: 2.5 s alone,
  // past Vitest's 5 s under the full contract run's load (fix-dev-checks-1027), so it gets the time the other
  // process-starting cases get.
  test('detects PHP and the folder, and lists class names', async ({ core }) => {
    const detected = await core.code.detect({ path: await chosenFolder(core, folder()) });
    expect(detected).toMatchObject({ laravel: false, dockerServices: [] });
    if (detected.php !== null) {
      expect(typeof detected.php.binary).toBe('string');
      expect(typeof detected.php.version).toBe('string');
    }
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    expect(Array.isArray(await core.code.classNames({ projectId: project.id }))).toBe(true);
  });

  // B9 (2.77.0): the PHP picker's list. Every runtime that serves sites runs code too; a wrapper never serves.
  test(
    'lists PHP runtimes with whether each runs code',
    async ({ core }) => {
      const { php } = await core.code.runtimes({});
      expect(php.filter((runtime) => runtime.usable).every((runtime) => runtime.runsCode)).toBe(true);
      expect(php.filter((runtime) => runtime.wrapper !== null).every((runtime) => !runtime.usable)).toBe(
        true,
      );
    },
    { mockOnly: 'B9' },
  );

  // Query-lens design §5.1: a level, or the run-code design's rollback flag, exactly one of the two.
  test(
    'runs with a level or with the rollback flag',
    async ({ core }) => {
      for (const extra of [{ level: 'write' as const }, { rollback: false }]) {
        const { seen } = await run(core, 'return 2;', extra);
        expect(eventsOf(seen)).toContainEqual({ type: 'result', node: { type: 'int', value: '2' } });
        expect(finishedOf(seen)?.outcome).toBe('ok');
      }
    },
    NEEDS_PHP,
  );

  test('refuses a run with both a level and the rollback flag, or neither', async ({ core }) => {
    const target = { kind: 'local' as const, path: await chosenFolder(core, folder()) };
    await expect(
      core.code.run({ code: 'return 2;', target, level: 'write', rollback: false }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(core.code.run({ code: 'return 2;', target })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test(
    'fails a Read-only run closed in a folder without the app’s database layer',
    async ({ core }) => {
      const { seen } = await run(core, 'echo "never";', { level: 'readOnly' });
      const events = eventsOf(seen);
      expect(events).toContainEqual({ type: 'status', code: 'readOnlyUnavailable' });
      expect(events.filter((e) => e.type === 'output')).toEqual([]);
      expect(finishedOf(seen)?.outcome).toBe('failed');
    },
    { ...NEEDS_PHP, ...UNTIL_C6A },
  );

  // Query-lens design §5.1: a Dry run with nothing to roll back stops before the code runs, and the run fails.
  test(
    'fails a Dry run closed in a folder without the app’s database layer, and in a global run',
    async ({ core }) => {
      const code = 'echo "never";\nreturn 1;';
      for (const where of await outsideProjects(core)) {
        const { seen } = await start(core, { code, level: 'dryRun', ...where });
        expect(statusesOf(seen)).toEqual(['started', 'rollbackUnavailable']);
        expect(eventsOf(seen).filter((e) => e.type === 'output' || e.type === 'result')).toEqual([]);
        expect(finishedOf(seen)?.outcome).toBe('failed');
      }
    },
    NEEDS_PHP,
  );

  // §5.1's one exception: the old rollback flag outside a Project, where no level asks for approval.
  test(
    'runs plain PHP with nothing to roll back on the old rollback flag outside a Project',
    async ({ core }) => {
      for (const where of await outsideProjects(core)) {
        const { seen } = await start(core, { code: 'return 2;', rollback: true, ...where });
        expect(statusesOf(seen)).toEqual(['started', 'rollbackUnavailable', 'complete']);
        expect(eventsOf(seen)).toContainEqual({ type: 'result', node: { type: 'int', value: '2' } });
        expect(finishedOf(seen)?.outcome).toBe('ok');
      }
    },
    NEEDS_PHP,
  );

  test(
    'fails the old rollback flag closed in a Project environment without the app’s database layer',
    async ({ core }) => {
      const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
      const { seen } = await start(core, {
        code: 'echo "never";',
        projectId: project.id,
        environmentKey: 'local',
        rollback: true,
      });
      expect(statusesOf(seen)).toEqual(['started', 'rollbackUnavailable']);
      expect(eventsOf(seen).filter((e) => e.type === 'output')).toEqual([]);
      expect(finishedOf(seen)?.outcome).toBe('failed');
    },
    NEEDS_PHP,
  );

  // Query-lens design §3.6: older loaders and the mock send query events without the lens's facts.
  test('parses query events with and without the lens facts', () => {
    const plain = { type: 'query', sql: 'select ?', bindings: [1], timeMs: 0.5, connection: 'sqlite' };
    const withFacts = {
      ...plain,
      origin: { file: 'code://users', line: 1 },
      scratchpadLine: 1,
      driver: 'sqlite',
      database: '/tmp/app.sqlite',
      rows: null,
      altered: false,
    };
    expect(CodeRunEventSchema.parse(plain)).toEqual(plain);
    expect(CodeRunEventSchema.parse(withFacts)).toEqual(withFacts);
    return Promise.resolve();
  });

  test(
    'lints the shared corpus with C6a’s spans',
    async ({ core }) => {
      const finding = (rule: string, severity: string, column: number, endColumn: number) => [
        { rule, severity, line: 1, column, endLine: 1, endColumn },
      ];
      const corpus: Array<[string, unknown[]]> = [
        ['User::truncate();', finding('truncate', 'danger', 1, 15)],
        ['// User::truncate();', []],
        ["$s = 'User::truncate()';", []],
        ['Mail::to($u)->send($m);', finding('sideEffect', 'warning', 1, 9)],
        ["exec('ls');", finding('shell', 'danger', 1, 5)],
        ['$u->forceDelete();', finding('forceDelete', 'danger', 5, 16)],
      ];
      for (const [code, expected] of corpus) expect(await core.code.lint({ code }), code).toEqual(expected);
    },
    UNTIL_C6A,
  );

  test(
    'refuses to apply an unknown run or a Write run',
    async ({ core }) => {
      await expect(core.code.apply({ runId: 'run-unknown' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const { runId } = await run(core, 'return 2;', { level: 'write' });
      await expect(core.code.apply({ runId })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    },
    { ...NEEDS_PHP, ...UNTIL_C6A },
  );

  test('inlines a captured query’s values on an open connection', async ({ core, target }) => {
    const connectionId = await sqliteConnection(core, target);
    const inline = (sql: string) => core.code.queries.inline({ connectionId, sql, bindings: [1, "it's"] });
    await expect(inline('select ? as a, ? as b')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'notOpen' },
    });
    await core.connections.open({ id: connectionId });
    expect(await inline('select ? as a, ? as b')).toEqual({
      sql: "select 1 as a, 'it''s' as b",
      inlined: true,
    });
    expect(await inline('select :id as a, ? as b')).toEqual({
      sql: 'select :id as a, ? as b',
      inlined: false,
      reason: 'namedPlaceholders',
    });
    await core.connections.close({ id: connectionId });
  });

  test(
    'keeps a personal scratchpad’s runs, and removes and clears them',
    async ({ core }) => {
      const pad = await core.code.scratchpads.create({
        draft: { name: 'history', code: 'return 2;', projectId: null, environmentKey: null },
      });
      const scratchpad = { source: 'personal' as const, scratchpadId: pad.id };
      expect(await core.code.history.list({ scratchpad })).toEqual({ runs: [], next: null });
      const { runId } = await run(core, 'return 2;', { level: 'write', scratchpadId: pad.id });
      let runs: Awaited<ReturnType<CoreClient['code']['history']['list']>>['runs'] = [];
      await until(
        () => runs.length > 0,
        5000,
        async () => {
          runs = (await core.code.history.list({ scratchpad })).runs;
        },
      );
      expect(runs).toEqual([
        expect.objectContaining({ runId, level: 'write', outcome: 'ok', applyOf: null }),
      ]);
      expect(await core.code.history.get({ runId })).toMatchObject({ runId, code: 'return 2;' });
      await core.code.history.remove({ runId });
      await expect(core.code.history.get({ runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await run(core, 'return 3;', { level: 'write', scratchpadId: pad.id });
      await core.code.history.clear({ scratchpad });
      expect((await core.code.history.list({ scratchpad })).runs).toEqual([]);
    },
    NEEDS_PHP,
  );

  test('refuses a Markdown export to a relative path or another extension', async ({ core }) => {
    for (const file of ['run.md', path.join(folder(), 'run.txt')])
      await expect(core.code.exportMarkdown({ path: file, markdown: '# Run' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
  });

  test('exports a run as Markdown to the path chosen in the save dialog', async ({
    core,
    target,
    chooseFiles,
  }) => {
    const file = path.join(folder(), 'run.md');
    if (target === 'core')
      await expect(core.code.exportMarkdown({ path: file, markdown: '# Run\n' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notChosen' },
      });
    await chooseFiles([file], 'write');
    expect(await core.code.exportMarkdown({ path: file, markdown: '# Run\n' })).toBeNull();
    if (target === 'core') expect(readFileSync(file, 'utf8')).toBe('# Run\n');
  });
});
