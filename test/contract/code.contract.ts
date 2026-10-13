import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CodeRunEvent, CoreEvents } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, expect } from 'vitest';

import { contract } from './_harness';

// code.* (run-code design §5, §10). Owner: C3 writes these against the mock; C2 removes `mockOnly` (and gives the run
// cases `coreNeeds: 'php'`). Project folders are temp folders, which the mock takes as empty folders. Expectations
// never depend on canned content beyond what a real PHP run produces identically.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-code-'));
  dirs.push(dir);
  return dir;
}

const MOCK_ONLY = { mockOnly: '8.2' };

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

async function until(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Runs `code` in a fresh local folder and waits for code.run.finished. */
async function run(core: CoreClient, code: string): Promise<{ runId: string; seen: Seen[] }> {
  const seen = watch(core);
  const { runId } = await core.code.run({ code, rollback: false, target: { kind: 'local', path: folder() } });
  await until(() => finishedOf(seen) !== undefined);
  return { runId, seen };
}

contract('code', ({ test }) => {
  test(
    'creates, gets, updates and removes a global scratchpad',
    async ({ core }) => {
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
    },
    MOCK_ONLY,
  );

  test(
    'keeps a Project scratchpad’s link in step with it',
    async ({ core }) => {
      const project = await core.projects.create({ rootPath: folder() });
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
    },
    MOCK_ONLY,
  );

  test(
    'saves a scratchpad to the repository, asking before it overwrites',
    async ({ core }) => {
      const project = await core.projects.create({ rootPath: folder() });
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
    },
    MOCK_ONLY,
  );

  test(
    'writes a shared scratchpad',
    async ({ core }) => {
      const project = await core.projects.create({ rootPath: folder() });
      const written = await core.code.scratchpads.writeShared({
        projectId: project.id,
        fileName: 'report.php',
        code: 'return 3;',
      });
      expect(written).toMatchObject({ projectId: project.id, fileName: 'report.php', code: 'return 3;' });
      expect((await core.code.scratchpads.list({ projectId: project.id })).shared).toEqual([written]);
    },
    MOCK_ONLY,
  );

  test(
    'lists environment targets and saves one once the project file exists',
    async ({ core }) => {
      const project = await core.projects.create({ rootPath: folder() });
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
    },
    MOCK_ONLY,
  );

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
    MOCK_ONLY,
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
    MOCK_ONLY,
  );

  test(
    'cancels a running run once',
    async ({ core }) => {
      const seen = watch(core);
      const { runId } = await core.code.run({
        code: 'sleep(60);',
        rollback: false,
        target: { kind: 'local', path: folder() },
      });
      await until(() => eventsOf(seen).some((e) => e.type === 'status' && e.code === 'started'));
      await core.code.cancel({ runId });
      await until(() => finishedOf(seen) !== undefined, 5000);
      expect(finishedOf(seen)?.outcome).toBe('cancelled');
      expect(seen.at(-1)?.name).toBe('finished');
      await expect(core.code.cancel({ runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    { ...MOCK_ONLY, timeout: 10_000 },
  );

  test(
    'streams echoed output',
    async ({ core }) => {
      const { seen } = await run(core, 'echo "hi";');
      const output = eventsOf(seen).filter((e) => e.type === 'output');
      expect(output.map((e) => e.text).join('')).toContain('hi');
    },
    MOCK_ONLY,
  );

  test(
    'refuses an environment without its Project',
    async ({ core }) => {
      await expect(
        core.code.run({ code: 'return 1;', environmentKey: 'local', rollback: false }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    },
    MOCK_ONLY,
  );

  test(
    'detects PHP and the folder, and lists class names',
    async ({ core }) => {
      const detected = await core.code.detect({ path: folder() });
      expect(detected).toMatchObject({ laravel: false, dockerServices: [] });
      if (detected.php !== null) {
        expect(typeof detected.php.binary).toBe('string');
        expect(typeof detected.php.version).toBe('string');
      }
      const project = await core.projects.create({ rootPath: folder() });
      expect(Array.isArray(await core.code.classNames({ projectId: project.id }))).toBe(true);
    },
    MOCK_ONLY,
  );
});
