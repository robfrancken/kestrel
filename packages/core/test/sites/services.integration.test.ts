import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { PromptRequest } from '@suite/contracts';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { containerBinary, containerTool, runCommand, supportsOverride } from '#core/containers/runtime';
import { savedGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import { fakeMain } from '../runtime/fakes';

// Local sites design §8 and plan §3.4 (WP 13.10a, SITES-12), on a real core and the machine's own Docker: a compose
// file that publishes a port on every interface starts with it on 127.0.0.1 only, its log reads once, and stop stops
// it; and Compose reads the file {brand} generates (WP 13.10b). Needs a running Docker with Compose and the test
// environment's alpine image (`pnpm test:env:up` pulls it).

const runtime = await containerTool('auto', (tool) => containerBinary(tool), runCommand);
const ready = runtime.state === 'ready' && runtime.binary !== null;

const cores: CoreHandle[] = [];
const cleanups: (() => Promise<unknown>)[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const core of cores.splice(0)) core.close();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const temp = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-services-it-')));
  dirs.push(dir);
  return dir;
};

function boot() {
  const dataDir = temp();
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    main: fakeMain().main,
    validateResults: true,
  });
  cores.push(core);
  const [transport, port] = createMemoryPair();
  core.connect(port);
  const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
  // Confirms what the ladder asks, as a person would, keeping what each box said.
  const boxes: string[] = [];
  client.on('prompt.request', (request: PromptRequest) => {
    if (request.kind !== 'confirm') return;
    boxes.push(request.summary ?? '');
    void client.prompts.respond({
      promptId: request.promptId,
      response: { kind: 'confirm', confirmed: true },
    });
  });
  return { core, client, boxes };
}

describe.skipIf(!ready)('services on a real Docker', () => {
  it(
    'starts a service whose compose file publishes everywhere on 127.0.0.1 only, reads its log, and stops it',
    { timeout: 180_000 },
    async () => {
      const root = temp();
      const file = path.join(root, 'compose.yaml');
      writeFileSync(
        file,
        'services:\n  web:\n    image: alpine:3.22\n    command: ["sh", "-c", "echo ready; sleep 600"]\n' +
          '    ports: ["80"]\n',
      );
      cleanups.push(() =>
        runCommand(
          runtime.binary!,
          ['compose', '--project-directory', root, '-f', file, 'down', '--timeout', '1', '--remove-orphans'],
          { cwd: root, timeoutMs: 60_000 },
        ),
      );
      const { core, client } = boot();
      await savedGrantsOf(core.services).grant('project', [root]);
      const site = await client.sites.create({ rootPath: root });

      const listed = await client.sites.services.list({ siteId: site.id });
      expect(listed).toMatchObject({
        runtime: { state: 'ready' },
        source: { kind: 'project', file: 'compose.yaml', sail: false },
        services: [{ name: 'web', image: 'alpine:3.22', state: 'stopped', startedHere: false }],
      });
      if (!supportsOverride(runtime.version)) {
        expect(listed.loopbackOnly).toBe('unsupported');
        return;
      }
      expect(listed.loopbackOnly).toBe('enforced');

      const started = await client.sites.services.start({ siteId: site.id });
      const web = started.services[0]!;
      expect(web).toMatchObject({ name: 'web', state: 'running', startedHere: true });
      expect(web.ports.length).toBeGreaterThan(0);
      expect(web.ports.every((port) => port.loopback)).toBe(true);

      let lines: string[] = [];
      for (let tries = 0; tries < 20 && !lines.some((line) => line.endsWith('ready')); tries++) {
        lines = (await client.sites.services.logs({ siteId: site.id, service: 'web', tail: 10 })).lines;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(lines.some((line) => line.endsWith('ready'))).toBe(true);

      const stopped = await client.sites.services.stop({ siteId: site.id });
      expect(stopped.services[0]).toMatchObject({ name: 'web', startedHere: false });
      expect(stopped.services[0]!.state).not.toBe('running');
    },
  );

  it('adds generated services that Compose itself reads, on 127.0.0.1 only, after a box naming the database', async () => {
    const root = temp();
    writeFileSync(path.join(root, '.env'), 'DB_DATABASE=shop\n');
    const { core, client, boxes } = boot();
    await savedGrantsOf(core.services).grant('project', [root]);
    const site = await client.sites.create({ rootPath: root });

    // `config` only: nothing is pulled or started.
    const added = await client.sites.services.add({ siteId: site.id, kinds: ['mysql', 'redis'] });
    expect(boxes).toEqual([expect.stringContaining('with database shop')]);
    expect(added.services.source).toEqual({ kind: 'generated', file: 'compose.yaml', sail: false });
    expect(added.services.services.map((service) => service.name)).toEqual(['mysql', 'redis']);
    for (const service of added.services.services) {
      expect(service.ports).toHaveLength(1);
      expect(service.ports[0]).toMatchObject({ hostIp: '127.0.0.1', loopback: true });
    }
    expect(added.services.loopbackOnly).toBe('notNeeded');
    expect(added.env).toContainEqual({ key: 'DB_DATABASE', value: 'shop' });
  });
});
