import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import { fakeMain } from '../runtime/fakes';

// The core never runs a wrapper (local sites design §6.1, D11): a `php` or `node` on PATH that only hands the
// command to a container tool (Lerd, Sail, Docker) is listed and never run, by discovery or by anything else. Here
// such shims come first on PATH and write down every time they run; creating a plain PHP site, detecting it, and
// listing and starting its services must not run either of them. (On a Mac with Lerd, running its `php` starts a
// podman container.)

const POSIX = process.platform !== 'win32';

let base: string;
let calls: string;
let original: string | undefined;
let core: CoreHandle;

/** A shim like Lerd's: it hands the command to `lerd`, after writing down that it ran. */
const shim = (name: string) => `#!/bin/sh
echo "${name} $*" >> "${calls}"
LERD="${path.join(tmpdir(), 'no-such-lerd')}"
[ -x "$LERD" ] || LERD=lerd
exec "$LERD" ${name} "$@"
`;

beforeAll(() => {
  base = mkdtempSync(path.join(tmpdir(), 'suite-wrappers-'));
  const bin = path.join(base, 'bin');
  mkdirSync(bin);
  calls = path.join(base, 'calls.log');
  for (const name of ['php', 'node']) {
    writeFileSync(path.join(bin, name), shim(name));
    chmodSync(path.join(bin, name), 0o755);
  }
  original = process.env['PATH'];
  process.env['PATH'] = `${bin}${path.delimiter}${original ?? ''}`;
  const dataDir = path.join(base, 'data');
  core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    main: fakeMain().main,
    validateResults: true,
  });
});
afterAll(() => {
  core.close();
  process.env['PATH'] = original;
  rmSync(base, { recursive: true, force: true });
});

describe.skipIf(!POSIX)('a php or node wrapper on PATH', () => {
  it('runs during none of creating, detecting, and listing or starting the services of a plain PHP site', async () => {
    const [transport, port] = createMemoryPair();
    core.connect(port);
    const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
    const root = path.join(base, 'blog');
    mkdirSync(path.join(root, 'public'), { recursive: true });
    writeFileSync(path.join(root, 'public', 'index.php'), '<?php echo "ok";');
    await savedGrantsOf(core.services).grant('project', [root]);

    const site = await client.sites.create({ rootPath: root });
    await client.sites.detect({ rootPath: root });
    expect(await client.sites.services.list({ siteId: site.id })).toMatchObject({ services: [] });
    await expect(client.sites.services.start({ siteId: site.id })).rejects.toMatchObject({
      data: { reason: expect.any(String) as string },
    });

    expect(existsSync(calls) ? readFileSync(calls, 'utf8') : '').toBe('');
  }, 15_000);
});
