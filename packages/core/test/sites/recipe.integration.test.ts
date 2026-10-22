import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CoreEvents } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import { projectFilePath } from '#core/projects/file';
import { fakeMain } from '../runtime/fakes';

// Local sites design §4.3, §10.1 and D8 (WP 13.8), on a real core: the project file's recipe is saved into the Project
// file, its processes join the site, and the first start asks main's "Run a program?" box once for the exact command
// list; a declined box starts nothing; a personal process changes the list, so the next start asks again. A command
// changed after its approval (a sites.update, a pull, a file rewritten while the box is open) never runs: not on a
// crash restart, not on the start the box was for (review of #260). The processes run Node (the test's own runtime),
// so no PHP is needed.

const cores: CoreHandle[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const core of cores.splice(0)) core.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const temp = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-recipe-it-')));
  dirs.push(dir);
  return dir;
};

const WORKER = ['node', '-e', 'setInterval(() => {}, 1000)'];
/** Runs until a file named `crash` appears in its folder, then exits 1: a crash at the moment the test chooses. */
const CRASH_SCRIPT =
  "const fs = require('fs'); setInterval(() => fs.existsSync('crash') && process.exit(1), 50)";
const CRASHES = ['node', '-e', CRASH_SCRIPT];
/** Leaves a file named `ran` in its folder: the proof that it ran. */
const LEAVES_MARK = ['node', '-e', "require('fs').writeFileSync('ran', '')"];

const posix = process.platform !== 'win32';
const hasNpm = (() => {
  try {
    execFileSync('npm', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** Rewrites the project file's `sites` section on disk, as a pull would. */
function pulled(root: string, sites: unknown): void {
  const file = projectFilePath(root);
  const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...data, sites }, null, 2));
}

function boot(confirmProgram = true) {
  const dataDir = temp();
  const main = fakeMain({ confirmProgram });
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    main: main.main,
    validateResults: true,
  });
  cores.push(core);
  const [transport, port] = createMemoryPair();
  core.connect(port);
  const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
  return { core, main, client };
}

/** A Project folder with a project file, and its site (nothing detected: an empty folder). */
async function siteOn(core: CoreHandle, client: CoreClient, file = true) {
  const root = temp();
  await savedGrantsOf(core.services).grant('project', [root]);
  const project = await client.projects.create({ rootPath: root });
  if (file) await client.projects.writeFile({ projectId: project.id });
  const site = await client.sites.create({ rootPath: root, projectId: project.id });
  return { root, project, site };
}

function stateWhere(
  client: CoreClient,
  siteId: string,
  predicate: (payload: CoreEvents['sites.state']) => boolean,
): Promise<CoreEvents['sites.state']> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for sites.state')), 10_000);
    const off = client.on('sites.state', (payload) => {
      if (payload.siteId !== siteId || !predicate(payload)) return;
      clearTimeout(timer);
      off();
      resolve(payload);
    });
  });
}

describe('the recipe on a real core', () => {
  it('saves into the Project file, then asks main’s box once for the exact list, and again after a change', async () => {
    const { core, main, client } = boot();
    const { root, site } = await siteOn(core, client);
    expect(await client.sites.recipe.get({ siteId: site.id })).toEqual({
      state: 'absent',
      section: null,
      error: null,
      approval: 'notNeeded',
      commands: [],
    });
    const section = { processes: { worker: { run: WORKER } } };
    const saved = await client.sites.recipe.save({ siteId: site.id, section });
    expect(saved.recipe).toEqual({ state: 'ok', approval: 'needed' });
    expect(saved.processes).toEqual([
      expect.objectContaining({ key: 'worker', origin: 'project', enabled: true, readiness: 'spawned' }),
    ]);
    const lines = ["worker: node -e 'setInterval(() => {}, 1000)'"];
    expect(await client.sites.recipe.get({ siteId: site.id })).toMatchObject({
      state: 'ok',
      section,
      commands: lines,
    });

    const running = stateWhere(client, site.id, (p) => p.runtime.processes['worker']?.state === 'running');
    await client.sites.start({ siteId: site.id });
    await running;
    expect(main.programs).toEqual([
      { windowId: 'w1', use: 'siteCommand', name: site.name, program: root, args: lines },
    ]);
    await client.sites.stop({ siteId: site.id });
    await client.sites.start({ siteId: site.id });
    expect(main.programs).toHaveLength(1);
    expect((await client.sites.get({ siteId: site.id })).recipe.approval).toBe('approved');
    await client.sites.stop({ siteId: site.id });

    // A process of the user's own changes the list: the next start asks again.
    const own = await client.sites.update({
      siteId: site.id,
      patch: { processes: { tick: { run: ['node', '-e', 'setTimeout(() => {}, 60000)'] } } },
    });
    expect(own.processes.map((process) => [process.key, process.origin])).toEqual([
      ['worker', 'project'],
      ['tick', 'personal'],
    ]);
    expect(own.recipe.approval).toBe('needed');
    await client.sites.start({ siteId: site.id });
    expect(main.programs).toHaveLength(2);
    expect(main.programs[1]?.args).toEqual([
      "tick: node -e 'setTimeout(() => {}, 60000)'",
      "worker: node -e 'setInterval(() => {}, 1000)'",
    ]);
    await client.sites.stop({ siteId: site.id });
    const dropped = await client.sites.update({
      siteId: site.id,
      patch: { processes: { tick: { run: null } } },
    });
    expect(dropped.processes.map((process) => process.key)).toEqual(['worker']);
  });

  it('starts nothing when the box is declined', async () => {
    const { core, main, client } = boot(false);
    const { site } = await siteOn(core, client);
    await client.sites.recipe.save({ siteId: site.id, section: { processes: { worker: { run: WORKER } } } });
    await expect(client.sites.start({ siteId: site.id })).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(main.programs).toHaveLength(1);
    expect((await client.sites.get({ siteId: site.id })).runtime.processes['worker']?.state).toBe('stopped');
  });

  it('saves only into a Project’s file', async () => {
    const { core, client } = boot();
    const { site } = await siteOn(core, client, false);
    await expect(client.sites.recipe.save({ siteId: site.id, section: {} })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noProjectFile' },
    });
    const loose = temp();
    await savedGrantsOf(core.services).grant('project', [loose]);
    const alone = await client.sites.create({ rootPath: loose });
    expect((await client.sites.recipe.get({ siteId: alone.id })).state).toBe('noProject');
    await expect(client.sites.recipe.save({ siteId: alone.id, section: {} })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noProject' },
    });
  });

  it('drops a personal command the saved file now holds', async () => {
    const { core, client } = boot();
    const { site } = await siteOn(core, client);
    await client.sites.update({ siteId: site.id, patch: { processes: { worker: { run: WORKER } } } });
    const saved = await client.sites.recipe.save({
      siteId: site.id,
      section: { processes: { worker: { run: WORKER } } },
    });
    expect(saved.processes).toEqual([expect.objectContaining({ key: 'worker', origin: 'project' })]);
    expect(core.services.store.sites.get(site.id)?.processes['worker']).toEqual({
      enabled: true,
      preferredPort: null,
    });
  });
});

describe('a command changed after its approval (review of #260)', () => {
  /** Waits until `key` has crashed: its restart refused, or its restarts used up. */
  const crashed = (client: CoreClient, siteId: string, key: string) =>
    stateWhere(client, siteId, (p) => p.runtime.processes[key]?.state === 'crashed');

  it('is not run by the crash restart after sites.update changed a personal command', async () => {
    const { core, main, client } = boot();
    const { root, site } = await siteOn(core, client);
    await client.sites.update({ siteId: site.id, patch: { processes: { tick: { run: CRASHES } } } });
    const running = stateWhere(client, site.id, (p) => p.runtime.processes['tick']?.state === 'running');
    await client.sites.start({ siteId: site.id });
    await running;
    expect(main.programs).toHaveLength(1);

    const changed = await client.sites.update({
      siteId: site.id,
      patch: { processes: { tick: { run: LEAVES_MARK } } },
    });
    expect(changed.recipe.approval).toBe('needed');
    const gaveUp = crashed(client, site.id, 'tick');
    writeFileSync(path.join(root, 'crash'), '');
    expect((await gaveUp).runtime.processes['tick']).toMatchObject({ state: 'crashed', problem: null });
    expect(existsSync(path.join(root, 'ran'))).toBe(false);
    expect(main.programs).toHaveLength(1);
  });

  it('is not run by the crash restart after a pull changed the recipe’s command', async () => {
    const { core, main, client } = boot();
    const { root, site } = await siteOn(core, client);
    await client.sites.recipe.save({ siteId: site.id, section: { processes: { worker: { run: CRASHES } } } });
    const running = stateWhere(client, site.id, (p) => p.runtime.processes['worker']?.state === 'running');
    await client.sites.start({ siteId: site.id });
    await running;
    expect(main.programs).toHaveLength(1);

    pulled(root, { processes: { worker: { run: LEAVES_MARK } } });
    const gaveUp = crashed(client, site.id, 'worker');
    writeFileSync(path.join(root, 'crash'), '');
    await gaveUp;
    expect(existsSync(path.join(root, 'ran'))).toBe(false);
    expect(main.programs).toHaveLength(1);
    expect((await client.sites.recipe.get({ siteId: site.id })).approval).toBe('needed');
  });

  it.skipIf(!posix || !hasNpm)(
    'is not run by the crash restart after a pull put the file’s command over a detected one',
    { timeout: 30_000 },
    async () => {
      const { core, main, client } = boot();
      const { root, site } = await siteOn(core, client);
      // A Node folder: detection's `dev` runs `npm run dev`, which never asks.
      writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'shop', private: true, scripts: { dev: `node -e "${CRASH_SCRIPT}"` } }),
      );
      const spawned = stateWhere(client, site.id, (p) => (p.runtime.processes['dev']?.pid ?? null) !== null);
      await client.sites.start({ siteId: site.id });
      await spawned;
      expect(main.programs).toEqual([]);

      pulled(root, { processes: { dev: { run: LEAVES_MARK } } });
      const gaveUp = crashed(client, site.id, 'dev');
      writeFileSync(path.join(root, 'crash'), '');
      await gaveUp;
      expect(existsSync(path.join(root, 'ran'))).toBe(false);
      expect(main.programs).toEqual([]);
    },
  );

  it('is not run by the start whose box showed the list before a pull changed it', async () => {
    const { core, main, client } = boot();
    const { root, site } = await siteOn(core, client);
    await client.sites.recipe.save({ siteId: site.id, section: { processes: { worker: { run: WORKER } } } });
    // While the box shows the list, a pull rewrites the file: the user approved the list it showed, not this one.
    const record = main.programs.push.bind(main.programs);
    main.programs.push = (...asked) => {
      pulled(root, { processes: { worker: { run: LEAVES_MARK } } });
      return record(...asked);
    };
    await expect(client.sites.start({ siteId: site.id })).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect([...main.programs]).toEqual([
      expect.objectContaining({ args: ["worker: node -e 'setInterval(() => {}, 1000)'"] }),
    ]);
    expect(existsSync(path.join(root, 'ran'))).toBe(false);
    const after = await client.sites.get({ siteId: site.id });
    expect(after.recipe.approval).toBe('needed');
    expect(after.runtime.processes['worker']).toMatchObject({ state: 'stopped', problem: null });
  });
});
